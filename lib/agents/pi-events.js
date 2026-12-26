import { randomUUID } from "node:crypto";
import { assistantItems, textOf, toolItem, usageOf } from "./pi-history.js";

// Pi 可能为一次任务发出多次 agent_end（自动重试、压缩等）。
// 仅在 agent_settled 时结算任务并放行公共队列。
export function createPiEvents({onMessage, store}) {
  const pending = new Map();
  const notify = (method, params) => onMessage({method, params});

  function resolve(id) {
    const request = pending.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(id);
    notify("serverRequest/resolved", {requestId:id, threadId:request.row.meta.id});
  }

  function ask(row, event) {
    if (!["confirm","select","input","editor"].includes(event.method)) {
      const threadId = row.meta.id;
      if (event.method === "notify") notify("agent/notice", {threadId, text:event.message});
      if (event.method === "setStatus" && event.statusText) notify("agent/notice", {threadId, text:event.statusText});
      if (event.method === "set_editor_text" && typeof event.text === "string") {
        notify("agent/editorText", {threadId, text:event.text});
      }
      return;
    }
    const id = randomUUID();
    const request = {row, event};
    pending.set(id, request);
    if (event.timeout > 0) {
      request.timer = setTimeout(() => resolve(id), event.timeout);
      request.timer.unref();
    }
    const options = event.method === "confirm" ? ["允许","拒绝"] : event.options;
    const title = [event.title, event.message].filter(Boolean).join(" · ") || "等待回答";
    onMessage({id, method:"item/tool/requestUserInput", params:{
      threadId:row.meta.id, turnId:row.turn?.id, itemId:id,
      questions:[{id, title, options, choicesOnly:Array.isArray(options), multiline:event.method === "editor",
        placeholder:event.placeholder, initial:event.prefill || ""}],
    }});
  }

  function sendRaw({id, result, error}) {
    const request = pending.get(id);
    if (!request) throw new Error("这项确认已经结束");
    const {row, event} = request;
    const answer = result?.answers?.[id]?.answers?.[0];
    if (!error && typeof answer !== "string") throw new Error("请填写回答");
    let payload = {cancelled:true};
    if (!error) {
      if (event.method === "select" && !event.options?.includes(answer)) throw new Error("请选择有效选项");
      payload = event.method === "confirm" ? {confirmed:answer === "允许"} : {value:answer};
    }
    row.proc.respond(event.id, payload);
    resolve(id);
  }

  function item(row, value, done = true) {
    const {turn, meta} = row;
    const at = turn.items.findIndex(i => i.id === value.id);
    if (at < 0) turn.items.push(value);
    else turn.items[at] = value;
    notify(done ? "item/completed" : "item/started", {threadId:meta.id, turnId:turn.id, item:value});
  }

  function begin(row) {
    if (row.turn) return row.turn;
    const {meta} = row;
    const n = meta.inputs.filter(input => !input.insert).length + 1;
    row.turn = {id:meta.id + "-" + n, items:[], status:"inProgress", startedAtMs:Date.now()};
    row.assistant = 0;
    row.outcome = "completed";
    row.stopping = false;
    row.lastUsed = Date.now();
    notify("turn/started", {threadId:meta.id, turn:row.turn});
    return row.turn;
  }

  function finish(row, outcome) {
    for (const [id, entry] of pending) if (entry.row === row) resolve(id);
    const {turn, meta} = row;
    if (!turn) return;
    row.turn = null;
    row.submitted = [];
    turn.completedAtMs = Date.now();
    turn.status = row.stopping ? "interrupted" : outcome || row.outcome;
    if (outcome === "failed" && !row.stopping) {
      turn.error = {code:"agent_disconnected", message:"Pi 进程已退出，请检查本轮执行结果后再继续"};
    }
    meta.updatedAt = Math.floor(turn.completedAtMs / 1000);
    meta.outcome = {id:turn.id, status:turn.status, completedAtMs:turn.completedAtMs, error:turn.error};
    try { store.save(meta, true); }
    catch { notify("error", {threadId:meta.id, message:"Pi 会话索引未能保存，请检查磁盘"}); }
    notify("turn/completed", {threadId:meta.id, turn});
    if (row.retrying) {
      row.retrying = false;
      notify("thread/branch/changed", {threadId:meta.id});
    }
  }

  function record(row, event) {
    row.lastUsed = Date.now();
    const {meta} = row, threadId = meta.id;
    if (event.type === "extension_ui_request") return ask(row, event);
    if (event.type === "agent_start") return begin(row);
    if (event.type === "agent_settled") return finish(row, event.aborted ? "interrupted" : undefined);
    if (event.type === "session_info_changed") {
      meta.name = event.name || "";
      store.save(meta);
      notify("thread/name/updated", {threadId, name:meta.name});
      return;
    }
    if (!row.turn) return;
    const {turn} = row, turnId = turn.id;
    const prefix = turnId + "-a" + row.assistant;
    if (event.type === "message_update") {
      const update = event.assistantMessageEvent;
      if (update?.type !== "text_delta") return;
      const itemId = prefix + "-" + (update.contentIndex || 0);
      let current = turn.items.find(i => i.id === itemId);
      if (!current) {
        current = {id:itemId, type:"agentMessage", status:"inProgress", text:""};
        item(row, current, false);
      }
      current.text += update.delta || "";
      notify("item/agentMessage/delta", {threadId, turnId, itemId, delta:update.delta || ""});
    }
    if (event.type === "message_end") {
      const m = event.message;
      if (m.role === "user") {
        const input = row.submitted.shift();
        const content = input?.content || [{type:"text", text:textOf(m)}];
        const index = meta.inputs.length;
        const extra = !content.some(part => part.type === "image") &&
          (content.some(part => part.type !== "text") || input?.expanded);
        meta.inputs.push({insert:turn.items.some(i => i.type === "userMessage"), content:extra ? content : undefined});
        meta.preview ||= (content.find(part => part.type === "text")?.text || "图片").slice(0,120);
        item(row, {id:turnId + "-u" + index, type:"userMessage", content});
        store.save(meta);
      }
      if (m.role !== "assistant") return;
      row.assistant++;
      row.outcome = m.stopReason === "aborted" ? "interrupted" :
        m.stopReason === "error" || m.errorMessage ? "failed" : "completed";
      for (const part of assistantItems(m, prefix)) item(row, part, part.status !== "inProgress");
      if (m.usage) {
        meta.tokenUsage = usageOf(m, row.contextWindow, meta.tokenUsage);
        notify("thread/tokenUsage/updated", {threadId, tokenUsage:meta.tokenUsage});
      }
    }
    if (event.type === "tool_execution_start") {
      item(row, toolItem(event.toolCallId, event.toolName, event.args), false);
    }
    if (event.type === "tool_execution_update" || event.type === "tool_execution_end") {
      const last = event.type === "tool_execution_end";
      const current = turn.items.find(i => i.id === event.toolCallId);
      if (!current) return;
      const output = textOf(last ? event.result : event.partialResult).slice(-64000);
      item(row, {...current, aggregatedOutput:output, status:last ? event.isError ? "failed" : "completed" : "inProgress"}, last);
    }
  }
  return {record, begin, finish, sendRaw, notify, waiting:row => [...pending.values()].some(p => p.row === row)};
}
