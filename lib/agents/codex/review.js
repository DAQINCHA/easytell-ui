import { applyReviewPatch } from "../../review-service.js";
import { ReviewDiffStore, parseReviewPatchRequest } from "../../review-state.js";
import { unifiedDiffFromFileChanges } from "../../../public/codex-surfaces.js";

// 只接受原生事件和历史记录中的改动，浏览器只能选择轮次和操作。
export function createReview() {
  const diffs = new ReviewDiffStore();

  function record(threadId, turnId, changes) {
    const diff = unifiedDiffFromFileChanges(Array.isArray(changes) ? changes : []);
    if (diff) diffs.record({threadId, turnId, diff});
  }

  function observeEvent(method, params) {
    if (!params) return;
    const {threadId, turnId, item} = params;
    if (method === "turn/diff/updated") diffs.record(params);
    if (method === "item/fileChange/patchUpdated") record(threadId, turnId, params.changes);
    if (method === "item/completed" && item?.type === "fileChange") record(threadId, turnId, item.changes);
  }

  function observeTurn(threadId, turn) {
    const changes = (turn?.items || []).flatMap(item =>
      item?.type === "fileChange" && Array.isArray(item.changes) ? item.changes : []);
    record(threadId, turn?.id, changes);
  }

  async function apply({threadId, turnId, action}, authorizeWorkspace) {
    const {diff} = diffs.begin(threadId, turnId, action);
    let success = false;
    try {
      const {cwd, roots} = await authorizeWorkspace(threadId);
      const result = await applyReviewPatch({cwd, diff, action}, roots);
      success = true;
      return result;
    } finally {
      diffs.finish(threadId, turnId, action, success);
    }
  }

  return {parse:parseReviewPatchRequest, apply, observeEvent, observeTurn, clear:() => diffs.clear()};
}
