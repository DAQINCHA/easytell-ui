import { $, state } from "../../app/ui/context.js";
import { rpc } from "../../app/connection/bridge.js";
import { openThread } from "../../app/threads/history.js";
import { resizePrompt } from "../../app/connection/sync.js";
import { canSwitchWithAttachments, renderContextTray, sendVersion, queueAttachmentUploads } from "../../app/composer/input.js";
import { currentQueue } from "../../app/composer/queue.js";
import { appendWithdrawnDraft } from "../../app/composer/drafts.js";

export const stylesheet = new URL("./versions.css", import.meta.url).href;

export function deletionWarning() {
  const scope = state.config.team
    ? '所有团队成员都将无法再查看这条会话。'
    : '终端里的记录也会一起删除。若正在终端使用，请先退出该会话。';
  return '这条会话及其全部历史版本将永久删除。' + scope + '\n另开的分支会话和上传附件会保留。';
}

export async function showBranches(dialog, tree, threadId, hasForks) {
  const origin = state;
  const note = document.createElement('p');
  note.textContent = '正在读取会话树…';
  tree.append(note);
  const current = () => state === origin && dialog.open && note.parentElement === tree;
  try {
    const {branches, revision} = await rpc('host/thread/tree', {threadId});
    if (!current()) return;
    note.textContent = branches.length > 1 ? '选择一个版本继续，已有的回复都会保留。' : '当前只有一个版本。编辑或重新生成后，可以在这里切换。';
    for (const [index, branch] of branches.entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      const label = document.createElement('strong'), text = document.createElement('span');
      label.textContent = ['版本 ' + (index + 1), branch.current && '当前', branch.question || '图片消息'].filter(Boolean).join(' · ');
      text.textContent = branch.answer || '（没有文字回复）';
      button.append(label, text);
      button.disabled = branch.current;
      button.onclick = async () => {
        if (!current() || !canSwitchWithAttachments(note)) return;
        const choices = tree.querySelectorAll('button:enabled');
        choices.forEach(choice => choice.disabled = true);
        try {
          await rpc('host/thread/navigate', {threadId, target:branch.id, revision});
          if (!current()) return;
          dialog.close();
          await openThread(threadId);
        } catch (error) {
          if (current()) note.textContent = error.message;
        } finally { choices.forEach(choice => choice.disabled = false) }
      };
      tree.append(button);
    }
    if (hasForks) {
      const title = document.createElement('h3');
      title.textContent = '另开的会话';
      tree.append(title);
    }
  } catch (error) { if (current()) note.textContent = error.message }
}

// 终端会话里可能只有内嵌图片。复用输入框的上传流程，保证切走后还能找回草稿。
function branchImages(attachments) {
  return attachments.filter(part => part.type === 'image').map(({url}, index) => {
    const image = /^data:image\/(png|jpeg|gif|webp);base64,(.+)$/i.exec(url);
    if (!image) throw new Error('无法读取历史图片，请重新上传');
    const bytes = Uint8Array.from(atob(image[2]), c => c.charCodeAt(0));
    return new File([bytes], '图片-' + (index + 1) + '.' + image[1], {type:'image/' + image[1]});
  });
}

export function prepareVersion(threadId, turnId, itemId, fork) {
  // 打开编辑框时就记录树的版本，防止等待输入时原生终端改写分支。
  const tree = rpc('host/thread/tree', {threadId}).catch(error => ({error}));
  const entry = state.active.turns?.find(t => t.id === turnId)?.nativeEntryId;
  const hint = (fork ? '提问前分支会把上面的内容带入新会话，不自动发送。回复后分支会保留这轮回答。' : '') +
    '编辑并发送和重新生成会保留旧版本，已修改的文件不会回滚。';

  function checkQueue() {
    const queue = currentQueue();
    if (queue?.compacting || queue?.items.length) throw new Error('请等待当前任务和队列结束');
  }

  async function retry(input, current) {
    const {revision, entries, error} = await tree;
    if (!current()) return;
    if (error) throw error;
    const index = Number(itemId?.match(/-u(\d+)$/)?.[1]);
    const target = entries?.[index] || entry;
    if (!target || (entry && target !== entry)) throw new Error('原消息位置已变化，请重新打开会话');
    await sendVersion(input, {branchRetry:{target, revision}});
  }

  function prepareDraft(input) {
    const images = branchImages(input);
    return id => {
      appendWithdrawnDraft(id, null, input);
      renderContextTray();
      resizePrompt();
      queueAttachmentUploads(images);
      $('#prompt').focus();
    };
  }
  return {hint, checkQueue, retry, prepareDraft};
}
