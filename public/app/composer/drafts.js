import { agentKey, config, workspaceUploadPath } from '../connection/access.js';
import { $, state, toast } from '../ui/context.js';
import { incompleteAttachment, mergeWithdrawnDraft, readUserInput, uploadName } from '../media/attachments.js';

const prefix = 'easy-baton-draft:';
const threadKey = id => agentKey(prefix + 'thread:' + id);
const unsaved = new Map();
let activeKey, lastValue, saveTimer;

function read(key) {
  if (unsaved.has(key)) return unsaved.get(key);
  try {
    // 本页编辑过的草稿优先。新窗口仍能接续上次保存在浏览器里的内容。
    const own = sessionStorage.getItem(key);
    return own === null ? localStorage.getItem(key) : own || null;
  } catch {
    return null;
  }
}

function write(key, value, previous = read(key)) {
  try {
    if (value === null) {
      // 另一标签页可能已经写入不同内容。清空本页时不要一起删除它。
      if (localStorage.getItem(key) === previous) localStorage.removeItem(key);
      sessionStorage.setItem(key, '');
    } else {
      sessionStorage.setItem(key, value);
      localStorage.setItem(key, value);
    }
    unsaved.delete(key);
    return true;
  } catch {
    if (!unsaved.size) toast('浏览器无法保存草稿，刷新前请先复制正文。', 5200);
    unsaved.set(key, value);
    return false;
  }
}

function serialize() {
  const text = $('#prompt').value;
  // 只保存上传成功的附件，不把临时预览地址或上传状态带到下次打开。
  const mentions = state.composerMentions.filter(item => !incompleteAttachment(item));
  return text || mentions.length ? JSON.stringify({text, mentions}) : null;
}

function flush() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  const value = serialize();
  // 只保存本页的改动，避免刷新旧标签页时覆盖其他窗口的新草稿。
  if (value !== lastValue) write(activeKey, value, lastValue);
  lastValue = value;
}

export function scheduleDraftSave() {
  if (!activeKey) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 180);
}

window.addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flush();
});

function validMention(item) {
  if (item?.source === 'attachment') {
    if (!item.title || item.title !== uploadName(item.path) || item.preview || item.controller) return false;
    if (!config.uploadsDir) return !config.team;
    const path = workspaceUploadPath(item.path).replaceAll('\\', '/');
    return path.split('/').slice(0, -2).join('/') === config.uploadsDir?.replaceAll('\\', '/');
  }
  if (typeof item?.id !== 'string' || typeof item.title !== 'string') return false;
  if (!['file', 'folderOpen', 'messageSquare', 'wrench'].includes(item.icon)) return false;
  if (item.source === 'skill') return typeof item.name === 'string' && typeof item.path === 'string';
  return ['file', 'folder', 'task'].includes(item.source);
}

function parseDraft(value) {
  let draft;
  try {
    draft = JSON.parse(value);
  } catch {}
  return {
    text: typeof draft?.text === 'string' ? draft.text : '',
    mentions: Array.isArray(draft?.mentions) ? draft.mentions.filter(validMention) : []
  };
}

export function hasThreadDraft(threadId) {
  const {text, mentions} = parseDraft(read(threadKey(threadId)));
  return Boolean(text || mentions.length);
}

export function restoreDraft(threadId, cwd) {
  flush();
  activeKey = threadId ? threadKey(threadId) : agentKey(prefix + (cwd ? 'workspace:' + cwd : 'projectless'));
  const draft = parseDraft(read(activeKey));
  $('#prompt').value = draft.text;
  state.composerMentions = draft.mentions;
  lastValue = serialize();
  // 旧草稿把上传路径写在正文末尾，下次保存时和新附件一起存放。
  const {text, files} = readUserInput([{type:'text', text:$('#prompt').value}]);
  if (files.length) {
    $('#prompt').value = text;
    state.composerMentions.push(...files.filter(validMention));
  }
}

export function appendWithdrawnDraft(threadId, submitted, input) {
  const key = threadKey(threadId);
  const active = key === activeKey && state.active?.id === threadId;
  const current = active ? {text:$('#prompt').value, mentions:state.composerMentions} : parseDraft(read(key));
  const merged = mergeWithdrawnDraft(current, submitted && parseDraft(submitted), input);
  // 等待撤回期间可能已切走，只写回原会话的草稿。
  if (!active) {
    write(key, JSON.stringify(merged));
    return false;
  }
  $('#prompt').value = merged.text;
  state.composerMentions = merged.mentions;
  scheduleDraftSave();
  flush();
  return true;
}

// 新会话拿到编号后，首条消息发送失败也能在这个会话中找回草稿。
export function attachDraftToThread(threadId) {
  flush();
  const previous = activeKey;
  activeKey = threadKey(threadId);
  lastValue = serialize();
  if (lastValue && write(activeKey, lastValue) && previous && read(previous) === lastValue) {
    write(previous, null);
  }
}

export function captureDraft() {
  flush();
  return serialize();
}

// 团队切换会重新打开页面，内存里的未保存草稿无法带到新页面。
export function saveDraftBeforeNavigation() {
  scheduleDraftSave();
  flush();
  if (![...unsaved.values()].some(Boolean)) return true;
  toast('浏览器未能保存草稿，请先复制正文并检查存储空间。', 5200);
  return false;
}

export function clearSentDraft(threadId, submitted) {
  const key = threadKey(threadId);
  if (key === activeKey) flush();
  if (read(key) === submitted) write(key, null);
  // 等待服务器确认期间，可能已经切到别的会话或输入了新内容。
  if (key !== activeKey || serialize() !== submitted || state.composerMentions.some(incompleteAttachment)) return false;
  lastValue = null;
  return true;
}

export function deleteThreadDraft(threadId) {
  const key = threadKey(threadId);
  if (key === activeKey) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  write(key, null);
}
