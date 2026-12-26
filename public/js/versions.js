import { $, state, toast } from "./context.js";
import { codexIcon } from "../codex-icons.js";
import { rpc } from "./bridge.js";
import { openThread, openBranch } from "./history.js";
import { archiveThread, deleteThread, titleOf, updateThreadName } from "./threads.js";
import { activeTurnId, resizePrompt } from "./sync.js";
import { canSwitchWithAttachments, renderContextTray, sendDraft, retryNativeTurn, queueAttachmentUploads } from "./composer.js";
import { currentQueue } from "./queue.js";
import { appendWithdrawnDraft } from "./drafts.js";
import { buildUserInput, showMessageAttachments } from "./attachments.js";
import { moveToFolder } from "./team-groups.js";

const versionLabels = {branch:"分支", retry:"重新生成", edit:"编辑"};
function family(threadId) {
  const branches = state.library.branches;
  const ids = new Set([threadId]);
  let root = threadId;
  for (;;) {
    const parent = branches.find(row => row.id === root)?.parent;
    if (!parent || ids.has(parent)) break;
    ids.add(parent);
    root = parent;
  }
  // Parents always precede their children in the saved order.
  const list = [{id:root}];
  for (const row of branches) {
    if (ids.has(row.parent)) {
      ids.add(row.id);
      list.push(row);
    }
  }
  return list;
}

function renameSession(thread) {
  const dialog = $('#renameDialog'), input = $('#sessionName'), error = $('#renameError');
  const save = $('#renameForm button[type=submit]');
  const {id} = thread;
  input.value = thread.name || titleOf(thread);
  error.textContent = '';
  $('#renameForm').onsubmit = async event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) {
      error.textContent = '请输入会话名称';
      return input.focus();
    }
    save.disabled = true;
    try {
      await rpc('thread/name/set', {threadId:id, name});
      updateThreadName(id, name);
      dialog.close();
    } catch (e) { error.textContent = e.message }
    finally { save.disabled = false }
  };
  dialog.showModal();
  input.select();
}

async function showVersions(id, versions) {
  const dialog = $('#sessionHistoryDialog');
  const list = $('#sessionVersions');
  const tree = $('#nativeBranches');
  tree.hidden = !state.config.capabilities.nativeTree;
  tree.replaceChildren();
  list.hidden = versions.length < 2;
  list.replaceChildren();
  for (const [index, version] of versions.entries()) {
    const button = document.createElement('button');
    const related = state.threads.find(row => row.id === version.id);
    button.textContent = [index + 1, versionLabels[version.kind] || '原对话', related ? titleOf(related) : version.id.slice(-8)].join(' · ');
    button.disabled = version.id === id;
    button.onclick = () => { dialog.close(); openThread(version.id) };
    list.append(button);
  }
  dialog.showModal();
  if (tree.hidden) return;
  const note = document.createElement('p');
  note.textContent = '正在读取会话树…';
  tree.append(note);
  const current = () => dialog.open && note.parentElement === tree;
  try {
    const {branches, revision} = await rpc('host/thread/tree', {threadId:id});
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
        if (!canSwitchWithAttachments(note)) return;
        const choices = tree.querySelectorAll('button:enabled');
        choices.forEach(choice => choice.disabled = true);
        try {
          await rpc('host/thread/navigate', {threadId:id, target:branch.id, revision});
          if (!current()) return;
          dialog.close();
          await openThread(id);
        } catch (error) {
          if (current()) note.textContent = error.message;
        } finally { choices.forEach(choice => choice.disabled = false) }
      };
      tree.append(button);
    }
    if (versions.length > 1) {
      const title = document.createElement('h3');
      title.textContent = '另开的会话';
      tree.append(title);
    }
  } catch (error) { if (current()) note.textContent = error.message }
}

export function sessionOptions(thread, trigger) {
  const {id} = thread;
  const versions = state.config.capabilities.fork ? family(id) : [];
  const pinned = state.library.pins.includes(id);
  $('#pinSession').innerHTML = pinned ? codexIcon('pinOff') + '取消置顶' : codexIcon('pin') + '置顶';
  $('#showVersions').hidden = versions.length < 2 && !state.config.capabilities.nativeTree;
  showSidebarMenu(trigger, async action => {
    switch (action) {
      case 'pinSession':
        try {
          await rpc('host/library', {action:pinned ? 'unpin' : 'pin', threadId:id});
        } catch (error) { toast(error.message) }
        break;
      case 'renameSession': renameSession(thread); break;
      case 'moveSession': moveToFolder(thread); break;
      case 'showVersions': showVersions(id, versions); break;
      case 'exportMarkdown':
      case 'exportHtml': {
        const origin = state;
        try {
          const {exportSession} = await import('./export.js');
          if (state === origin) await exportSession(thread, action === 'exportMarkdown' ? 'md' : 'html');
        } catch (error) { if (state === origin) toast(error.message) }
        break;
      }
      case 'archiveSession': archiveThread(thread); break;
      case 'deleteSession': deleteThread(thread); break;
    }
  });
}

