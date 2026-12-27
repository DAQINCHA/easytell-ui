import { features } from "../connection/features.js";
import { agentFetch, config } from "../connection/access.js";
import { currentFolder } from '../workspace/team-groups.js';
import { compactBlockReason, currentQueue, enqueueDraft, syncCompactHint } from "./queue.js";
import { customCommands, openSkills, workspaceSkills } from "./shortcuts.js";
import {
  activeThreadSyncGeneration,
  activeTurnId,
  resetActiveThreadSync,
  resizePrompt,
  scheduleActiveThreadSync,
  setActiveTurnId
} from "../connection/sync.js";
import { NO_ACTIVE_TURN, bridgeErrorCode, threadInputErrorMessage } from "../../shared/bridge-errors.js";
import { icon as uiIcon } from "../ui/icons.js";
import { applyComposerSuggestion, getComposerAutocomplete } from "../ui/core.js";
import { beginPending, endPending } from "../ui/motion.js";
import { attachmentCard, buildUserInput, incompleteAttachment, previewableImage, uploadName } from "../media/attachments.js";
import { $, createButton, element, escapeHtml, hasComposerInput, state, toast } from "../ui/context.js";
import { attachDraftToThread, captureDraft, clearSentDraft, restoreDraft } from "./drafts.js";
import { rpc } from "../connection/bridge.js";
import {
  openModelMenu,
  renderContextUsage,
  renderModels,
  saveThreadModel,
  turnSettingsBlockReason
} from "./models.js";
import {
  addStartedThread,
  rememberActiveThread,
  rememberedThreadId,
  renderHeader,
  renderThreads,
  restoreSelectedWorkspace,
  shortPath,
  titleOf
} from "../threads/list.js";
import { upsertItem } from "../messages/timeline.js";
import { openFolderPicker } from "../workspace/picker.js";

const autocompleteState = {match:null, items:[], selected:0, requestId:0, message:'', pending:null};
const slashCommands = [
  {id:'skills', title:'技能', description:'浏览全部技能，也可直接输入 /技能名', icon:'wrench',
    requires:'技能列表', run:openSkills},
  {
    id:'plan', title:'计划模式', icon:'list', requires:'只读计划模式',
    get description() { return state.planMode ? '退出计划模式，恢复原有权限' : '先制定计划，暂不修改文件' },
    run:() => features.plan?.setPlanMode(!state.planMode)
  },
  {id:'side', title:'旁聊', description:'单独追问，不打断主任务', icon:'sideChat', capability:'sideChat', requires:'旁聊'},
  {id:'compact', title:'压缩上下文', description:'保留关键信息，腾出上下文空间', icon:'compress',
    requires:'压缩上下文', run:compactThread},
];
const supported = item => config.capabilities[item.capability || item.id];
// 保留手动输入的命令，避免旧快捷指令被当作普通消息发送。
const directCommands = new Map([['model', openModelMenu], ['project', openFolderPicker], ['reasoning', openModelMenu]]);

export function closeComposerAutocomplete() {
  const menu = $('#composerAutocomplete');
  autocompleteState.requestId++;
  menu.hidden = true;
  menu.replaceChildren();
  delete menu.dataset.type;
  Object.assign(autocompleteState, {match:null, pending:null, items:[], selected:0, message:''});
}

