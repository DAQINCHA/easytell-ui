export function resolveActiveBranch(entries, leafId = "") {
  const list = Array.isArray(entries) ? entries.filter((i) => i && i.graph !== false) : [];
  if (!list.length) return [];
  const byId = new Map();
  for (const i of list) if (i.id) byId.set(String(i.id), i);
  if (!byId.size) return list.slice();
  const isMsg = (i) => i.type === "message" || i.kind === "message" || Boolean(i.message);

  let leaf = leafId ? byId.get(String(leafId)) || null : null;
  if (!leaf) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const it = list[i];
      if (it.id && (isMsg(it) || (it.parentId && byId.has(String(it.parentId))))) { leaf = it; break; }
    }
  }
  if (!leaf) for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].id) { leaf = list[i]; break; }
  if (!leaf) return list.slice();

  const path = [], seen = new Set();
  for (let cur = leaf; cur; cur = cur.parentId ? byId.get(String(cur.parentId)) : null) {
    const k = cur.id ? String(cur.id) : cur;
    if (seen.has(k)) break;
    seen.add(k);
    path.push(cur);
  }
  return path.reverse();
}
export function parseSessionRecords(text) {
  const records = [];
  let header = null, name = "";
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry;
    try { entry = JSON.parse(trimmed); } catch { continue; }
    if (!entry || typeof entry !== "object") continue;
    if (entry.type === "session") {
      if (header) throw new Error("Pi 会话包含多个文件头");
      header = entry;
      continue;
    }
    if (entry.type === "session_info" && typeof entry.name === "string") name = entry.name;
    if (entry.id || entry.type === "message" || entry.parentId) records.push(entry);
  }
  return { header, name, records };
}

// 只把用户看得见的消息交给前端。用相同的方法生成实时和离线记录，
// 保证断线恢复、滚动加载和关键词定位指向同一条消息。
export function textOf(message) {
  const value = message?.content;
  return typeof value === "string" ? value : Array.isArray(value)
    ? value.filter(part => part.type === "text").map(part => part.text).join("\n") : "";
}

// A CLI /tree operation can change the active branch. Match saved upload
// references and steering markers to native entries, not to the old row number.
export function nativeSummary(records, previous = [], inactive = [], previousUsage, branch = resolveActiveBranch(records)) {
  const saved = new Map();
  for (const input of inactive) if (input.entryId) saved.set(input.entryId, input);
  for (const input of previous) if (input.entryId) saved.set(input.entryId, input);
  const inputs = [];
  let preview = "";
  for (const entry of branch) {
    if (entry.type !== "message" || entry.message?.role !== "user") continue;
    const pending = previous[inputs.length];
    const input = saved.get(entry.id) || (pending?.entryId ? null : pending);
    saved.delete(entry.id);
    inputs.push({...input, entryId:entry.id});
    if (!preview) {
      const text = input?.content?.find(part => part.type === "text")?.text || textOf(entry.message);
      preview = text.trim().replace(/\s+/g, " ").slice(0,120) || "图片";
    }
  }
  // 只保留仍在会话树上的、无法从原生消息还原的网页信息。
  // 非当前分支的记录不参与轮次编号和待发送消息的位置匹配。
  const inactiveInputs = [];
  if (saved.size) {
    for (const entry of records) {
      if (entry.type !== "message" || entry.message?.role !== "user") continue;
      const input = saved.get(entry.id);
      if (input?.insert || input?.content) inactiveInputs.push(input);
    }
  }
  return {inputs, preview, inactiveInputs, tokenUsage:branchUsage(branch, previousUsage)};
}

// CLI messages may contain the image itself rather than an EasyTell upload.
// Reuse the existing image renderer without writing a second copy to disk.
function nativeContent(message, deferImages) {
  const content = [];
  const text = textOf(message);
  if (text) content.push({type:"text", text});
  if (!deferImages && Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part.type !== "image" || !/^image\/(png|jpeg|webp|gif)$/i.test(part.mimeType) ||
          typeof part.data !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(part.data)) continue;
      content.push({type:"image", url:"data:" + part.mimeType + ";base64," + part.data});
    }
  }
  return content.length ? content : [{type:"text", text:"［图片］"}];
}

export function toolItem(id, name, args, status = "inProgress", output = "") {
  const command = name === "bash" ? args?.command : null;
  const base = { id, status, aggregatedOutput:output.slice(-64000) };
  if (command) return {...base, type:"commandExecution", command};
  const path = typeof args?.path === "string" ? args.path : "";
  const item = {...base, type:"dynamicToolCall", tool:name + (path ? " " + path : "")};
  if (path && (name === "edit" || name === "write")) item.filePath = path;
  return item;
}

