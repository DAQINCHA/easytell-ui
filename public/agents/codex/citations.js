import { localFileCitations } from "../registry.js";

// 只提取路径。路径是否合法、如何转义和显示，由公共文件预览处理。
export function replaceCitations(text, render) {
  return text.replace(localFileCitations.codex, (directive, attributes) => {
    // 行内代码在 Markdown 中已暂存为以空字符分隔的标记。
    if (attributes.includes("\0")) return directive;
    const match = attributes.match(/(?:^|\s)path\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!match) return directive;
    return render(match[1] ?? match[2] ?? match[3]) || directive;
  });
}
