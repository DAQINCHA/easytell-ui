import { legacyErrorCodes } from "../agents/registry.js";

export const THREAD_ACTIVE_WRITER = "thread_active_writer";
export const THREAD_NOT_FOUND = "thread_not_found";
export const NO_ACTIVE_TURN = "no_active_turn";

export function bridgeErrorMessage(value, fallback = "请求失败") {
  if (value instanceof Error && value.message) return value.message;
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object" && typeof value.message === "string" && value.message.trim()) return value.message.trim();
  return fallback;
}

export function bridgeErrorCode(value) {
  const code = value?.code;
  if (typeof code === "string" && code && code !== "agent_error" && !legacyErrorCodes.has(code)) return code;
  const message = bridgeErrorMessage(value, "");
  if (/thread-store conflict|already has an active writer/i.test(message)) return THREAD_ACTIVE_WRITER;
  if (/\bno active turn\b/i.test(message)) return NO_ACTIVE_TURN;
  if (/\bthread(?:\s+[0-9a-f-]+)?\s+(?:was\s+)?not found\b/i.test(message)) return THREAD_NOT_FOUND;
  if (/找不到.+会话|找不到这条对话/.test(message)) return THREAD_NOT_FOUND;
  return "agent_error";
}

export function createBridgeError(value, code = "") {
  const error = new Error(bridgeErrorMessage(value));
  error.code = code || bridgeErrorCode(value);
  return error;
}

export function rpcErrorPayload(id, value) {
  return {
    type: "rpc/error",
    id,
    error: bridgeErrorMessage(value),
    code: bridgeErrorCode(value),
  };
}

export function threadInputErrorMessage(value) {
  const code = bridgeErrorCode(value);
  if (code === THREAD_ACTIVE_WRITER) return "此会话正在其他应用或终端中使用。请先在那里结束任务，再重试。";
  if (code === THREAD_NOT_FOUND) return "找不到此任务。请刷新任务列表后重试。";
  if (code === NO_ACTIVE_TURN) return "上一轮已结束，请重新发送。";
  return bridgeErrorMessage(value);
}