export function assistantItems(message, prefix) {
  const items = [];
  const blocks = typeof message.content === "string"
    ? [{type:"text", text:message.content}] : message.content || [];
  const commentary = blocks.some(b => b.type === "toolCall");
  for (const [index, part] of blocks.entries()) {
    const id = prefix + "-" + index;
    if (part.type === "text" && part.text) items.push({
      id, type:"agentMessage", text:part.text,
      phase:commentary ? "commentary" : "final_answer", status:"completed",
    });
    if (part.type === "toolCall") items.push(toolItem(part.id, part.name, part.arguments));
  }
  if (message.errorMessage) items.push({
    id:prefix + "-error", type:"agentMessage", text:String(message.errorMessage), status:"failed",
  });
  return items;
}

// 一轮可有多次模型调用。上下文只看最后一次，累计用量则保留每次调用。
export function usageOf(message, contextWindow, previous) {
  const u = message?.usage;
  if (!u) return previous;
  const count = n => Number.isFinite(n) && n > 0 ? n : 0;
  const model = message.provider && message.model ? message.provider + "/" + message.model : undefined;
  const tokens = {};
  let sum = 0;
  for (const key of ["input", "output", "cacheRead", "cacheWrite"]) {
    const value = count(u[key]);
    sum += value;
    tokens[key] = count(previous?.tokens?.[key]) + value;
  }
  const totalTokens = count(u.totalTokens) || sum;
  tokens.total = count(previous?.tokens?.total) + totalTokens;
  return {model, modelContextWindow:contextWindow, last:{totalTokens}, tokens};
}

function branchUsage(branch, previous) {
  let usage = null;
  for (const entry of branch) {
    if (entry.type === "message" && entry.message?.role === "assistant") {
      usage = usageOf(entry.message, undefined, usage);
    } else if (entry.type === "compaction" && usage) {
      usage.last = null;
    }
  }
  if (usage && previous && usage.model === previous.model) usage.modelContextWindow = previous.modelContextWindow;
  return usage;
}

export function restoreTurns(text, meta, deferImages = false) {
  const {header, records} = parseSessionRecords(text);
  if (header?.id !== meta.id || header.cwd !== meta.cwd) throw new Error("Pi 会话和工作区不匹配");
  return restoreBranch(resolveActiveBranch(records), meta, deferImages);
}

export function restoreBranch(branch, meta, deferImages) {
  const turns = [], tools = new Map(), users = [];
  let turn, assistant = 0;
  for (const entry of branch) {
    if (entry.type !== "message") continue;
    const m = entry.message;
    if (m?.role === "user") {
      const userIndex = users.length;
      users.push(entry.id);
      const submitted = meta.inputs?.[userIndex];
      if (!turn || !submitted?.insert) {
        const id = meta.id + "-" + (turns.length + 1);
        turn = {id, items:[], status:"completed", startedAtMs:m.timestamp || Date.parse(entry.timestamp)};
        if (meta.native && entry.id) turn.nativeEntryId = entry.id;
        turns.push(turn);
        assistant = 0;
      }
      const content = submitted?.content || nativeContent(m, deferImages);
      turn.items.push({id:turn.id + "-u" + userIndex, type:"userMessage", content});
    } else if (turn && m?.role === "assistant") {
      const items = assistantItems(m, turn.id + "-a" + assistant++);
      for (const item of items) if (item.tool || item.command) tools.set(item.id, item);
      turn.items.push(...items);
      turn.completedAtMs = m.timestamp || Date.parse(entry.timestamp);
      turn.status = m.stopReason === "aborted" ? "interrupted" : m.stopReason === "error" ? "failed" : "completed";
    } else if (turn && m?.role === "toolResult") {
      const item = tools.get(m.toolCallId);
      if (item) {
        item.aggregatedOutput = textOf(m).slice(-64000);
        item.status = m.isError ? "failed" : "completed";
      }
    }
  }
  if (turn && meta.outcome?.id === turn.id) {
    turn.completedAtMs = meta.outcome.completedAtMs;
    turn.status = meta.outcome.status;
    if (meta.outcome.error) turn.error = meta.outcome.error;
  }
  return { turns, users, tokenUsage:meta.native ? meta.tokenUsage : branchUsage(branch, meta.tokenUsage) };
}
