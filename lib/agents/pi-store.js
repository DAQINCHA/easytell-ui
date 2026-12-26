import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { resolveSafeRegularFile } from "../server-security.js";
import { restoreTurns } from "./pi-history.js";

// Pi 原生 JSONL 是对话正文的唯一来源。索引只保存工作区、分组所需的
// 摘要和 Pi 文件中没有的界面信息，例如上传路径、插入消息的归属。
export function createPiStore(dataDir) {
  const directory = join(dataDir, "sessions");
  const index = join(dataDir, "index");
  const entries = new Map();
  const valid = id => typeof id === "string" && /^[a-z0-9_-]{1,128}$/i.test(id);
  let names = [];
  try { names = readdirSync(index); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  for (const name of names) {
    if (!name.endsWith(".json") || !valid(name.slice(0,-5))) continue;
    const path = resolveSafeRegularFile(index, name);
    if (!path) continue;
    const meta = JSON.parse(readFileSync(path, "utf8"));
    if (name !== meta.id + ".json") throw new Error("Pi 会话索引不一致");
    entries.set(meta.id, meta);
  }

  function save(meta) {
    if (!valid(meta.id)) throw new Error("无法识别 Pi 会话编号");
    mkdirSync(index, {recursive:true, mode:0o700});
    const file = join(index, meta.id + ".json");
    const tmp = file + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify(meta), {flag:"wx", mode:0o600});
    renameSync(tmp, file);
    entries.set(meta.id, meta);
  }
  function get(id) {
    if (!entries.has(id)) throw new Error("Thread not found");
    return entries.get(id);
  }
  function sessionFile(meta) {
    return resolveSafeRegularFile(directory, meta.file);
  }
  function history(meta) {
    const file = sessionFile(meta);
    if (!file) {
      if (meta.inputs.length) throw new Error("找不到 Pi 的会话文件，已保留原记录");
      return {turns:[], users:[]};
    }
    return restoreTurns(readFileSync(file, "utf8"), meta);
  }
  function register(state, cwd, extra) {
    if (!valid(state.sessionId) || entries.has(state.sessionId) ||
        !state.sessionFile || dirname(resolve(state.sessionFile)) !== directory) {
      throw new Error("Pi 未创建独立的会话文件");
    }
    const now = Math.floor(Date.now()/1000);
    const meta = {
      id:state.sessionId, cwd, file:basename(state.sessionFile), createdAt:now, updatedAt:now,
      name:"", preview:"", inputs:[], archived:false, ...extra,
    };
    // 首次输入前 Pi 不一定已创建文件。无内容的会话只存在于当前进程中。
    if (extra) save(meta);
    else entries.set(meta.id, meta);
    return meta;
  }
  function list(p) {
    const key = p.sortKey === "created_at" ? "createdAt" : "updatedAt";
    return [...entries.values()]
      .filter(m => !!p.archived === m.archived && (!p.cwd || p.cwd === m.cwd))
      .sort((a,b) => b[key]-a[key] || b.id.localeCompare(a.id));
  }
  return {directory, get, save, register, history, sessionFile, list};
}

export function page(rows, {cursor, limit}, transform) {
  const start = Math.max(0, Number.parseInt(cursor, 10) || 0);
  const end = start + Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 50));
  return {data:rows.slice(start, end).map(transform), nextCursor:end < rows.length ? String(end) : null};
}
