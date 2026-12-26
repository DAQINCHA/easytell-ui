// 路径只来自本地登记。服务端的功能开关只能选择启用项。
export const loaders = {
  account: () => import("./codex/account.js"),
  permissions: () => import("./codex/permissions.js"),
  plan: () => import("./codex/plan.js"),
  review: () => import("./codex/review.js"),
  sideChat: () => import("./codex/side-chat.js"),
  subagents: () => import("./codex/subagents.js"),

  cacheUsage: () => import("./pi/usage.js"),
  extensionUi: () => import("./pi/extensions.js"),
  fileSummary: () => import("./pi/file-summary.js"),
  manageUploads: () => import("./pi/uploads.js"),
  nativeTree: () => import("./pi/versions.js")
};
