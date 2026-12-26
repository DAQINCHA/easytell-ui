// 旧消息、草稿和附件链接可能带有搬迁前的绝对路径。
// undefined 表示普通路径，null 表示能识别为上传文件但不属于当前入口。
export function uploadReference(path, agentId, workspaceId, uploadsDir) {
  if (typeof path !== "string" || !uploadsDir) return;
  const match = path.match(/[\\/]([^\\/]+)[\\/](?:team[\\/]workspaces[\\/]([a-f0-9]{64})[\\/])?uploads[\\/](attachment-[a-z0-9]{6})[\\/]([^\\/\r\n]+)$/i);
  if (!match) return;
  const [, owner, space = "", folder, name] = match;
  // 旧 Codex-WebUI 直接在 codex-webui/data 下保存附件。
  const legacy = agentId === "codex" && owner === "data" && /(?:^|[\\/])codex-webui$/i.test(path.slice(0, match.index));
  if ((!legacy && owner !== agentId) || space !== workspaceId || name === "." || name === "..") return null;
  return [uploadsDir, folder, name].join(uploadsDir.includes("\\") ? "\\" : "/");
}
