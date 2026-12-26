import { $, state, toast } from "../ui/context.js";
import { icon } from "../ui/icons.js";
import { features } from "../connection/features.js";
import { rpc } from "../connection/bridge.js";
import { openThread, openBranch } from "./history.js";
import { archiveThread, deleteThread, titleOf, updateThreadName } from "./list.js";
import { activeTurnId, resizePrompt } from "../connection/sync.js";
import { canSwitchWithAttachments, renderContextTray, sendDraft } from "../composer/input.js";
import { buildUserInput, showMessageAttachments } from "../media/attachments.js";
import { moveToFolder } from "../workspace/team-groups.js";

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
  const origin = state, form = $('#renameForm');
  const save = $('#renameForm button[type=submit]');
  const {id} = thread;
  input.value = thread.name || titleOf(thread);
  error.textContent = '';
  save.disabled = false;
  form.onsubmit = async function rename(event) {
    event.preventDefault();
    const current = () => origin === state && dialog.open && form.onsubmit === rename;
    if (!current()) return;
    const name = input.value.trim();
    if (!name) {
      error.textContent = '请输入会话名称';
      return input.focus();
    }
    save.disabled = true;
    try {
      await rpc('thread/name/set', {threadId:id, name});
      if (!current()) return;
      updateThreadName(id, name);
      dialog.close();
    } catch (e) { if (current()) error.textContent = e.message }
    finally { if (current()) save.disabled = false }
  };
  dialog.onclose = () => {
    if (!dialog.open) form.onsubmit = dialog.onclose = null;
  };
  dialog.showModal();
  input.select();
}

function showVersions(id, versions) {
  const dialog = $('#sessionHistoryDialog');
  const list = $('#sessionVersions');
  const tree = $('#nativeBranches');
  tree.hidden = !features.nativeTree;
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
  dialog.onclose = () => {
    if (dialog.open) return;
    tree.replaceChildren();
    list.replaceChildren();
    dialog.onclose = null;
  };
  dialog.showModal();
  void features.nativeTree?.showBranches(dialog, tree, id, versions.length > 1);
}

export function sessionOptions(thread, trigger) {
  const {id} = thread;
  const versions = state.config.capabilities.fork ? family(id) : [];
  const pinned = state.library.pins.includes(id);
  $('#pinSession').innerHTML = pinned ? icon('pinOff') + '取消置顶' : icon('pin') + '置顶';
  $('#showVersions').hidden = versions.length < 2 && !features.nativeTree;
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
  dialog.onclose = () => {
    if (dialog.open) return;
    trigger.setAttribute('aria-expanded', 'false');
    dialog.onclick = dialog.onkeydown = dialog.onclose = null;
  };
  dialog.showModal();
  const below = rect.bottom + 4;
  const top = below + dialog.offsetHeight <= innerHeight - 8 ? below : rect.top - dialog.offsetHeight - 4;
  dialog.style.top = Math.max(8, top) + 'px';
  dialog.style.left = Math.max(8, Math.min(rect.left, innerWidth - dialog.offsetWidth - 8)) + 'px';
}

export function historyActions(el, turnId, user, itemId) {
  const origin = state, {fork} = state.config.capabilities;
  const native = features.nativeTree;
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
    if (origin !== state) return;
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
    const version = native?.prepareVersion(threadId, turnId, itemId, fork);
    hint.textContent = version?.hint ?? ('保留原会话。重试使用原消息，编辑使用上面的文字。' +
      (state.planMode ? '当前为只读计划模式。' : '将按当前模型和权限执行。'));
    const buttons = dialog.querySelectorAll('[data-fork]');
    dialog.onclose = () => {
      if (dialog.open) return;
      buttons.forEach(button => button.onclick = null);
      dialog.onclose = null;
    };
    for (const button of buttons) {
      button.disabled = false;
      button.onclick = async function submitVersion() {
        // 对话框可能已关闭又打开，旧请求不能继续操作新窗口或切换后的入口。
        const current = () => origin === state && dialog.open && state.active?.id === threadId && button.onclick === submitVersion;
        if (!current() || button.hidden || !canSwitchWithAttachments(hint)) return;
        const kind = button.dataset.fork;
        const before = kind === 'before';
        const prompt = kind === 'edit' || before ? field.value.trim() : text;
        if (kind !== 'branch' && !before && !prompt.trim() && !files.length && !attachments.some(part => /image/i.test(part.type))) {
          hint.textContent = '请输入消息。';
          return;
        }
        buttons.forEach(node => node.disabled = true);
        try {
          version?.checkQueue();
          const input = () => [...buildUserInput(prompt, files), ...attachments];
          if (version && !before && kind !== 'branch') {
            await version.retry(input(), current);
            if (!current()) return;
            dialog.close();
            await openThread(threadId);
            return;
          }
          const fillDraft = before ? version.prepareDraft(input()) : null;
          // edit 按提问前的位置复制历史，发送由客户端单独控制。
          const {thread} = await rpc('host/thread/fork', {threadId, turnId, kind:before ? 'edit' : kind, model:state.selectedModel});
          if (!current()) return;
          dialog.close();
          openBranch(thread);
          if (fillDraft) {
            fillDraft(thread.id);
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
          if (!current()) return;
          hint.textContent = error.message;
          buttons.forEach(node => node.disabled = false);
        }
      };
    }
    dialog.showModal();
  };
}
