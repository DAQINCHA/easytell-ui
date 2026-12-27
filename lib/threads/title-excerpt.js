const limit = 700;

// 生成标题前，先去掉本地路径、嵌入图片和思考内容，再按 Unicode 码点截取。
export function titleExcerpt(text, imageMarker) {
  text = text.replace(/^附件路径：.*$/gm, "");
  if (imageMarker) text = text.replace(imageMarker, "");
  const value = text
    .replace(/data:image\/[^,\s]+,[^\s)"']*/gi, "")
    .replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, "")
    .replace(/\s+/g, " ").trim();
  return Array.from(value.slice(0, limit * 2)).slice(0, limit).join("");
}