function renderComposerAutocomplete(items, message = '', selected = 0) {
  Object.assign(autocompleteState, {items, message, selected});
  const menu = $('#composerAutocomplete');
  menu.innerHTML = '';
  menu.dataset.type = autocompleteState.match?.type || '';
  menu.setAttribute('aria-label', autocompleteState.match?.type === 'slash' ? '斜杠命令菜单' : '引用菜单');
  if (!items.length) {
    const fallback = menu.dataset.type === 'mention' ? '输入文件名进行搜索' : '没有匹配的命令';
    menu.append(element('div', 'autocomplete-empty', message || fallback));
  } else for (const[index, item]of items.entries()) {
    const button = createButton('autocomplete-item'+(index === selected ? ' selected' : ''));
    button.dataset.autocompleteId = item.id;
    button.role = 'option';
    button.setAttribute('aria-selected', String(index === selected));
    if (item.source === 'skill') {
      button.classList.add('autocomplete-skill');
      button.title = item.name;
    }
    const command = menu.dataset.type === 'slash'
      ? `<span class="autocomplete-command">/${escapeHtml(item.command || item.id)}</span>` : '';
    button.innerHTML = `${uiIcon(item.icon || 'file')}<span class="autocomplete-copy">
      <strong class="autocomplete-title">${escapeHtml(item.title)}</strong>${command}
      <small class="autocomplete-description">${escapeHtml(item.description)}</small>
    </span>`;
    button.onpointerdown = event => event.preventDefault();
    button.onclick = () => selectComposerAutocomplete(index);
    menu.append(button)
  }
  if (menu.dataset.type === 'slash') syncCompactHint();
  menu.hidden = false;
  menu.scrollTop = 0;
  if (selected) menu.children[selected]?.scrollIntoView({block:'nearest'});
}

export function currentComposerCwd() {
  if (state.projectless && !state.active) return'';
  const path = state.active?.cwd || $('#projectPath').textContent || state.config.defaultCwd;
  return path.startsWith('~') ? state.config.home+path.slice(1) : path
}

async function searchMentionSuggestions(match) {
  const query = match.query.trim(), requestId = ++autocompleteState.requestId;
  if (!query) {
    return renderComposerAutocomplete([], state.projectless && !state.active ? '先选择项目，再引用文件' : '输入文件名进行搜索');
  }
  const tasks = [], needle = query.toLowerCase(), cwd = currentComposerCwd();
  for (const thread of state.threads.values()) {
    const title = titleOf(thread);
    if (!title.toLowerCase().includes(needle)) continue;
    tasks.push({id:'task:'+thread.id, source:'task', threadId:thread.id, title,
      description:'任务 · '+shortPath(thread.cwd), icon:'messageSquare'});
    if (tasks.length === 5) break;
  }
  if (!cwd) {
    const choose = {id:'choose-project', source:'action', title:'选择项目', description:'选择项目后即可引用文件', icon:'folderOpen'};
    return renderComposerAutocomplete([choose, ...tasks]);
  }
  renderComposerAutocomplete([], '正在搜索文件…');
  try {
    const response = await agentFetch(`/api/files/search?cwd=${encodeURIComponent(cwd)}&query=${encodeURIComponent(query)}`, {cache: 'no-store'}), data = await response.json();
    if (!response.ok) throw new Error(data.error || '文件搜索暂不可用');
    if (requestId !== autocompleteState.requestId || autocompleteState.match?.type !== 'mention' || autocompleteState.match.query !== match.query) return;
    const files = (data.items || []).map(item => {
      const parts = item.path.split('/');
      return{
        id: `${item.kind}:${item.path}`,
        source: item.kind,
        path: item.path,
        title: parts.at(-1),
        description: parts.length > 1 ? parts.slice(0, -1).join('/') : (item.kind === 'folder' ? '文件夹' : '文件'),
        icon: item.kind === 'folder' ? 'folderOpen' : 'file'
      }
    });
    renderComposerAutocomplete([...files, ...tasks], '未找到文件或任务');
  } catch (error) {
    if (requestId === autocompleteState.requestId) renderComposerAutocomplete(tasks, error.message);
  }
}

function slashSuggestions(query, skills = []) {
  const items = [...slashCommands.filter(supported), ...customCommands(), ...skills];
  if (!query) return items;
  const names = [], commands = [], prefixes = [], partial = [];
  for (const item of items) {
    const command = (item.command || item.id).toLowerCase();
    const name = item.name?.toLowerCase() || command;
    if (name === query) names.push(item);
    else if (command === query) commands.push(item);
    else if (command.startsWith(query) || name.startsWith(query)) prefixes.push(item);
    else if (name.includes(query) || item.title.toLowerCase().includes(query)) partial.push(item);
  }
  return names.concat(commands, prefixes, partial);
}

