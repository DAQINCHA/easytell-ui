import { randomUUID } from "node:crypto";
import { reviewVersion } from "../../../public/agents/codex/diff.js";

export class ReviewDiffStore {
  constructor(maxEntries = 100) {
    this.maxEntries = maxEntries;
    this.entries = new Map();
  }

  record({threadId, turnId, diff}, source = "fileChange") {
    if (!threadId || !turnId || typeof threadId !== "string" || typeof turnId !== "string" || typeof diff !== "string") return;
    const key = JSON.stringify([threadId, turnId]);
    const entry = reviewVersion(this.entries.get(key), diff, source);
    this.entries.delete(key);
    if (!entry) return;
    entry.revision ??= randomUUID();
    this.entries.set(key, entry);
    if (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value);
    const saved = {revision:entry.revision, action:entry.action};
    if (entry.source === "native" && source !== "native") saved.nativeDiff = entry.diff;
    return saved;
  }

  async apply({threadId, turnId, action, revision}, authorizeWorkspace, patch) {
    const key = JSON.stringify([threadId, turnId]);
    const entry = this.entries.get(key);
    if (!entry) throw new Error("Review diff is unavailable or expired");
    // A tab opened before revision support still sends only the three original fields.
    if (revision !== undefined && revision !== entry.revision) throw new Error("改动已更新，请重新审阅");
    if (entry.busy) throw new Error("Review operation is already in progress");
    if (entry.action !== action) throw new Error("该操作已不可用，请刷新后重试");
    entry.busy = true;
    try {
      const {cwd, roots} = await authorizeWorkspace(threadId);
      // A new version, disconnect or eviction invalidates this particular lock.
      if (this.entries.get(key) !== entry) throw new Error("改动已更新，请重新审阅");
      const result = await patch({cwd, diff:entry.diff, action}, roots);
      entry.action = action === "undo" ? "reapply" : "undo";
      return result;
    } finally {
      entry.busy = false;
    }
  }

  clear() {
    this.entries.clear();
  }
}

export function parseReviewPatchRequest(value) {
  if (!value || typeof value !== "object") throw new Error("Missing review patch parameters");
  if (Object.hasOwn(value, "cwd") || Object.hasOwn(value, "diff")) {
    throw new Error("Client-supplied cwd and diff are not allowed");
  }
  const { threadId, turnId, action, revision } = value;
  if (typeof threadId !== "string" || !threadId || threadId.length > 256 || typeof turnId !== "string" || !turnId || turnId.length > 256) {
    throw new Error("Missing review patch parameters");
  }
  if (action !== "undo" && action !== "reapply") throw new Error("Unsupported review action");
  return {threadId, turnId, action, revision};
}
