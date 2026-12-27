import { extname } from "node:path";
import { resolveLocalPath } from "../workspace/file-service.js";

export const LOCAL_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

// 发送给模型的附件只允许四种格式，另两种只供网页预览。
const attachments = new Map([
  [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".png", "image/png"],
  [".gif", "image/gif"], [".webp", "image/webp"],
]);
const previews = new Map([...attachments, [".avif", "image/avif"], [".bmp", "image/bmp"]]);

export const attachmentImageType = path => attachments.get(extname(path).toLowerCase());

export function resolveLocalImage(input, options) {
  const file = resolveLocalPath(input, "Image", LOCAL_IMAGE_MAX_BYTES, options);
  const contentType = previews.get(extname(file.path).toLowerCase());
  if (!contentType) throw new Error("Unsupported image type");
  return { ...file, contentType };
}