function refreshSlashItems(items, message, previous) {
  const selected = previous ? items.findIndex(item => item.id === previous.id) : 0;
  renderComposerAutocomplete(items, message, Math.max(0, selected));
}

// Keep an open slash menu in sync without reloading workspace skills.
document.addEventListener('librarychange', () => {
  const {match, items, selected} = autocompleteState;
  if (match?.type !== 'slash') return;
  const skills = items.filter(item => item.source === 'skill' || item.source === 'native');
  refreshSlashItems(slashSuggestions(match.query.toLowerCase(), skills), autocompleteState.message, items[selected]);
});

async function searchSlashSuggestions(match) {
  const cwd = currentComposerCwd() || state.config.home;
  const requestId = ++autocompleteState.requestId;
  const isCurrent = () => requestId === autocompleteState.requestId && (currentComposerCwd() || state.config.home) === cwd;
  const query = match.query.toLowerCase();
  renderComposerAutocomplete(slashSuggestions(query), config.capabilities.skills ? '正在读取技能…' : '没有匹配的命令');
  try {
    const skills = await workspaceSkills(cwd);
    if (!isCurrent()) return;
    const {items, selected} = autocompleteState;
    const empty = config.capabilities.skills ? '没有匹配的命令或技能' : '没有匹配的命令';
    refreshSlashItems(slashSuggestions(query, skills), empty, selected ? items[selected] : null);
  } catch (error) {
    if (!isCurrent()) return;
    renderComposerAutocomplete(autocompleteState.items, error.message, autocompleteState.selected);
  }
  autocompleteState.pending = null;
}

function updateComposerAutocomplete() {
  const input = $('#prompt'), match = getComposerAutocomplete(input.value, input.selectionStart ?? input.value.length);
  if (!match) {
    closeComposerAutocomplete();
    return
  }
  autocompleteState.match = match;
  if (match.type === 'slash') {
    autocompleteState.pending = searchSlashSuggestions(match);
    return;
  }
  autocompleteState.pending = null;
  searchMentionSuggestions(match)
}

function moveComposerAutocomplete(delta) {
  if (!autocompleteState.items.length) return;
  const menu = $('#composerAutocomplete');
  const previous = menu.children[autocompleteState.selected];
  previous.classList.remove('selected');
  previous.setAttribute('aria-selected', 'false');
  autocompleteState.selected = (autocompleteState.selected+delta+autocompleteState.items.length)%autocompleteState.items.length;
  const selected = menu.children[autocompleteState.selected];
  selected.classList.add('selected');
  selected.setAttribute('aria-selected', 'true');
  selected.scrollIntoView({block:'nearest'});
}

function applyAutocompleteToken(match, replacement) {
  const input = $('#prompt'), result = applyComposerSuggestion(input.value, match, replacement);
  input.value = result.text;
  input.setSelectionRange(result.cursor, result.cursor);
  resizePrompt()
}

export function selectSkill({id, name, path, source}, match) {
  const input = $('#prompt');
  if (source === 'native') {
    input.value = '/' + name + ' ' + input.value.slice(match?.end || 0).trimStart();
    input.focus();
    resizePrompt();
    return;
  }
  const exists = state.composerMentions.some(item => item.id === id);
  if (!exists) {
    state.composerMentions.push({id, source:'skill', name, path, title:name, icon:'wrench'});
    renderContextTray();
  }
  if (match) {
    input.value = input.value.slice(match.end).trimStart();
    input.setSelectionRange(0, 0);
  }
  resizePrompt();
  input.focus();
}

export function refreshComposer() {
  renderContextTray();
  resizePrompt();
}

