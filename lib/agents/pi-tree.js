import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { nativeSummary, parseSessionRecords, resolveActiveBranch, textOf } from "./pi-history.js";

export const navigationExtension = fileURLToPath(new URL("./pi-navigate.js", import.meta.url));

const brief = message => textOf(message).trim().replace(/\s+/g, " ").slice(0, 92);
const fingerprint = text => createHash("sha256").update(text).digest("hex");

export function readTree(file, meta) {
  if (!file) throw new Error("会话尚未写入磁盘");
  const raw = readFileSync(file, "utf8");
  const {header, records} = parseSessionRecords(raw);
  if (header?.id !== meta.id || header.cwd !== meta.cwd) throw new Error("会话与工作区不匹配");
  const active = resolveActiveBranch(records);
  const leaf = active.at(-1)?.id;
  const current = active.findLast(e => e.message?.role === "assistant")?.id;
  const paths = new Map(), leaves = new Map();
  // Metadata and branch markers are not independent versions. Collapse
  // each path to its last assistant response without copying whole paths.
  for (const entry of records) {
    if (!entry.id) continue;
    const parent = paths.get(entry.parentId);
    const role = entry.message?.role;
    let path = parent;
    if (role === "user") path = {...parent, question:brief(entry.message), count:(parent?.count || 0) + 1};
    if (role === "assistant") {
      if (parent?.id && parent.id !== current) leaves.delete(parent.id);
      path = {...parent, id:entry.id};
      leaves.set(entry.id, {id:entry.id, question:path.question, count:path.count,
        answer:brief(entry.message), time:entry.timestamp, current:entry.id === current});
    }
    paths.set(entry.id, path);
  }
  return {revision:fingerprint(raw), leaf, records, active, branches:[...leaves.values()]};
}

export async function navigate(row, file, selection, retry = false) {
  const {meta, proc} = row;
  const {revision, leaf, active, records, branches} = readTree(file, meta);
  if (!leaf || selection.revision !== revision) throw new Error("会话已更新，请重新打开后再试");
  const target = selection.target;
  const at = retry ? active.findIndex(e => e.id === target && e.message?.role === "user") : -1;
  if (retry ? at < 0 : !branches.some(b => b.id === target && !b.current)) throw new Error("找不到所选版本");
  const {commands} = await proc.call("get_commands");
  const command = commands.find(c => c.source === "extension" && c.sourceInfo?.path === navigationExtension &&
    /^baton-navigate(?::[a-z0-9_-]+)?$/i.test(c.name));
  if (!command) throw new Error("Pi 未加载版本切换功能");
  if (fingerprint(readFileSync(file)) !== revision) throw new Error("终端已更新会话，请刷新后再试");
  const result = await proc.call("prompt", {message:"/" + command.name + " " + JSON.stringify({target, leaf, retry})});
  if (result.disposition !== "handled") throw new Error("Pi 未处理版本切换");
  if (retry) {
    const {leafId} = await proc.call("get_tree");
    if ((leafId ?? null) !== (active[at].parentId ?? null) || fingerprint(readFileSync(file)) !== revision) {
      throw new Error("无法确认重试位置，未发送消息");
    }
    // Retain the old branch's attachment references until Pi appends the new turn.
    const saved = [...(meta.inactiveInputs || []), ...meta.inputs];
    const before = nativeSummary(active.slice(0, at), meta.inputs, meta.inactiveInputs, meta.tokenUsage);
    const keep = new Set(before.inputs.map(input => input.entryId));
    before.inactiveInputs = saved.filter(item => item.entryId && !keep.has(item.entryId) && (item.insert || item.content));
    Object.assign(meta, before);
  } else {
    const updated = readTree(file, meta);
    const marker = updated.active.at(-1);
    if (marker?.customType !== "easy-baton-branch" || marker.parentId !== target || updated.records.length <= records.length) {
      throw new Error("Pi 未保存所选版本，请重新打开会话");
    }
    Object.assign(meta, nativeSummary(updated.records, meta.inputs, meta.inactiveInputs, meta.tokenUsage));
  }
  delete meta.outcome;
}
