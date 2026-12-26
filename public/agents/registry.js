// 路径只来自本地登记。服务端的功能开关只能选择启用项。
export const loaders = {
  account: () => import("./codex/account.js"),
  fileCitations: () => import("./codex/citations.js"),
  permissions: () => import("./codex/permissions.js"),
  plan: () => import("./codex/plan.js"),
  review: () => import("./codex/review.js"),
  sideChat: () => import("./codex/side-chat.js"),
  subagents: () => import("./codex/subagents.js"),

  cacheUsage: () => import("./pi/usage.js"),
  extensionUi: () => import("./pi/extensions.js"),
  fileSummary: () => import("./pi/file-summary.js"),
  manageUploads: () => import("./pi/uploads.js"),
  nativeTree: () => import("./pi/versions.js"),

  modelQuota: () => import("./agy/usage.js"),
};

// 以下是可公开的历史数据格式。只撤销上面的加载项，不能让旧消息泄露路径或内部注记。
// 服务端也读取这些声明。这里不能访问浏览器状态或静态导入专属模块。
export const localFileCitations = {codex:/:codex-file-citation\{([^}\r\n]*)\}/gi};
export const internalMessageBlocks = [/\n*<oai-mem-citation>\s*[\s\S]*?<\/oai-mem-citation>\s*/gi];
export const legacyErrorCodes = new Set(["codex_error"]);
export const legacyUploadRoots = new Map([
  ["codex", {owner:"data", parent:/(?:^|[\\/])codex-webui$/i}],
]);