export function renderContextTray() {
  const tray = $('#composerContextTray');
  tray.innerHTML = '';
  for (const mention of state.composerMentions) {
    const remove = () => {
      if (mention.source === 'attachment') releaseUpload(mention);
      state.composerMentions = state.composerMentions.filter(item => item !== mention);
      refreshComposer();
      $('#prompt').focus();
    };
    if (mention.source === 'attachment') {
      const retry = mention.error && uploadFiles.has(mention) ? () => retryAttachment(mention) : null;
      tray.append(attachmentCard(mention, remove, retry));
      continue;
    }
    const chip = element('div', 'composer-context-chip');
    chip.dataset.contextId = mention.id;
    chip.innerHTML = `${uiIcon(mention.icon || 'file')}<span>${escapeHtml(mention.title)}</span><button type="button" aria-label="移除 ${escapeHtml(mention.title)}">${uiIcon('x')}</button>`;
    chip.querySelector('button').onclick = remove;
    tray.append(chip)
  }
  tray.hidden = !state.composerMentions.length
}

function selectComposerAutocomplete(index = autocompleteState.selected) {
  const item = autocompleteState.items[index];
  const match = autocompleteState.match;
  if (!item || !match) return;
  if (item.id === 'compact' && compactBlockReason()) {
    syncCompactHint();
    return;
  }
  closeComposerAutocomplete();
  if (item.id === 'side') return runSideCommand();
  if (item.source === 'skill' || item.source === 'native') return selectSkill(item, match);
  if (item.source === 'action') return openFolderPicker();
  if (item.source) {
    applyAutocompleteToken(match, '@' + (item.source === 'task' ? item.title : item.path));
    if (!state.composerMentions.some(mention => mention.id === item.id)) state.composerMentions.push({...item});
    renderContextTray();
  } else {
    $('#prompt').value = item.template?.text || '';
    resizePrompt();
    item.run?.();
  }
}

function runSideCommand(text = '') {
  if (!features.sideChat?.openSideChat(text)) return;
  $('#prompt').value = '';
  resizePrompt();
}

export function handlePromptInput() {
  resizePrompt();
  updateComposerAutocomplete()
}

export function handlePromptKeydown(event) {
  // Some browsers report an IME key as 229 at the composition boundary.
  if (event.isComposing || event.keyCode === 229) return;
  const {items, pending, match} = autocompleteState;
  if (!$('#composerAutocomplete').hidden && (items.length || pending)) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveComposerAutocomplete(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      event.preventDefault();
      if (!pending || !match.query || autocompleteState.selected || items[0]?.id === match.query.toLowerCase()) selectComposerAutocomplete();
      else pending.then(() => {
        if (autocompleteState.match === match) selectComposerAutocomplete();
      });
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeComposerAutocomplete();
      return;
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (hasComposerInput()) $('#composer').requestSubmit();
  }
}

async function resumeActiveThread() {
  if (!state.active) return null;
  const threadId = state.active.id, generation = activeThreadSyncGeneration;
  const resumed = await rpc('thread/resume', {threadId, excludeTurns: true});
  if (generation !== activeThreadSyncGeneration || threadId !== state.active?.id) return null;
  state.active = {...state.active, ...resumed.thread, turns: state.active.turns};
  renderHeader();
  return resumed;
}
const attachmentButton = document.querySelector('[data-composer-control="add"]');
const attachmentInput = $('#composerFileInput');
// 原文件只在当前页面排队、上传或等待重试期间保留，不写进草稿。
const uploadFiles = new WeakMap();
let attachmentUploadQueue = Promise.resolve();
let composerDraftId = 0;

function releaseUpload(item) {
  uploadFiles.delete(item);
  item.controller?.abort();
  if (item.preview) URL.revokeObjectURL(item.preview);
  delete item.controller;
  delete item.preview;
}

// 没有上传路径的文件无法随草稿恢复。弹窗内的操作直接在弹窗中提示。
export function canSwitchWithAttachments(hint) {
  const pending = state.composerMentions.find(incompleteAttachment);
  if (!pending) return true;
  const message = !pending.error ? '请等附件上传完成或移除后再切换' :
    uploadFiles.has(pending) ? '请先重试或移除上传失败的附件' : '请先移除超过大小限制的附件';
  if (hint) hint.textContent = message;
  else toast(message);
  return false;
}

