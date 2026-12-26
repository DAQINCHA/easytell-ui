import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { piSessionRoot } from "../registry.js";
import { inside } from "../../workspace/folder-service.js";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { resolveSafeRegularFile } from "../../security/server-security.js";
import { nativeSummary, parseSessionRecords, resolveActiveBranch, restoreBranch, restoreTurns } from "./history.js";

const valid = id => typeof id === "string" && /^[a-z0-9_-][a-z0-9._-]{0,127}$/i.test(id);
const slug = cwd => "--" + cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-") + "--";

function children(dir) {
  try { return readdirSync(dir, {withFileTypes:true}); }
  catch (error) {
    if (error.code === "ENOENT" || error.code === "EACCES") return [];
    throw error;
  }
}

function stamp(file, st = file && lstatSync(file, {throwIfNoEntry:false})) {
  return st?.isFile() ? [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(":") : null;
}

// Personal sessions use Pi's own per-workspace folders. The old flat directory
// remains private to EasyTell for team sessions and any pre-existing previews.
export function createPiStore({dataDir, env, workspace, isTeamThread, busy}) {
  const flat = env.PI_CODING_AGENT_SESSION_DIR;
  const root = piSessionRoot(env);
  const local = join(dataDir, "sessions");
  if (inside(local, root) || inside(root, local)) throw new Error("Pi 个人会话目录不能与网页会话目录重叠");
  const index = join(dataDir, "index");
  const directory = (cwd, native) => native ? (flat ? root : join(root, slug(cwd))) : local;
  const entries = new Map();
  const extras = new Map();
  const pending = new Set();
  let files = new Map();
  // Keep at most one idle history. A directory scan may hand its parsed branch
  // to the first reader, but never evict the history being paged through.
  const maxBytes = 8 * 1024 * 1024;
  let recent;

  // Reading a native conversation never creates an EasyTell file. Only load its
  // web-specific metadata when the corresponding JSONL is actually present.
  for (const item of children(index)) {
    if (!item.isFile() || !item.name.endsWith(".json") || !valid(item.name.slice(0,-5))) continue;
    const path = resolveSafeRegularFile(index, item.name);
    if (!path) continue;
    const meta = JSON.parse(readFileSync(path, "utf8"));
    if (item.name !== meta.id + ".json") throw new Error("Pi 会话索引不一致");
    (meta.native ? extras : entries).set(meta.id, meta);
  }

  function sessionFile(meta) {
    if (!meta.file || basename(meta.file) !== meta.file || !meta.file.endsWith(".jsonl")) return null;
    const base = meta.native ? root : local;
    const path = join(directory(meta.cwd, meta.native), meta.file);
    return resolveSafeRegularFile(base, relative(base, path)) === path ? path : null;
  }

  function inspect(path, version) {
    const cached = files.get(path);
    if (cached && (busy(cached.meta.id) || cached.version === version)) return cached;
    const {header, name, records} = parseSessionRecords(readFileSync(path, "utf8"));
    if (!valid(header?.id) || typeof header.cwd !== "string" || !isAbsolute(header.cwd) ||
        directory(header.cwd, true) !== dirname(path) || workspace(header.cwd) !== header.cwd ||
        isTeamThread(header.id)) return null;
    const {id, cwd} = header;
    const old = entries.get(id) || extras.get(id);
    if (old && (!old.native || old.cwd !== cwd || old.file !== basename(path))) return null;
    if (old && busy(id)) return null;
    const branch = resolveActiveBranch(records);
    const summary = nativeSummary(records, old?.inputs, old?.inactiveInputs, old?.tokenUsage, branch);
    const st = lstatSync(path);
    const updatedAt = Math.floor(st.mtimeMs / 1000);
    const createdAt = Math.floor(Date.parse(header.timestamp) / 1000) || updatedAt;
    const meta = {id, cwd, file:basename(path), native:true, createdAt, updatedAt,
      ...summary, name, archived:!!old?.archived};
    if (old && old.inputs.at(-1)?.entryId === summary.inputs.at(-1)?.entryId) {
      meta.outcome = old.outcome;
    }
    if (!recent?.history && st.size <= maxBytes && stamp(path, st) === version) {
      recent = {meta, version, file:path, branch};
    }
    return {version, meta};
  }

  function refresh() {
    const dirs = flat ? [root] : children(root)
      .filter(d => d.isDirectory() && d.name.startsWith("--") && d.name.endsWith("--"))
      .map(d => join(root, d.name));
    const next = new Map();
    const found = new Map();
    for (const dir of dirs) {
      for (const file of children(dir)) {
        if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
        const path = join(dir, file.name);
        try {
          if (resolveSafeRegularFile(root, relative(root, path)) !== path) continue;
          const value = inspect(path, stamp(path));
          if (!value) continue;
          const {meta} = value;
          next.set(path, value);
          found.set(meta.id, found.has(meta.id) ? null : meta);
        } catch {
          // A missing workspace, unreadable file or partial header cannot
          // prevent other workspaces from loading.
        }
      }
    }
    files = next;
    for (const [id, meta] of entries) {
      if (meta.native && !busy(id) && !pending.has(id)) entries.delete(id);
    }
    for (const [id, meta] of found) {
      if (!meta || busy(id) || isTeamThread(id)) continue;
      pending.delete(id);
      entries.set(id, meta);
    }
    if (recent && entries.get(recent.meta.id) !== recent.meta) recent = null;
  }

  function save(meta, settled = false) {
    if (recent?.meta === meta) recent = null;
    if (!valid(meta.id)) throw new Error("无法识别 Pi 会话编号");
    if (meta.native && settled) {
      // Pi assigns entry IDs on disk. Bind this turn's upload/steer data
      // before another client can append a message or switch branches.
      const path = sessionFile(meta);
      if (path) {
        const {header, records, name} = parseSessionRecords(readFileSync(path, "utf8"));
        if (header?.id !== meta.id || header.cwd !== meta.cwd) throw new Error("Pi 会话和工作区不匹配");
        // 首轮执行期间会暂停刷新。此时若 CLI 已手动命名，不能再自动覆盖。
        if (!meta.name && name) meta.name = name;
        Object.assign(meta, nativeSummary(records, meta.inputs, meta.inactiveInputs, meta.tokenUsage));
        pending.delete(meta.id);
        files.set(path, {version:stamp(path), meta});
      }
    }
    mkdirSync(index, {recursive:true, mode:0o700});
    const file = join(index, meta.id + ".json");
    const tmp = file + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify(meta), {flag:"wx", mode:0o600});
    renameSync(tmp, file);
    if (meta.native) extras.set(meta.id, meta);
    entries.set(meta.id, meta);
  }

  function get(id) {
    const old = entries.get(id);
    if (!old) refresh();
    else if (old.native && !busy(id)) {
      const path = sessionFile(old);
      if (path ? files.get(path)?.version !== stamp(path) : !pending.has(id)) refresh();
    }
    const meta = entries.get(id);
    if (!meta || (meta.native && isTeamThread(id))) throw new Error("找不到 Pi 会话，请刷新列表");
    // 团队旧索引仅保存最后一次调用。首次打开时补齐，日常轮询不再重复读取文件。
    if (!meta.native && meta.tokenUsage !== null && !meta.tokenUsage?.tokens &&
        meta.inputs.length && !busy(id) && sessionFile(meta)) {
      meta.tokenUsage = history(meta, true).tokenUsage;
    }
    return meta;
  }

  function history(meta, deferImages = false) {
    const file = sessionFile(meta);
    if (!file) {
      if (meta.inputs.length) throw new Error("找不到 Pi 的会话文件，已保留原记录");
      return {turns:[], users:[]};
    }
    const st = lstatSync(file);
    const version = stamp(file, st);
    const idle = version && st.size <= maxBytes && !busy(meta.id);
    const hit = idle && recent?.meta === meta && recent.file === file && recent.version === version;
    if (hit && recent.history && recent.deferImages === deferImages) return recent.history;
    const value = hit && recent.branch
      ? restoreBranch(recent.branch, meta, deferImages)
      : restoreTurns(readFileSync(file, "utf8"), meta, deferImages);
    if (idle) recent = {meta, version, file, deferImages, history:value};
    return value;
  }

  function remove(meta) {
    const {id, cwd, file, native} = meta;
    const changed = new Error("Pi 会话文件已变化或无法核对，请刷新后再删除");
    if (entries.get(id) !== meta || !valid(id) || !file || basename(file) !== file || !file.endsWith(".jsonl")) throw changed;
    const path = join(directory(cwd, native), file);
    const record = join(index, id + ".json");
    // 终端创建的会话可以没有网页索引，尚未发言的空会话也可能还没写入磁盘。
    function inspectFile(base, target) {
      const st = lstatSync(target, {throwIfNoEntry:false});
      if (!st) return null;
      if (st.nlink !== 1 || resolveSafeRegularFile(base, relative(base, target)) !== target) throw changed;
      return stamp(target, st);
    }
    const base = native ? root : local;
    const version = inspectFile(base, path);
    const indexVersion = inspectFile(index, record);
    if (version) {
      const {header} = parseSessionRecords(readFileSync(path, "utf8"));
      if (header?.id !== id || header.cwd !== cwd || (native && files.get(path)?.version !== version)) throw changed;
    } else if (meta.inputs.length || files.has(path)) throw changed;
    const saved = indexVersion && readFileSync(record, "utf8");
    if (indexVersion) {
      const old = JSON.parse(saved);
      if (old.id !== id || old.cwd !== cwd || old.file !== file || !!old.native !== !!native) throw changed;
    }
    if (inspectFile(base, path) !== version || inspectFile(index, record) !== indexVersion) throw changed;
    // 正文无法删除时恢复原索引，不能让团队会话从列表里消失。
    if (indexVersion) unlinkSync(record);
    try {
      if (version) unlinkSync(path);
    } catch (error) {
      if (indexVersion) writeFileSync(record, saved, {flag:"wx", mode:0o600});
      throw error;
    }
    entries.delete(id);
    if (recent?.meta === meta) recent = null;
    extras.delete(id);
    pending.delete(id);
    files.delete(path);
  }

  function storage(cwd, native) {
    const dir = directory(cwd, native);
    if (!native) mkdirSync(dir, {recursive:true, mode:0o700});
    // Do not let a workspace directory link redirect a new session.
    if (lstatSync(dir, {throwIfNoEntry:false}) && realpathSync(dir) !== dir) {
      throw new Error("Pi 会话目录不能使用符号链接");
    }
    return dir;
  }

  function register(state, cwd, native, extra) {
    if (!valid(state.sessionId) || entries.has(state.sessionId) || extras.has(state.sessionId) ||
        !state.sessionFile || dirname(resolve(state.sessionFile)) !== directory(cwd, native) ||
        !state.sessionFile.endsWith(".jsonl")) {
      throw new Error("Pi 未在预期工作区创建会话");
    }
    const now = Math.floor(Date.now()/1000);
    const meta = {
      id:state.sessionId, cwd, file:basename(state.sessionFile), native, createdAt:now, updatedAt:now,
      name:"", preview:"", inputs:[], archived:false, ...extra,
    };
    if (native) pending.add(meta.id);
    if (extra) save(meta, true);
    else entries.set(meta.id, meta);
    return meta;
  }

  function list(p, team) {
    if (!team) refresh();
    const key = p.sortKey === "created_at" ? "createdAt" : "updatedAt";
    return [...entries.values()]
      .filter(m => isTeamThread(m.id) === team && (!team || !m.native) &&
        !!p.archived === m.archived && (!p.cwd || p.cwd === m.cwd))
      .sort((a,b) => b[key]-a[key] || b.id.localeCompare(a.id));
  }
  function sessionRoots() {
    return [root, ...[index, local].filter(dir => lstatSync(dir, {throwIfNoEntry:false}))];
  }
  return {storage, get, save, remove, register, history, sessionFile, list, sessionRoots};
}
