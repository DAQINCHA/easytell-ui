import { renderFileReference } from "../../app/messages/rendering.js";
import { escapeHtml, state } from "../../app/ui/context.js";

// Pi 只报告工具实际写过的路径。复用本地文件预览，不将其当成可撤销的补丁。
const changedFiles = new WeakMap();
export function addWrittenFile(turn, item, cwd) {
  const path = item.filePath;
  const relative = path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path.replace(/^\.\//, '');
  let files = changedFiles.get(turn);
  if (!files) {
    const details = document.createElement('details');
    details.className = 'message-text';
    details.innerHTML = '<summary><small></small></summary><ul></ul>';
    turn.append(details);
    files = {paths:new Set(), label:details.querySelector('small'), list:details.querySelector('ul')};
    changedFiles.set(turn, files);
  }
  if (files.paths.has(relative)) return;
  files.paths.add(relative);
  files.label.textContent = `本轮已更改 ${files.paths.size} 个文件`;
  const row = document.createElement('li');
  row.innerHTML = renderFileReference({path}, escapeHtml(relative), cwd, state.active?.id);
  files.list.append(row);
}