export function beginComposerDraft() {
  composerDraftId++;
  if (state.composerMentions.some(incompleteAttachment)) {
    state.composerMentions.filter(incompleteAttachment).forEach(releaseUpload);
    state.composerMentions = state.composerMentions.filter(item => !incompleteAttachment(item));
    renderContextTray();
  }
}

export function restoreComposerDraft(threadId = state.active?.id) {
  restoreDraft(threadId, currentComposerCwd());
  if (state.models.length) renderModels();
  refreshComposer();
}

function connectionBlockReason() {
  if (!state.connected) return '连接已断开，请等待重新连接';
  if (state.recovering || (!state.active && rememberedThreadId)) return '正在恢复会话，请稍后重试';
  return '';
}

export function syncAttachmentUploadControls() {
  const incomplete = state.composerMentions.filter(incompleteAttachment);
  const uploading = incomplete.some(item => !item.error);
  const blocked = !!connectionBlockReason();
  attachmentButton.disabled = uploading || blocked;
  if (uploading) {
    if (attachmentButton.getAttribute('aria-busy') !== 'true') beginPending(attachmentButton)
  } else endPending(attachmentButton);
  attachmentButton.setAttribute('aria-label', uploading ? '正在上传附件…' : '附加文件');
  const send = $('#sendButton');
  send.disabled = blocked || (send.dataset.submitMode !== 'stop' && incomplete.length > 0);
  $('#insertNow').disabled = blocked || incomplete.length > 0;
}

let pickerDraft;
attachmentButton.onclick = () => {
  pickerDraft = composerDraftId;
  attachmentInput.click();
};
attachmentInput.onchange = () => {
  const files = [...attachmentInput.files];
  attachmentInput.value = '';
  if (pickerDraft !== composerDraftId) return toast('会话已切换，请重新选择附件');
  queueAttachmentUploads(files);
};
$('#prompt').addEventListener('paste', event => {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const files = clipboard.files?.length ? [...clipboard.files] : [...(clipboard.items || [])]
    .filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
  if (!files.length) return;
  // 文件管理器可能同时提供路径或文件名，不能再让浏览器粘贴一份文字。
  event.preventDefault();
  queueAttachmentUploads(files);
});

export function queueAttachmentUploads(files) {
  if (!files.length) return;
  // 手机从相册返回时可能正在同步历史。原草稿仍在就接收附件，发送继续等待同步完成。
  if (!state.active && rememberedThreadId) return toast('会话正在加载，请稍后添加附件');
  for (const file of files) {
    const extension = file.type.match(/^image\/(png|jpeg|gif|webp|bmp|avif)$/i)?.[1];
    const title = extension && !file.name?.includes('.') ? (file.name || 'clipboard-image') + '.' + extension :
      file.name || 'clipboard-file';
    const item = {source:'attachment', title, size:file.size};
    state.composerMentions.push(item);
    if (file.size > 25 * 1024 * 1024) {
      item.error = '超过 25 MiB，请移除';
      toast(`${title} 超过单个附件 25 MiB 的上限`);
      continue;
    }
    uploadFiles.set(item, file);
    scheduleUpload(item);
  }
  refreshComposer();
}

function retryAttachment(item) {
  if (!item.error || !uploadFiles.has(item) || !state.composerMentions.includes(item)) return;
  const reason = connectionBlockReason();
  if (reason) return toast(reason);
  delete item.error;
  scheduleUpload(item);
  refreshComposer();
}

function scheduleUpload(item) {
  const draftId = composerDraftId;
  if (previewableImage(item.title)) item.preview = URL.createObjectURL(uploadFiles.get(item));
  attachmentUploadQueue = attachmentUploadQueue.then(() => uploadAttachment(item, draftId));
}

