import { applyReviewPatch } from "./review-service.js";
import { ReviewDiffStore, parseReviewPatchRequest } from "./review-state.js";
import { turnFileChanges, unifiedDiffFromFileChanges } from "../../../public/agents/codex/diff.js";

// 网页带回看到的版本号，实际补丁只取自原生事件和历史记录。
export function createReview() {
  const diffs = new ReviewDiffStore();

  function record(threadId, turnId, changes, fullTurn = false) {
    const diff = unifiedDiffFromFileChanges(Array.isArray(changes) ? changes : []);
    if (!diff) return;
    const saved = diffs.record({threadId, turnId, diff});
    // 仅在读回整轮时补齐原生差异，避免每个局部更新都重发整份补丁。
    if (fullTurn || !saved?.nativeDiff) return saved;
  }

  function observeEvent(method, params) {
    if (!params) return;
    const {threadId, turnId, item} = params;
    if (method === "turn/diff/updated") params.reviewState = diffs.record(params, "native");
    if (method === "item/fileChange/patchUpdated") params.reviewState = record(threadId, turnId, params.changes);
    if (method === "item/completed" && item?.type === "fileChange") item.reviewState = record(threadId, turnId, item.changes);
    if (method === "turn/completed") observeTurn(threadId, params.turn);
  }

  function observeTurn(threadId, turn) {
    const changes = turnFileChanges(turn?.items);
    if (changes.length) turn.reviewState = record(threadId, turn.id, changes, true);
  }

  const apply = (payload, authorize) => diffs.apply(payload, authorize, applyReviewPatch);
  return {parse:parseReviewPatchRequest, apply, observeEvent, observeTurn, clear:() => diffs.clear()};
}
