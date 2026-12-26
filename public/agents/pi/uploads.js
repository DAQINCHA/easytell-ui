import {agentFetch, agentKey, config} from '../../app/connection/access.js';
import {$, state} from '../../app/ui/context.js';
import {localDownloadUrl} from '../../app/messages/rendering.js';
import {setMobileSidebarOpen} from '../../app/ui/panels.js';

export const stylesheet = new URL("./uploads.css", import.meta.url).href;

export function mount(signal) {
  if (config.team) return;
  $('#manageUploads').addEventListener('click', () => {
    setMobileSidebarOpen(false);
    showUploads();
  }, {signal});
}

function protectedIds() {
  const ids = new Set();
  function remember(value) {
    for (const id of value.match(/attachment-[a-z0-9]{6}/gi) || []) ids.add(id);
  }
  remember(JSON.stringify(state.composerMentions));
  for (const storage of [sessionStorage, localStorage]) {
    for (const key of Object.keys(storage)) {
      if (key.startsWith(agentKey('easy-baton-draft:'))) remember(storage.getItem(key) || '');
    }
  }
  return [...ids];
}

function showUploads() {
  if (config.team || !config.capabilities.manageUploads) return;
  const dialog = $('#uploadDialog'), status = $('#uploadStatus'), list = $('#uploadList');
  const origin = config;
  const controller = new AbortController();
  const current = () => dialog.open && dialog.onclose === close && !controller.signal.aborted && origin === config;
  function close() {
    if (dialog.open) return;
    controller.abort();
    list.replaceChildren();
    dialog.onclose = null;
  }
  dialog.onclose = close;
  dialog.showModal();
  async function load(remove = []) {
    list.replaceChildren();
    status.textContent = '正在检查会话和草稿中的附件…';
    try {
      const response = await agentFetch('/api/uploads/cleanup', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({keep:protectedIds(), remove}), signal:controller.signal
      });
      const data = await response.json();
      if (!current()) return;
      if (!response.ok) throw new Error(data.error);
      const {items, aborted, deleted} = data;
      const notice = aborted === 'busy' ? '请等待当前任务和队列结束再清理。' :
        aborted ? '未能完整核对文件，已停用清理。' :
        !items.length ? '暂无上传文件。' : '上传超过 24 小时，且会话和本机草稿都没用到的文件可以清理。';
      status.textContent = (deleted.length ? '已删除所选文件。' : '') + notice;
      for (const file of items) {
        const row = document.createElement('div'), link = document.createElement('a'), note = document.createElement('small');
        link.textContent = file.name;
        link.href = localDownloadUrl(file.path);
        link.download = file.name;
        note.textContent = new Date(file.mtimeMs).toLocaleString('zh-CN') + ' · ' +
          (file.size < 1024 ? file.size + ' B' : Math.ceil(file.size / 1024).toLocaleString('zh-CN') + ' KB');
        link.append(note);
        row.append(link);
        if (file.unused && !aborted) {
          const button = document.createElement('button');
          button.className = 'destructive';
          button.textContent = '删除';
          button.onclick = () => {
            if (current() && confirm('确定删除「' + file.name + '」？其他设备的未发草稿可能仍在用它，删除后无法恢复。')) {
              void load([file.path]);
            }
          };
          row.append(button);
        }
        list.append(row);
      }
    } catch {
      if (current()) status.textContent = '暂时无法核对文件，请稍后再试。';
    }
  }
  void load();
}