export function showSidebarMenu(trigger, onAction) {
  const dialog = document.getElementById(trigger.getAttribute('aria-controls'));
  dialog.setAttribute('aria-label', trigger.getAttribute('aria-label'));
  dialog.onclick = event => {
    const action = event.target.closest('button');
    if (!action && event.target !== dialog) return;
    dialog.close();
    if (action && !action.hidden && !action.disabled) onAction(action.id);
  };
  dialog.onkeydown = event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = [...dialog.querySelectorAll('button:not([hidden])')];
    const step = event.key === 'ArrowDown' ? 1 : -1;
    buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length].focus();
  };
  const rect = trigger.getBoundingClientRect();
  trigger.setAttribute('aria-expanded', 'true');
  dialog.onclose = () => trigger.setAttribute('aria-expanded', 'false');
  dialog.showModal();
  const below = rect.bottom + 4;
  const top = below + dialog.offsetHeight <= innerHeight - 8 ? below : rect.top - dialog.offsetHeight - 4;
  dialog.style.top = Math.max(8, top) + 'px';
  dialog.style.left = Math.max(8, Math.min(rect.left, innerWidth - dialog.offsetWidth - 8)) + 'px';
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

export function historyActions(el, turnId, user, itemId) {
  const {fork, nativeTree:native} = state.config.capabilities;
  if (!fork && !native) return;
  let trigger = el.querySelector('.history-actions');
  if (!trigger) {
    trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'history-actions';
    trigger.textContent = fork ? '编辑 · 重试 · 分支' : '编辑 · 重试';
    el.append(trigger);
  }
  trigger.onclick = () => {
    const threadId = state.active?.id;
    if (!threadId || activeTurnId()) return toast('请先等待当前任务完成');
    const dialog = $('#versionDialog');
    const {text, files, other:attachments} = user;
    const field = $('#editedMessage');
    field.value = text;
    showMessageAttachments(field, user);
    const hint = $('#versionHint');
    dialog.querySelector('[data-fork="before"]').hidden = !native || !fork;
    dialog.querySelector('[data-fork="branch"]').hidden = !fork;
    const tree = native ? rpc('host/thread/tree', {threadId}).catch(error => ({error})) : null;
    const entry = state.active.turns?.find(t => t.id === turnId)?.nativeEntryId;
    hint.textContent = native
      ? (fork ? '提问前分支会把上面的内容带入新会话，不自动发送。回复后分支会保留这轮回答。' : '') +
        '编辑并发送和重新生成会保留旧版本，已修改的文件不会回滚。'
      : '保留原会话。重试使用原消息，编辑使用上面的文字。' +
        (state.planMode ? '当前为只读计划模式。' : '将按当前模型和权限执行。');
    for (const button of dialog.querySelectorAll('[data-fork]')) {
      button.disabled = false;
      button.onclick = async function submitVersion() {
        if (button.hidden || !canSwitchWithAttachments(hint)) return;
        const kind = button.dataset.fork;
        const before = native && kind === 'before';
        const prompt = kind === 'edit' || before ? field.value.trim() : text;
        if (kind !== 'branch' && !before && !prompt.trim() && !files.length && !attachments.some(part => /image/i.test(part.type))) {
          hint.textContent = '请输入消息。';
          return;
        }
        dialog.querySelectorAll('[data-fork]').forEach(node => node.disabled = true);
        try {
          if (native && (currentQueue()?.compacting || currentQueue()?.items.length)) throw new Error('请等待当前任务和队列结束');
          if (native && !before && kind !== 'branch') {
            const {revision, entries, error} = await tree;
            if (error) throw error;
            if (!dialog.open || threadId !== state.active?.id || button.onclick !== submitVersion) return;
            const index = Number(itemId?.match(/-u(\d+)$/)?.[1]);
            const target = entries?.[index] || entry;
            if (!target || (entry && target !== entry)) throw new Error('原消息位置已变化，请重新打开会话');
            await retryNativeTurn({target, revision}, [...buildUserInput(prompt, files), ...attachments]);
            if (!dialog.open || threadId !== state.active?.id) return;
            dialog.close();
            await openThread(threadId);
            return;
          }
          const images = before ? branchImages(attachments) : [];
          // edit 按提问前的位置复制历史，发送由客户端单独控制。
          const {thread} = await rpc('host/thread/fork', {threadId, turnId, kind:before ? 'edit' : kind, model:state.selectedModel});
          if (!dialog.open || state.active?.id !== threadId || button.onclick !== submitVersion) return;
          dialog.close();
          openBranch(thread);
          if (before) {
            appendWithdrawnDraft(thread.id, null, [...buildUserInput(prompt, files), ...attachments]);
            renderContextTray();
            resizePrompt();
            queueAttachmentUploads(images);
            $('#prompt').focus();
          } else if (kind !== 'branch') {
            $('#prompt').value = prompt;
            state.composerMentions.push(...files);
            renderContextTray();
            resizePrompt();
            await sendDraft({attachments, replay:true});
          } else {
            $('#prompt').focus();
          }
        } catch (error) {
          hint.textContent = error.message;
          dialog.querySelectorAll('[data-fork]').forEach(node => node.disabled = false);
        }
      };
    }
    dialog.showModal();
  };
}
