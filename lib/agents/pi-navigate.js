// Loaded by Pi for persistent EasyTell sessions only. Navigation goes through
// the native API so that compaction, extensions and the CLI share one tree.
export default function register(pi) {
  pi.registerCommand("baton-navigate", {
    description:"EasyTell UI 内部版本切换",
    async handler(args, ctx) {
      const {target, leaf, retry} = JSON.parse(args);
      if (!ctx.isIdle() || ctx.hasPendingMessages() || ctx.sessionManager.getLeafId() !== leaf) {
        throw new Error("当前版本已变化，请重新打开会话");
      }
      const entry = ctx.sessionManager.getEntry(target);
      if (entry?.type !== "message" || entry.message.role !== (retry ? "user" : "assistant")) {
        throw new Error("无法定位目标版本");
      }
      const result = await ctx.navigateTree(target, {summarize:false});
      const expected = retry ? entry.parentId : target;
      if (result.cancelled || result.aborted || ctx.sessionManager.getLeafId() !== expected) {
        throw new Error("Pi 未切换到所选版本");
      }
      // Without a new entry Pi only changes the leaf in memory. Keep a
      // non-message marker so reopening via CLI selects the same branch.
      if (!retry) pi.appendEntry("easy-baton-branch", {target});
    }
  });
}
