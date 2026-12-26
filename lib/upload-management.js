import { constants, lstatSync, realpathSync, unlinkSync } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

const minAge = 24 * 60 * 60 * 1000;
const maxBytes = 512 * 1024 * 1024;
const maxRecord = 64 * 1024 * 1024;
const uploadId = /^attachment-[a-z0-9]{6}$/i;

class Incomplete extends Error {}
function stop(reason) { throw new Incomplete(reason); }

function snapshot(stat) {
  return [stat.dev, stat.ino, stat.mode, stat.nlink, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}

function root(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) stop('missing_root');
  return resolve(path);
}

// 每次上传都有独立的随机目录。只匹配目录名即可覆盖中文、空格、
// Windows 路径、转义后的文件名和迁移前的路径。宁可多保护一个重名目录。
function protect(text, candidates) {
  if (typeof text !== 'string') stop('scan_failed');
  const normalized = text.replace(/\\+u00([\da-f]{2})|%([\da-f]{2})/gi,
    (_, unicode, encoded) => String.fromCharCode(parseInt(unicode || encoded, 16)));
  for (const match of normalized.matchAll(/attachment-[a-z0-9]{6}/gi)) {
    candidates.delete(match[0].toLowerCase());
  }
}

// 扫描原始记录而非当前分支。损坏或未写完的记录也不能当成“没有引用”。
async function scanRecords(path, stat, candidates) {
  const lines = /\.jsonl$/i.test(path);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const decoder = new TextDecoder('utf-8', {fatal:true});
  function record(text) {
    if (text.length > maxRecord) stop('scan_budget');
    if (lines && !text.trim()) return;
    JSON.parse(text);
    protect(text, candidates);
  }
  try {
    if (snapshot(await handle.stat()) !== snapshot(stat)) stop('changed');
    let pending = '', bytes = 0;
    const chunk = Buffer.allocUnsafe(Math.min(stat.size || 1, 256 * 1024));
    while (bytes < stat.size) {
      const {bytesRead} = await handle.read(chunk, 0, Math.min(chunk.length, stat.size - bytes));
      if (!bytesRead) stop('scan_failed');
      bytes += bytesRead;
      pending += decoder.decode(chunk.subarray(0, bytesRead), {stream:true});
      if (lines) {
        let start = 0, end;
        while ((end = pending.indexOf('\n', start)) !== -1) {
          record(pending.slice(start, end));
          start = end + 1;
        }
        pending = pending.slice(start);
      }
      if (pending.length > maxRecord) stop('scan_budget');
    }
    record(pending + decoder.decode());
    if (snapshot(await handle.stat()) !== snapshot(stat)) stop('changed');
  } finally {
    await handle.close();
  }
}

export async function inspectUploads({uploadsDir, sessionRoots, protectedPaths = [], remove = [], busy}) {
  const result = {items:[], aborted:'', deleted:[], freedBytes:0};
  const candidates = new Set(), observed = new Map(), visited = new Set();
  const cutoff = Date.now() - minAge;
  let bytes = 0, entries = 0, records = 0;

  async function inspect(path, directory) {
    const stat = await lstat(path);
    if (stat.isSymbolicLink() || (!directory && stat.nlink !== 1) || await realpath(path) !== path) {
      stop('unsafe_link');
    }
    if (directory ? !stat.isDirectory() : !stat.isFile()) stop('scan_failed');
    observed.set(path, snapshot(stat));
    return stat;
  }

  async function* children(dir) {
    await inspect(dir, true);
    for await (const entry of await opendir(dir)) {
      if (++entries > 20000) stop('scan_budget');
      if (entry.isSymbolicLink()) stop('unsafe_link');
      yield entry;
    }
  }

  async function scan(dir, depth = 0) {
    if (dir === uploadsDir || visited.has(dir)) return;
    if (depth > 32) stop('scan_budget');
    visited.add(dir);
    for await (const entry of children(dir)) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await scan(path, depth + 1);
      else if (/\.jsonl?$/i.test(entry.name)) {
        const stat = await inspect(path, false);
        bytes += stat.size;
        if (bytes > maxBytes) stop('scan_budget');
        await scanRecords(path, stat, candidates);
        records++;
      }
    }
  }

  function unchanged(path) {
    if (snapshot(lstatSync(path)) !== observed.get(path)) stop('changed');
  }

  try {
    uploadsDir = root(uploadsDir);
    if (!Array.isArray(remove) || remove.some(path => typeof path !== 'string' || !isAbsolute(path))) {
      stop('invalid_selection');
    }
    const selected = new Set(remove);
    if (!selected.size && !lstatSync(uploadsDir, {throwIfNoEntry:false})) return result;
    for await (const directory of children(uploadsDir)) {
      if (!directory.isDirectory() || !uploadId.test(directory.name)) continue;
      const dir = join(uploadsDir, directory.name);
      for await (const entry of children(dir)) {
        if (!entry.isFile() || /[\\\x00-\x1f\x7f]/.test(entry.name)) continue;
        const path = join(dir, entry.name);
        const {size, mtimeMs} = await inspect(path, false);
        result.items.push({name:entry.name, path, size, mtimeMs, unused:false});
        if (mtimeMs <= cutoff) candidates.add(directory.name.toLowerCase());
      }
    }
    result.items.sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (!candidates.size && !selected.size) return result;
    if (!Array.isArray(sessionRoots) || !sessionRoots.length) stop('missing_root');
    if (!Array.isArray(protectedPaths)) stop('scan_failed');
    for (const dir of sessionRoots) await scan(root(dir));
    if (!records || !bytes) stop('no_sessions');
    for (const path of protectedPaths) protect(path, candidates);

    const eligible = new Map();
    for (const item of result.items) {
      item.unused = item.mtimeMs <= cutoff && candidates.has(basename(dirname(item.path)).toLowerCase());
      if (item.unused) eligible.set(item.path, item);
    }
    if (!selected.size) return result;

    // 删除请求也从头扫描。整个选择先通过校验，再逐个核对文件身份。
    // 不接收客户端提供的相对路径，不递归删除，也不清理所在目录。
    if (busy()) stop('busy');
    for (const path of selected) if (!eligible.has(path)) stop('invalid_selection');
    for (const path of observed.keys()) unchanged(path);
    for (const path of selected) {
      if (realpathSync(path) !== path) stop('unsafe_link');
      unchanged(path);
      try { unlinkSync(path); } catch { stop('delete_failed'); }
      result.deleted.push(path);
      result.freedBytes += eligible.get(path).size;
    }
  } catch (error) {
    result.aborted = error instanceof Incomplete ? error.message :
      error.code === 'ENOENT' ? 'missing_root' : 'scan_failed';
    for (const item of result.items) item.unused = false;
  }
  if (result.deleted.length) {
    const removed = new Set(result.deleted);
    result.items = result.items.filter(item => !removed.has(item.path));
  }
  return result;
}
