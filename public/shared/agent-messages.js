import { internalMessageBlocks } from "../agents/registry.js";

// IDs may contain colons. Keep component boundaries and numeric request IDs.
export const questionKey = (threadId, itemId) => "question:" + JSON.stringify([threadId, itemId]);
export const requestKey = ({threadId, turnId} = {}, id) => "request:" + JSON.stringify([threadId, turnId || null, id]);

export function textParts(parts) {
  const lines = [];
  for (const part of parts) if (part.type === "text") lines.push(part.text);
  return lines.join("\n");
}

export function searchableText(item) {
  return item.type === "userMessage" ? textParts(item.content || []) : agentMessageText(item);
}

export function agentMessageText(item = {}, fallback = "") {
  let text;
  if (typeof item.text === "string") text = item.text;
  else if (typeof item.content === "string") text = item.content;
  else if (!Array.isArray(item.content)) text = fallback;
  else text = item.content.map((part) => {
    if (typeof part === "string") return part;
    if (!part || typeof part !== "object") return "";
    return typeof part.text === "string" ? part.text
      : typeof part.content === "string" ? part.content
        : typeof part.value === "string" ? part.value : "";
  }).join("") || fallback;
  return stripAgentInternalMarkup(text);
}

export function stripAgentInternalMarkup(value = "") {
  const source = String(value || "");
  let cleaned = source;
  for (const pattern of internalMessageBlocks) cleaned = cleaned.replace(pattern, "");
  return cleaned === source ? source : cleaned.trimEnd();
}

export function requestWaitingState(request) {
  switch (request.method) {
    case "item/tool/requestUserInput": return "waitingOnUserInput";
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
    case "item/permissions/requestApproval": return "waitingOnApproval";
  }
}
