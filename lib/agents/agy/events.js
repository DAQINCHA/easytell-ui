import { randomUUID } from "node:crypto";
import { TurnItems } from "../../connection/agent-protocol.js";

// ACP 的 session/load 和 session/prompt 共用同一条更新流。只有正在执行的轮次能通知网页。
export function createAgyEvents(onMessage, reply) {
  const approvals = new Map();
  const notify = (method, params) => onMessage({method, params});

  function sendRaw({id, result, error}) {
    const entry = approvals.get(id);
    if (!entry) throw new Error("这项审批已结束");
    const {row, requestId, choices} = entry;
    const choice = choices.get(result?.answers?.[id]?.answers?.[0]);
    if (!error && !choice) throw new Error("请选择有效的审批选项");
    const outcome = error ? {outcome:"cancelled"} : {outcome:"selected", optionId:choice.optionId};
    reply(requestId, {outcome});
    approvals.delete(id);
    notify("serverRequest/resolved", {threadId:row.id, requestId:id});
  }

  function approve(row, {id:requestId, params:{options, toolCall}}) {
    if (!row?.live || row.stopping || !options?.length) return reply(requestId, {outcome:{outcome:"cancelled"}});
    const id = randomUUID(), input = toolCall.rawInput;
    const title = [toolCall.title || toolCall.kind, input?.CommandLine || input?.command || toolCall.locations?.[0]?.path]
      .filter(Boolean).join("\n");
    // 保留 CLI 给出的原选项和作用范围，网页只能回答当前请求中实际存在的选项。
    const choices = new Map(options.map((o,i) => [(i+1) + ". " + o.name, o]));
    approvals.set(id, {row, requestId, choices});
    onMessage({id, method:"item/tool/requestUserInput", params:{
      threadId:row.id, turnId:row.live.id, itemId:toolCall.toolCallId,
      questions:[{id, title:"Antigravity 审批 · " + title, options:[...choices.keys()], choicesOnly:true}]
    }});
  }

  function begin(row, content, live) {
    const id = row.id + "-" + (row.turns.length + 1);
    const user = {type:"userMessage", id:id + "-u", content};
    row.index = new TurnItems();
    row.index.set(user);
    const turn = {id, items:row.index.list, status:"completed"};
    row.turns.push(turn);
    if (live) {
      row.live = turn;
      turn.status = "inProgress";
      turn.startedAtMs = Date.now();
      notify("turn/started", {threadId:row.id, turn});
      notify("item/completed", {threadId:row.id, turnId:id, item:user});
    }
    return turn;
  }

  function completeText(row) {
    const turn = row.live, item = turn?.items.at(-1);
    if (item?.type === "agentMessage" && item.status === "inProgress") {
      item.status = "completed";
      notify("item/completed", {threadId:row.id, turnId:turn.id, item});
    }
  }

  function update(row, u) {
    if (!row?.turns || (!row.live && !row.loading)) return;
    const {sessionUpdate:kind, content} = u;
    const turn = row.turns.at(-1), last = turn?.items.at(-1);
    if (kind === "user_message_chunk") {
      if (row.live) return; // 实时输入已在 begin 中显示过
      const part = content.type === "image" ? {type:"image", url:"data:" + content.mimeType + ";base64," + content.data}
        : {type:"text", text:content.text || content.name || ""};
      if (last?.type === "userMessage" && last.nativeId === u.messageId) last.content.push(part);
      else begin(row, [part], false).items[0].nativeId = u.messageId;
      return;
    }
    if (!turn) return;
    const ids = {threadId:row.id, turnId:turn.id};
    if (kind === "agent_message_chunk" && content?.type === "text") {
      let item = last;
      if (item.type !== "agentMessage" || item.nativeId !== u.messageId) {
        completeText(row);
        item = {id:turn.id + "-a" + turn.items.length, nativeId:u.messageId, type:"agentMessage", text:"",
          status:row.live ? "inProgress" : "completed"};
        row.index.set(item);
        if (row.live) notify("item/started", {...ids, item});
      }
      item.text += content.text;
      if (row.live) notify("item/agentMessage/delta", {...ids, itemId:item.id, delta:content.text});
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      let item = row.index.get(u.toolCallId);
      if (!item) {
        if (last?.type === "agentMessage") last.phase = "commentary";
        completeText(row);
        item = {type:"dynamicToolCall", id:u.toolCallId, tool:u.title || u.kind || "工具", status:"inProgress"};
        row.index.set(item);
      }
      if (u.title) item.tool = u.title;
      if (u.status === "completed" || u.status === "failed") item.status = u.status;
      if (Array.isArray(content)) item.aggregatedOutput = content.map(c => c.content?.text).filter(Boolean).join("\n").slice(-64000);
      if (row.live) notify(item.status === "inProgress" ? "item/started" : "item/completed", {...ids, item});
    }
  }

  function cancel(row) {
    for (const [id, entry] of approvals) if (entry.row === row) sendRaw({id, error:true});
  }

  function finish(row, status, error) {
    const turn = row.live;
    if (!turn) return;
    cancel(row);
    completeText(row);
    turn.status = row.stopping ? "interrupted" : status;
    if (turn.status === "failed") turn.error = {message:error || "Antigravity 未能完成任务"};
    turn.completedAtMs = Date.now();
    for (const item of turn.items) if (item.status === "inProgress") item.status = turn.status;
    row.live = row.index = null;
    row.stopping = false;
    row.updatedAt = Math.floor(turn.completedAtMs / 1000);
    notify("turn/completed", {threadId:row.id, turn});
  }
  return {begin, update, approve, cancel, sendRaw, finish, notify};
}