async function uploadAttachment(item, draftId) {
  const current = () => draftId === composerDraftId && state.composerMentions.includes(item);
  if (!current()) return releaseUpload(item);
  const file = uploadFiles.get(item);
  item.controller = new AbortController();
  try {
    const response = await agentFetch(`/api/files/upload?name=${encodeURIComponent(item.title)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
      signal: item.controller.signal,
    });
    const result = await response.json().catch(() => null);
    const title = uploadName(result?.path);
    if (!response.ok || !title) {
      const message = response.status === 404
        ? '当前服务不支持上传，请重启 EasyTell UI 后刷新页面。'
        : `上传失败（HTTP ${response.status}）`;
      throw new Error(result?.error || message);
    }
    if (current()) {
      item.path = result.path;
      item.title = title;
    }
  } catch (error) {
    if (!current()) return;
    item.error = '上传失败，点击重试';
    toast(`${item.title} · ${error.message}`);
  } finally {
    releaseUpload(item);
    if (current()) {
      if (item.error) uploadFiles.set(item, file);
      refreshComposer();
    }
  }
}

// 已声明权限的入口必须使用它自己的策略。未完成加载时不能按默认权限发起请求。
function permissionPolicy() {
  if (!state.config.capabilities.permissions) return null;
  if (!features.permissions) throw new Error('权限设置尚未就绪，请稍后重试');
  return features.permissions;
}

function turnOptions(cwd) {
  const policy = permissionPolicy()?.permissionTurnPolicy(cwd);
  return {cwd, model:state.selectedModel, effort:$('#effortSelect').value || null, ...policy, ...features.plan?.turnOptions()};
}

export async function compactThread() {
  const origin = state, threadId = state.active?.id;
  const current = () => origin === state && threadId === state.active?.id;
  const reason = connectionBlockReason() || compactBlockReason();
  if (reason) return toast(reason);
  try {
    if (state.active.canAcceptDirectInput !== true) await resumeActiveThread();
    if (!current() || connectionBlockReason()) return;
    await rpc('thread/compact/start', {threadId});
    if (!current()) return;
    toast('已开始压缩上下文');
    scheduleActiveThreadSync(0);
  } catch (error) {
    if (current()) toast(error.message, 5200)
  }
}

export function submitPrompt(event) {
  event.preventDefault();
  // 只有明确操作“停止”按钮才中断任务。输入框回车和消息重放只能发送。
  const button = $('#sendButton');
  if (event.submitter === button && button.dataset.submitMode === 'stop') {
    const turnId = activeTurnId();
    if (turnId && state.active && !submitting && !connectionBlockReason()) return interrupt(state.active.id, turnId);
    return;
  }
  return sendDraft();
}

async function interrupt(threadId, turnId) {
  try {
    await rpc('turn/interrupt', {threadId, turnId});
  } catch (error) {
    if (state.active?.id !== threadId) return;
    if (bridgeErrorCode(error) === NO_ACTIVE_TURN) {
      if (activeTurnId() === turnId) setActiveTurnId('');
      scheduleActiveThreadSync(0);
    } else toast(threadInputErrorMessage(error), 5200);
  }
}

async function startConversation(cwd) {
  const projectless = state.projectless;
  const draft = composerDraftId;
  const result = await rpc('thread/start', {
    cwd, model: state.selectedModel, ...permissionPolicy()?.permissionThreadPolicy(), sessionStartSource: 'startup',
    groupId:state.config.team ? currentFolder().id : undefined
  });
  if (state.active || draft !== composerDraftId) throw new Error('会话已切换，消息未发送');
  state.active = addStartedThread({...result.thread, projectless, canAcceptDirectInput: true});
  attachDraftToThread(state.active.id);
  saveThreadModel(state.active.id);
  if (!projectless) restoreSelectedWorkspace(cwd);
  rememberActiveThread(state.active.id);
  renderContextUsage();
  renderHeader();
  renderThreads();
  $('#conversation').replaceChildren();
}

export let submitting = false;
// 答案始终按纯文本处理，不借用主输入框，也不把回答排到正在等待它的任务后面。
export async function sendQuestionAnswer(threadId, sourceTurnId, text) {
  if (submitting) throw new Error('正在发送消息，请稍后重试');
  if (state.active?.id !== threadId) throw new Error('会话已切换，回答未发送');
  const blocked = connectionBlockReason();
  if (blocked) throw new Error(blocked);
  if (currentQueue()?.compacting) throw new Error('请等待上下文压缩完成');
  submitting = true;
  try {
    if (!activeTurnId() && state.active.canAcceptDirectInput !== true) await resumeActiveThread();
    if (state.active?.id !== threadId) throw new Error('会话已切换，回答未发送');
    const running = activeTurnId(), cwd = currentComposerCwd() || state.config.home;
    const reason = connectionBlockReason() || (!running && turnSettingsBlockReason());
    if (reason) throw new Error(reason);
    const input = [{type: 'text', text}];
    if (running) {
      if (!config.capabilities.steer) throw new Error('请等待当前任务结束后再回答');
      if (running !== sourceTurnId) throw new Error('当前任务已切换，回答未发送');
      await rpc('turn/steer', {threadId, expectedTurnId: running, input, cwd});
    } else {
      await startTurn({threadId, input, ...turnOptions(cwd)});
    }
  } catch (error) {
    throw new Error(threadInputErrorMessage(error));
  } finally {
    submitting = false;
    scheduleActiveThreadSync(0);
  }
}

async function startTurn(turn) {
  state.readingHistory = false;
  const previousNotice = state.lastNotice;
  const optimisticId = 'local-' + Date.now();
  upsertItem({id: optimisticId, type: 'userMessage', content: turn.input}, 'optimistic');
  try {
    const result = await rpc('turn/start', turn);
    if (result.handled) {
      state.items.get(optimisticId)?.remove();
      state.items.delete(optimisticId);
      if (state.lastNotice === previousNotice) toast('指令已交给扩展处理');
    }
    if (state.active?.id === turn.threadId && !activeTurnId() && result.turn?.status === 'inProgress') {
      setActiveTurnId(result.turn.id);
    }
  } catch (error) {
    state.items.get(optimisticId)?.remove();
    state.items.delete(optimisticId);
    throw error;
  }
}

// 发送历史版本的输入时保留当前草稿，沿用正常发送时的模型、权限和并发限制。
export async function sendVersion(input, options) {
  const reason = connectionBlockReason() || turnSettingsBlockReason();
  if (reason) throw new Error(reason);
  if (submitting || activeTurnId() || currentQueue()?.items.length || currentQueue()?.compacting) {
    throw new Error('请等待当前任务和队列结束');
  }
  submitting = true;
  try {
    await rpc('turn/start', {threadId:state.active.id, input, ...options, ...turnOptions(state.active.cwd)});
  } finally { submitting = false }
}

// 直接粘贴「/技能名 任务」时补上技能路径，重名时仍让用户选。
function applySkillCommand(available, field, name, id, args) {
  const exact = available.filter(skill => skill.name.toLowerCase() === id);
  const matches = exact.length ? exact : available.filter(skill => skill.command.toLowerCase() === id);
  if (!matches.length) return true;
  const start = field.value.indexOf('/'), end = start + name.length + 1;
  if (matches.length > 1) {
    field.focus();
    field.setSelectionRange(end, end);
    updateComposerAutocomplete();
    toast('有多个同名技能，请从列表中选择');
    return false;
  }
  selectSkill(matches[0], {start, end});
  return Boolean(args);
}

function webCommand(id) {
  const builtin = slashCommands.find(item => item.id === id);
  const template = state.library.templates.find(item => item.command === id);
  const run = builtin?.run || directCommands.get(id);
  if (builtin || template || run) return {builtin, template, run};
}

export async function sendDraft({insert = false, attachments = [], replay = false} = {}) {
  if (submitting) return;
  const field = $('#prompt');
  const origin = state.active?.id;
  const blocked = connectionBlockReason();
  if (blocked) return toast(blocked);
  let text = field.value.trim();
  if (!hasComposerInput() && !attachments.length) return;
  if (state.composerMentions.some(incompleteAttachment)) return;
  closeComposerAutocomplete();
  features.permissions?.closePermissionMenu();
  const draft = composerDraftId;
  const cwd = currentComposerCwd() || state.config.home;
  const command = !replay && text.match(/^\/([^\s/]+)(?:\s+([\s\S]+))?$/);
  if (command) {
    const [, name, args] = command, id = name.toLowerCase();
    // 原生命令优先于网页快捷指令，普通技能则排在网页快捷指令后面。
    const native = config.capabilities.skills && config.capabilities.nativeCommands;
    let web = !native && webCommand(id);
    if (!web && config.capabilities.skills) {
      const before = field.value;
      let available;
      submitting = true;
      try {
        available = await workspaceSkills(cwd);
      } catch (error) {
        return toast(error.message);
      } finally {
        submitting = false;
      }
      if (draft !== composerDraftId || origin !== state.active?.id || field.value !== before) return;
      if (native) {
        if (!available.some(item => item.name === name)) web = webCommand(id);
      } else {
        if (cwd !== (currentComposerCwd() || state.config.home)) return;
        if (!applySkillCommand(available, field, name, id, args)) return;
        text = field.value.trim();
      }
    }
    if (web) {
      const {builtin, template, run} = web;
      if (builtin && !supported(builtin)) return toast('当前 Agent 不支持' + builtin.requires);
      if (id === 'side') return runSideCommand(args);
      if (template) {
        text = [template.text, args].filter(Boolean).join('\n');
      } else if (id === 'plan' && args) {
        features.plan?.setPlanMode(true);
        text = args;
      } else {
        if (args) return toast('该命令不接受额外内容');
        if (id === 'compact') {
          const reason = compactBlockReason();
          if (reason) return toast(reason);
        }
        field.value = '';
        resizePrompt();
        run();
        return;
      }
    }
  }
  const turnId = activeTurnId();
  if (insert && !config.capabilities.steer) return toast('当前 Agent 不支持插入消息');
  if (!insert && turnId && !config.capabilities.queue) return toast('请等待当前任务结束后再发送');
  if (insert && (!turnId || state.planMode)) return toast('计划消息需要单独执行');
  const reason = connectionBlockReason() || turnSettingsBlockReason();
  if (reason) return toast(reason);
  if (currentQueue()?.compacting) return toast('请等待上下文压缩完成');
  const files = state.composerMentions.filter(item => item.source === 'attachment');
  if (files.some(file => !file.path)) return;
  const submitted = captureDraft();
  const skills = state.composerMentions.filter(item => item.source === 'skill')
    .map(({name, path}) => ({type:'skill', name, path}));
  if (!config.capabilities.skills && skills.length) return toast('当前 Agent 不支持技能，请移除技能引用');
  // 标签只在提交时变成正文标记，技能路径仍随同一条消息发送。
  if (skills.length) {
    const markers = new Set(skills.map(skill => '$' + skill.name));
    for (const token of text.match(/\$[\w-]+(?::[\w-]+)*/g) || []) markers.delete(token);
    text = [...markers, text].join(' ').trim();
  }
  const input = [...buildUserInput(text, files), ...skills, ...attachments];
  const settings = turnOptions(cwd);
  const queue = Boolean(turnId || currentQueue()?.items.length);
  submitting = true;
  try {
    if (!origin) {
      resetActiveThreadSync();
      await startConversation(cwd);
    } else if (state.active.canAcceptDirectInput !== true) {
      await resumeActiveThread();
    }
    if (composerDraftId !== draft || (origin && origin !== state.active?.id)) return;
    const unavailable = connectionBlockReason();
    if (unavailable) return toast(unavailable);
    const threadId = state.active.id;
    const turn = {threadId, input, ...settings};
    if (insert) {
      await rpc('turn/steer', {threadId, expectedTurnId: turnId, input, cwd});
    } else if (queue) {
      await enqueueDraft(turn, turnId, submitted);
    } else {
      await startTurn(turn);
    }
    if (clearSentDraft(threadId, submitted)) {
      field.value = '';
      state.composerMentions = [];
      refreshComposer();
    }
  } catch (error) {
    toast(threadInputErrorMessage(error), 5200);
    scheduleActiveThreadSync(0);
  } finally {
    submitting = false
  }
}

$('#insertNow').onclick = () => sendDraft({insert: true});
