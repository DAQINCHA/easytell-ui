import { bridgeErrorCode, bridgeErrorMessage, createBridgeError } from "../../public/shared/bridge-errors.js";
import { agentMessageText } from "../../public/shared/agent-messages.js";

// Only the list is sent to clients. An update or an ID change keeps the first
// arrival's position, even when several tools finish out of order.
export class TurnItems {
  list = [];
  #positions = new Map();

  get(id) {
    return this.list[this.#positions.get(id)];
  }

  set(item, previousId = item.id) {
    const index = this.#positions.get(previousId) ?? this.list.length;
    if (previousId !== item.id) this.#positions.delete(previousId);
    this.#positions.set(item.id, index);
    this.list[index] = item;
  }
}

// A new adapter opts in explicitly. A typo or a missing implementation must
// fail at startup, before a browser can advertise the operation.
const features = [
  "permissions", "account", "plan", "sideChat", "review", "regenerateTitle", "deleteThread",
  "fork", "subagents", "cacheUsage", "modelQuota", "nativeCommands", "nativeTree", "modelOptions",
  "manageUploads", "fileSummary", "fileCitations", "generatedImages", "skills", "extensionUi", "compact",
  "queue", "steer", "export", "archive", "confirmNativeDelete",
];

function capabilitiesOf(agent, {name, capabilities}) {
  const flags = Object.fromEntries(features.map(key => [key, false]));
  for (const [key, enabled] of Object.entries(capabilities || {})) {
    if (!Object.hasOwn(flags, key) || typeof enabled !== "boolean") throw new Error(name + " 功能声明无效 " + key);
    flags[key] = enabled;
  }
  function requireMethods(target, ...keys) {
    for (const key of keys) if (typeof target?.[key] !== "function") throw new Error(name + " 缺少适配方法 " + key);
  }
  requireMethods(agent, "request", "connect", "close", "sendRaw");
  if (!["connecting", "connected", "disconnected"].includes(agent.status?.status)) throw new Error(name + " 连接状态无效");
  if (flags.regenerateTitle) requireMethods(agent.threadTitles, "register", "start", "regenerate", "route", "owns", "cancel", "disconnect");
  if (flags.sideChat) requireMethods(agent.sideChats, "handle", "route", "owns", "revoke", "disconnect");
  if (flags.manageUploads) requireMethods(agent, "manageUploads");
  if (flags.modelQuota) requireMethods(agent, "readModelQuota");
  if (flags.review) requireMethods(agent.review, "parse", "apply", "observeEvent", "observeTurn", "clear");
  if (flags.generatedImages) {
    requireMethods(agent, "generatedRoot");
    requireMethods(agent.generatedImages, "lookup", "observe", "forget");
  }
  if (flags.account) {
    requireMethods(agent.account, "get", "avatar", "fallback");
    requireMethods(agent.usageReader, "read");
  }
  return Object.freeze(flags);
}

function errorDetail(error, fallback) {
  return {code:bridgeErrorCode(error), message:bridgeErrorMessage(error, fallback)};
}

export async function fetchVersion(url) {
  const response = await fetch(url, {
    headers:{accept:"application/json"}, redirect:"error", cache:"no-store", signal:AbortSignal.timeout(5000),
  });
  return response.ok ? (await response.json()).version : "";
}

// 只提示更高的稳定版。相同版本号的正式版高于预发布版，构建信息不参与比较。
function availableUpdate(current, latest) {
  const installed = /^(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(current);
  const stable = typeof latest === "string" && /^v?(\d+)\.(\d+)\.(\d+)$/.exec(latest);
  if (!installed || !stable) return null;
  const version = stable.slice(1).join(".");
  for (let i = 1; i <= 3; i++) {
    const difference = Number(stable[i]) - Number(installed[i]);
    if (difference) return difference > 0 ? version : "";
  }
  return installed[4] ? version : "";
}

// Normalise the envelope, leaving native metadata (diffs, approvals, tool
// arguments, message phases and attachments) available to specialised views.
function statusOf(value, fallback) {
  switch (value) {
    case "inProgress": case "running": case "in_progress": case "pendingInit": return "inProgress";
    case "success": case "completed": case "done": return "completed";
    case "aborted": case "cancelled": case "canceled": case "interrupted": return "interrupted";
    case "denied": case "declined": return "declined";
    case "error": case "errored": case "failed": return "failed";
    default: return fallback;
  }
}

function itemRecord(item, fallback = "completed") {
  const record = {...item, status:statusOf(item.status, item.error ? "failed" : fallback)};
  if (item.error) record.error = errorDetail(item.error, "操作失败");
  if (item.type === "userMessage" && typeof item.content === "string") {
    record.content = [{type:"text", text:item.content}];
  }
  if (item.type === "agentMessage" && item.text == null && item.content != null) record.text = agentMessageText(item);
  if (["commandExecution", "dynamicToolCall", "mcpToolCall"].includes(item.type)) {
    const output = item.aggregatedOutput ?? item.output?.aggregatedOutput ?? item.output;
    if (typeof output === "string") record.aggregatedOutput = output;
    else if (Array.isArray(output) && output.every(row => typeof row === "string")) record.aggregatedOutput = output.join("\n");
    if (item.type === "commandExecution") {
      record.command = item.command || item.commandActions?.map(action => action.command).filter(Boolean).join("\n") || "";
      record.exitCode = item.exitCode ?? item.output?.exitCode ?? null;
    }
  }
  return record;
}

function turnRecord(turn, fallback) {
  let status = statusOf(turn.status, turn.error ? "failed" : fallback);
  if (status === "declined") status = "interrupted";
  const items = (turn.items || []).map(item => itemRecord(item));
  const result = {...turn, status, items};
  if (turn.error || status === "failed") {
    const errorItem = items.findLast(item => item.type === "agentMessage" && item.status === "failed");
    result.error = errorDetail(turn.error || errorItem?.text, "任务失败，请检查连接和模型设置");
  }
  for (const key of ["startedAt", "completedAt"]) {
    if (Number.isFinite(turn[key]) && !Number.isFinite(turn[key + "Ms"])) result[key + "Ms"] = turn[key] * 1000;
  }
  return result;
}

function threadStatus(status) {
  if (typeof status === "string") return {type:status};
  return status || {type:"notLoaded"};
}

function resultRecord(method, result, threadRecord) {
  if (method === "thread/list") return {...result, data:result.data.map(threadRecord)};
  if (method === "thread/turns/list") return {...result, data:result.data.map(turn => turnRecord(turn, "completed"))};
  if (result?.thread) return {...result, thread:threadRecord(result.thread)};
  if (result?.turn) return {...result, turn:turnRecord(result.turn, "inProgress")};
  return result;
}

function eventRecord(message, threadRecord) {
  const {method, params:p = {}} = message;
  let params = p;
  if (method === "account/updated" || method === "account/rateLimits/updated") {
    // Shared notifications are invalidation signals only. Account data is
    // fetched separately through the authorised HTTP and RPC endpoints.
    params = {};
  } else if (method === "error") {
    const error = errorDetail(p.error || p.message, "任务出错了");
    params = {...p, error, message:error.message};
  } else if (method === "thread/started" && p.thread) {
    params = {...p, thread:threadRecord(p.thread)};
  } else if (method === "thread/status/changed") {
    params = {...p, status:threadStatus(p.status)};
  } else if (method === "thread/name/updated") {
    params = {...p, name:p.name ?? p.threadName ?? ""};
  } else if (method === "turn/started" || method === "turn/completed") {
    // Only explicit success releases a queued follow-up.
    const turn = turnRecord(p.turn, method === "turn/started" ? "inProgress" : "failed");
    params = {...p, turnId:turn.id, turn};
  } else if (method === "item/started" || method === "item/completed") {
    const item = itemRecord(p.item, method === "item/started" ? "inProgress" : "completed");
    params = {...p, itemId:item.id, item};
  }
  return {...message, params};
}

export function createAgent(engine, context) {
  function threadRecord(thread) {
    const main = engine.isMainThread?.(thread) ?? (thread.isMainThread !== false && !thread.parentThreadId);
    return {...thread, isMainThread:!thread.ephemeral && Boolean(main), status:threadStatus(thread.status),
      turns:(thread.turns || []).map(turn => turnRecord(turn, "completed"))};
  }
  const adapter = engine.create({...context, onMessage:message => context.onMessage(eventRecord(message, threadRecord))});
  let capabilities;
  try { capabilities = capabilitiesOf(adapter, engine); }
  catch (error) {
    // 创建后校验失败也要回收该入口的定时器和原生进程。
    void Promise.resolve().then(() => adapter?.close?.()).catch(() => {});
    throw error;
  }

  function connectionFailed() {
    adapter.status.status = "disconnected";
    adapter.status.cliVersion = "";
    adapter.status.error = engine.name + " 连接失败，请检查安装路径和工作区";
    context.onDisconnect();
    context.onStatus();
  }
  return {
    ...adapter, capabilities,
    group:adapter.group ?? (threads => threads),
    connect() {
      try { Promise.resolve(adapter.connect()).catch(connectionFailed); }
      catch { connectionFailed(); }
    },
    async request(method, params, team) {
      try {
        return resultRecord(method, await adapter.request(method, params, team), threadRecord);
      } catch (error) {
        throw createBridgeError(error);
      }
    },
    async live(threadId) {
      const live = await adapter.live?.(threadId);
      if (!live?.turn) return {...live, active:false, turn:null};
      const turn = turnRecord(live.turn, live.active ? "inProgress" : "completed");
      return {...live, active:turn.status === "inProgress", turn};
    },
    async cliUpdate() {
      const current = adapter.status.cliVersion;
      if (!current || !adapter.latestVersion) return null;
      try { return availableUpdate(current, await adapter.latestVersion()); }
      catch { return null; }
    },
    bridgeStatus() {
      const {status, cliVersion, error} = adapter.status;
      return {type:"bridge/status", status, cliVersion:cliVersion || "", canCheckVersion:!!adapter.latestVersion,
        ...(error && {error:bridgeErrorMessage(error), code:bridgeErrorCode(error)})};
    },
  };
}
