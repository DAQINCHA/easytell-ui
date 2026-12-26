import { features } from "../connection/features.js";
import { renderQueue } from "../composer/queue.js";
import { agentKey, agentStorage, tabSelection, workspaceKey as storageKey } from "../connection/access.js";
import { currentFolder, groupFor, groupKey, groupMenu, teamGroups, syncGroupControl } from "../workspace/team-groups.js";
import { sessionOptions } from "./versions.js";
import { invalidateThreadSummaries, refreshThreadList, resetActiveThreadSync, setActiveTurnId } from "../connection/sync.js";
import { brandMark } from "../ui/brand.js";
import { icon as uiIcon, iconSvg } from "../ui/icons.js";
import { requestWaitingState } from "../../shared/agent-messages.js";
import { waitingStates } from "../messages/surfaces.js";
import { sidebarThreadView } from "../ui/core.js";
import { revealScene } from "../ui/motion.js";
import { $, escapeHtml, formatAge, hasComposerInput, state, toast } from "../ui/context.js";
import { pendingApprovals, rpc } from "../connection/bridge.js";
import { beginComposerDraft, canSwitchWithAttachments, closeComposerAutocomplete } from "../composer/input.js";
import { deleteThreadDraft, hasThreadDraft } from "../composer/drafts.js";
import { hasPendingQuestions } from "../messages/questions.js";
import { captureReadingPosition, clearHistoryControls, openThread, stopHistoryAnchor } from "./history.js";
import { deleteThreadModel, renderContextUsage } from "../composer/models.js";
import { renderSideFiles, setMobileSidebarOpen, setSidePanelOpen } from "../ui/panels.js";
import { renderSideTasks } from "../messages/timeline.js";
import { refreshComposerPlaceholder, setWorkspace, syncProjectControl } from "../workspace/picker.js";

const ACTIVE_THREAD_STORAGE_KEY = storageKey('easy-baton-active-thread');
const THREAD_LEFT_AT_KEY = storageKey('easy-baton-thread-left-at');
const THREAD_RESTORE_MS = 5 * 60_000;
// 当前标签页的会话和草稿始终一起切换，断线重连时不采用其他窗口的新选择。
let rememberedThreadId, leftAt, expiredThreadId;
function readThreadSelection() {
  rememberedThreadId = tabSelection.getItem(ACTIVE_THREAD_STORAGE_KEY);
  leftAt = Number(tabSelection.getItem(THREAD_LEFT_AT_KEY));
  expiredThreadId = null;
  // 超时先按新会话准备输入框和模型，避免把新消息写进旧草稿。
  if (rememberedThreadId && leftAt > 0 && Date.now() - leftAt >= THREAD_RESTORE_MS && !hasThreadDraft(rememberedThreadId)) {
    expiredThreadId = rememberedThreadId;
    rememberedThreadId = null;
  }
}
readThreadSelection();

// 后台页面可能被直接回收。仍在内存时切回来只清掉离开时间，不切换会话。
function recordThreadVisibility(hidden) {
  if (!rememberedThreadId) return;
  tabSelection.setItem(THREAD_LEFT_AT_KEY, hidden ? String(Date.now()) : null,
    agentStorage.getItem(ACTIVE_THREAD_STORAGE_KEY) === rememberedThreadId);
}
document.addEventListener('visibilitychange', () => recordThreadVisibility(document.hidden));
window.addEventListener('pagehide', () => recordThreadVisibility(true));

const SIDEBAR_PROJECT_EXPANSION_KEY = storageKey('easy-baton-sidebar-project-expansion');
const REMOVED_WORKSPACES_KEY = 'easy-baton-removed-workspaces';
let removedWorkspaces = readRemovedWorkspaces();
const sidebarActiveTurns = new Map();
const sidebarGroupByThread = new Map();
const titleRequests = new Map();
// 切换会话时保留已自动展开的分组，只有手动折叠或展开才写入本地设置。
const expandedByDefault = new Set(['__pinned__']);
// “展开全部”只在当前页面生效，列表刷新和切换会话不重置。
const fullThreadLists = new Set();
// 只在当前标签页内记录每个 Agent 的最后一个视图，不保存正文或 DOM。
const agentViews = new Map();
let sidebarProjectExpansion = readProjectExpansion();
function readProjectExpansion() {
  try {
    return JSON.parse(agentStorage.getItem(SIDEBAR_PROJECT_EXPANSION_KEY) || '{}')
  } catch {
    return{}
  }
}

function sidebarPosition() {
  const sidebar = $('.sidebar-scroll');
  if (!sidebar.scrollTop) return null;
  const top = sidebar.getBoundingClientRect().top;
  const row = [...$('#threadList').querySelectorAll('.sidebar-project-threads.expanded > .thread-item')].find(node => {
    const rect = node.getBoundingClientRect();
    return rect.height && rect.bottom > top && rect.top < top + sidebar.clientHeight;
  });
  return {top:sidebar.scrollTop, id:row?.dataset.id, offset:row && row.getBoundingClientRect().top - top};
}

export function restoreSidebarPosition() {
  const position = state.resumeSidebar;
  if (!position) return;
  state.resumeSidebar = null;
  const sidebar = $('.sidebar-scroll');
  if (sidebar.scrollTop) return;
  const row = position.id && $('#threadList').querySelector(`.sidebar-project-threads.expanded > .thread-item[data-id="${CSS.escape(position.id)}"]`);
  const rect = row && row.getBoundingClientRect();
  sidebar.scrollTop = rect?.height ? rect.top - sidebar.getBoundingClientRect().top - position.offset : position.top;
}

export function leaveAgentThreads() {
  agentViews.set(state.config.agent.id, {
    position:state.resumePosition || captureReadingPosition(),
    sidebar:state.resumeSidebar || sidebarPosition(),
    expanded:[...expandedByDefault], full:[...fullThreadLists],
  });
  recordThreadVisibility(true);
  invalidateThreadSummaries();
  resetActiveThreadSync();
  beginComposerDraft();
  closeComposerAutocomplete();
  clearConversationRuntime();
  setActiveTurnId('');
  titleRequests.clear();
}

export function restoreAgentThreads() {
  readThreadSelection();
  const view = agentViews.get(state.config.agent.id);
  state.resumePosition = view?.position?.threadId === (rememberedThreadId || expiredThreadId) ? view?.position : null;
  state.resumeSidebar = view?.sidebar || null;
  removedWorkspaces = readRemovedWorkspaces();
  sidebarProjectExpansion = readProjectExpansion();
  sidebarActiveTurns.clear();
  sidebarGroupByThread.clear();
  expandedByDefault.clear();
  expandedByDefault.add('__pinned__');
  fullThreadLists.clear();
  for (const key of view?.expanded || []) expandedByDefault.add(key);
  for (const key of view?.full || []) fullThreadLists.add(key);
  features.review?.resetReviewState();
  renderThreadTitle();
  $('#threadList').replaceChildren();
  $('.sidebar-scroll').scrollTop = 0;
}

// 通知直达覆盖上次停留的位置，即使通知和旧锚点属于同一会话也要跟进到最新消息。
export function setAgentThreadTarget(threadId) {
  if (!threadId) return;
  state.resumePosition = null;
  state.resumeSidebar = null;
  rememberActiveThread(threadId);
}

function clearConversationRuntime({keepPanel = false} = {}) {
  if (!keepPanel) {
    if (!$('#sideChatPanel').hidden) setSidePanelOpen(false);
    else features.sideChat?.dispose();
  }
  stopHistoryAnchor();
  clearHistoryControls();
  state.historyScrollTop = 0;
  state.readingHistory = false;
  state.shownCompletion = null;
  state.items.clear();
  state.turns.clear();
  state.activities.clear();
  state.activityItems.clear();
  state.sideTasks.clear();
  state.dividers.clear();
  state.requestCards.clear();
  state.liveQuestions.clear();
  $('#questionDeck').replaceChildren();
  renderSideTasks()
}

function rememberActiveThread(id, remember = true) {
  if (state.resumePosition?.threadId !== id) state.resumePosition = null;
  expiredThreadId = null;
  rememberedThreadId = id;
  if (id) {
    tabSelection.setItem(ACTIVE_THREAD_STORAGE_KEY, String(id));
    recordThreadVisibility(document.hidden);
  } else {
    tabSelection.setItem(ACTIVE_THREAD_STORAGE_KEY, null, remember);
    tabSelection.setItem(THREAD_LEFT_AT_KEY, null, remember);
  }
}

export async function restoreLastThread() {
  if (state.active) return;
  if (rememberedThreadId) return openThread(rememberedThreadId, null, {position:state.resumePosition});
  const threadId = expiredThreadId;
  if (!threadId) return;

  // 超时后只查运行状态。队列和审批也可能正在等用户处理。
  const origin = state;
  const metadata = await rpc('thread/read', {threadId, includeTurns: false}).catch(() => null);
  if (origin !== state || expiredThreadId !== threadId) return;
  expiredThreadId = null;
  const thread = metadata?.thread ?? state.threads.find(row => row.id === threadId);
  const pending = state.queues.has(threadId) ||
    [...pendingApprovals.values()].some(request => request.params?.threadId === threadId);
  if (thread?.status?.type === 'active' || pending) {
    // 等待期间用户可能已开始输入，或从搜索结果打开另一条会话。
    if (hasComposerInput() || state.newGroupId !== undefined || $('#conversation').getAttribute('aria-busy') === 'true') return;
    return openThread(threadId, null, {metadata, position:state.resumePosition});
  } else if (thread) {
    rememberActiveThread(null, agentStorage.getItem(ACTIVE_THREAD_STORAGE_KEY) === threadId &&
      Number(agentStorage.getItem(THREAD_LEFT_AT_KEY)) === leftAt);
  }
}

function startNewTask({cwd, groupId} = {}) {
  if (!canSwitchWithAttachments()) return;
  const wasReading = Boolean(state.active || $('#conversation').getAttribute('aria-busy') === 'true');
  setMobileSidebarOpen(false);
  resetActiveThreadSync();
  beginComposerDraft();
  setActiveTurnId('');
  rememberActiveThread(null);
  state.active = null;
  state.newGroupId = groupId;
  state.turnWindow = null;
  clearConversationRuntime();
  state.changes.clear();
  features.review?.resetReviewState();
  closeComposerAutocomplete();
  renderThreadTitle();
  refreshComposerPlaceholder();
  renderContextUsage();
  if (cwd !== undefined) {
    setWorkspace(cwd);
  } else {
    syncProjectControl();
    showEmpty();
    renderSideFiles();
  }
  if (wasReading) revealScene($('#conversation'), 'back');
  renderThreads();
  $('#prompt').focus()
}

function titleOf(t) {
  return (t.name || t.preview || '未命名任务').replace(/\s+/g, ' ').trim().slice(0, 110)
}

export function renderThreadTitle() {
  const thread = state.active;
  const pending = titleRequests.has(thread?.id);
  const title = thread ? titleOf(thread) : '新任务';
  const label = $('#threadTitle'), button = $('#regenerateTitle');
  const display = pending ? '正在生成标题…' : title;
  if (label.textContent !== display) label.textContent = display;
  const tab = (thread ? title + ' · ' : '') + 'EasyTell UI · ' + state.config.agent.name;
  if (document.title !== tab) document.title = tab;
  const hasMessages = thread?.preview?.trim() || state.items.size || thread?.turns?.some(turn =>
    turn.items?.some(item => item.type === 'userMessage' || item.type === 'agentMessage'));
  button.hidden = !state.config.capabilities.regenerateTitle || !thread?.id || thread.ephemeral || !(pending || hasMessages);
  button.disabled = pending;
}

export async function regenerateTitle() {
  const threadId = state.active?.id;
  if (!threadId || titleRequests.has(threadId) || $('#regenerateTitle').hidden) return;
  const request = new AbortController();
  titleRequests.set(threadId, request);
  renderThreadTitle();
  const timer = setTimeout(() => request.abort(), 100000);
  try {
    const {name} = await rpc('host/thread/regenerateTitle', {threadId, model:state.selectedModel}, request.signal);
    // A rename notification may have arrived before the HTTP response.
    if (name && titleRequests.get(threadId) === request) updateThreadName(threadId, name);
  } catch (error) {
    if (titleRequests.get(threadId) === request) {
      toast(request.signal.aborted ? '生成标题超时，请稍后重试' : '生成标题失败，' + error.message, 4500);
    }
  } finally {
    clearTimeout(timer);
    if (titleRequests.get(threadId) === request) {
      titleRequests.delete(threadId);
      if (state.active?.id === threadId) renderThreadTitle();
    }
  }
}

export function updateThreadName(id, name) {
  const pending = titleRequests.delete(id);
  const listed = state.threads.find(thread => thread.id === id);
  const active = state.active?.id === id ? state.active : null;
  if (!pending && (!listed || listed.name === name) && (!active || active.name === name)) return;
  invalidateThreadSummaries();
  if (listed) listed.name = name;
  if (active) {
    active.name = name;
    renderThreadTitle();
  }
  renderThreads();
}

function shortPath(path = '') {
  const home = state.config.home;
  return home && path.startsWith(home) ? '~'+path.slice(home.length) : path
}

function withSidebarProject(thread) {
  if (!thread.projectId && (thread.projectless || thread.workspaceKind === 'projectless')) return {...thread, sidebarProject: undefined};
  if (thread.sidebarProject) return thread;
  const match = state.threads.find(item => item.sidebarProject && (thread.projectId
  ? item.sidebarProject.id === thread.projectId
  : thread.cwd && !item.projectId && item.cwd === thread.cwd));
  return match ? {...thread, sidebarProject: match.sidebarProject} : thread;
}

function addStartedThread(thread) {
  const index = state.threads.findIndex(item => item.id === thread.id);
  const started = withSidebarProject({...state.threads[index], ...thread});
  if (index < 0) {
    // 首条消息写入前，thread/list 可能还查不到新会话。空会话不长期占用侧栏。
    if (!started.ephemeral) started.pendingListUntil = Date.now() + 60_000;
    state.threads.unshift(started);
  } else state.threads[index] = started;
  state.threadListSignature = '';
  return started;
}

export function sidebarProjectKey(thread = {}) {
  if (thread.sidebarProject) return 'project:'+thread.sidebarProject.id;
  if (thread.projectless || thread.workspaceKind === 'projectless' || !thread.cwd) return '__tasks__';
  return String(thread.cwd).replace(/\/+$/, '') || '/';
}

function sidebarProjectName(key) {
  if (key === '__tasks__') return'任务';
  if (key === state.config.home) return'主目录';
  return key.split('/').filter(Boolean).at(-1) || key
}

function workspaceKey(path) {
  const cwd = path.replace(/^~/, state.config.home).replace(/\/+$/, '') || '/';
  const current = state.threads.find(thread => thread.cwd === cwd && thread.sidebarProject);
  return current ? sidebarProjectKey(current) : cwd;
}

function currentSidebarProjectKey() {
  if (state.config.team) return groupKey(currentFolder().id);
  if (state.active) return sidebarProjectKey(state.active);
  if (state.projectless) return '__tasks__';
  return workspaceKey(state.workspaceContext?.cwd || $('#projectPath').textContent || '');
}

function saveSidebarProjectExpansion() {
  agentStorage.setItem(SIDEBAR_PROJECT_EXPANSION_KEY, JSON.stringify(sidebarProjectExpansion))
}

// 工作区由会话列表生成。只记录侧栏的显示偏好，不改变会话或磁盘目录。
function readRemovedWorkspaces() {
  try {
    const entries = JSON.parse(agentStorage.getItem(REMOVED_WORKSPACES_KEY) || '[]');
    return new Map(entries.filter(([key, label]) =>
      typeof key === 'string' && (key.startsWith('/') || key.startsWith('project:')) && typeof label === 'string'));
  } catch {
    return new Map();
  }
}

function saveWorkspaceVisibility(key, label) {
  const next = new Map(removedWorkspaces);
  if (label) next.set(key, label);
  else if (!next.delete(key)) return;
  try {
    agentStorage.setItem(REMOVED_WORKSPACES_KEY, JSON.stringify([...next]));
  } catch {
    alert('无法保存工作区列表，请检查浏览器是否允许此网站存储数据。');
    return;
  }
  removedWorkspaces = next;
  return true;
}

function restoreSelectedWorkspace(path) {
  if (removedWorkspaces.size) saveWorkspaceVisibility(workspaceKey(path), null);
}

function workspaceDirectory(group) {
  // 一个项目可能包含多个目录，使用组内最近修改的会话所在目录。
  return group.key.startsWith('project:') ? group.threads.find(thread => thread.cwd)?.cwd : group.key;
}

function workspaceActions(group, label) {
  function actionButton(action, icon, title) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-button small workspace-action';
    button.dataset.workspaceAction = action;
    button.title = title;
    button.setAttribute('aria-label', title + ' · ' + label);
    button.innerHTML = uiIcon(icon);
    return button;
  }
  const create = actionButton('new', 'plus', '新建会话');
  if (state.config.team) {
    create.onclick = () => {
      sidebarProjectExpansion[group.key] = true;
      startNewTask({groupId:group.id});
    };
    const options = actionButton('options', 'ellipsis', '文件夹选项');
    options.setAttribute('aria-haspopup', 'dialog');
    options.setAttribute('aria-controls', 'groupDialog');
    options.setAttribute('aria-expanded', 'false');
    options.onclick = () => groupMenu(group, options);
    return [create, options];
  }
  create.onclick = () => {
    const cwd = workspaceDirectory(group);
    if (!cwd) return toast('找不到该工作区的目录，请重新选择文件夹。');
    sidebarProjectExpansion[group.key] = true;
    startNewTask({cwd});
  };
  const remove = actionButton('remove', 'x', '从侧栏移除');
  remove.onclick = () => {
    if (!confirm(`确认从侧栏移除工作区“${label}”吗？\n文件和会话记录都会保留，之后可在“选择项目文件夹”里恢复。`)) return;
    if (!saveWorkspaceVisibility(group.key, label)) return;
    renderThreads();
    toast('已从侧栏移除，可在“选择项目文件夹”中恢复。');
  };
  return [create, remove];
}

function renderRemovedWorkspaces() {
  const section = $('#removedWorkspaces'), list = $('#removedWorkspaceList');
  section.hidden = !removedWorkspaces.size;
  list.replaceChildren();
  for (const [key, label] of removedWorkspaces) {
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.title = label;
    restore.setAttribute('aria-label', '恢复工作区 ' + label);
    restore.innerHTML = `<span>${escapeHtml(label)}</span><span>恢复</span>`;
    restore.onclick = () => {
      if (!saveWorkspaceVisibility(key, null)) return;
      renderThreads();
      renderRemovedWorkspaces();
    };
    list.append(restore);
  }
}

window.addEventListener('storage', event => {
  if (event.key !== agentKey(REMOVED_WORKSPACES_KEY) && event.key !== null) return;
  removedWorkspaces = readRemovedWorkspaces();
  renderThreads();
  if ($('#folderDialog').open) renderRemovedWorkspaces();
});

function removeFromSidebar(id) {
  state.threads = state.threads.filter(item => item.id !== id);
  if (state.active?.id === id) startNewTask();
  else renderThreads();
  void refreshThreadList();
}

async function archiveThread(thread) {
  if (!state.config.capabilities.archive) return;
  const id = thread.id;
  if (state.active?.id === id && !canSwitchWithAttachments()) return;
  if (thread.status?.type === 'active') return toast('请等待当前任务结束后再归档');
  if (state.queues.has(id)) return toast('请先处理会话中的队列或压缩操作');
  const hasDraft = state.active?.id === id && ($('#prompt').value.trim() || state.composerMentions.length);
  const warning = hasDraft ? '\n恢复会话后，可在当前浏览器继续编辑草稿。' : '';
  if (!confirm(`归档“${titleOf(thread)}”？会话将从侧栏移除，仍可从已归档列表恢复。${warning}`)) return;
  try {
    await rpc('thread/archive', {threadId: id});
    removeFromSidebar(id);
    toast('会话已归档');
  } catch (error) {
    toast(error.message === 'RPC method is not available to browser clients'
      ? '请重启 WebUI 服务以启用归档' : error.message);
  }
}

async function deleteThread(thread) {
  if (!state.config.capabilities.deleteThread || !thread?.id) return;
  const {id} = thread;
  if (state.active?.id === id && !canSwitchWithAttachments()) return;
  const current = state.threads.find(item => item.id === id) || thread;
  if (current.status?.type === 'active') return toast('请等待当前任务结束后再删除');
  if (state.queues.has(id)) return toast('请先处理会话中的队列或压缩操作');
  const warning = features.nativeTree?.deletionWarning() ?? '这将永久删除此会话及其子会话。';
  if (!confirm(`删除“${titleOf(current)}”？\n${warning}`)) return;
  const params = {threadId:id};
  if (state.config.capabilities.confirmNativeDelete) {
    const scope = state.config.team ? '所有团队成员都会失去这条记录。' : '';
    if (!confirm(`再次确认永久删除“${titleOf(current)}”？\n将调用 ${state.config.agent.name} 官方命令，删除原始会话及其子会话和压缩备份。${scope}此操作无法撤销。\n只想从侧栏移除，可取消后选择「归档」。`)) return;
    params.confirmDelete = id;
  }
  try {
    await rpc('thread/delete', params);
    deleteThreadDraft(id);
    features.plan?.deletePlanAnswers(id);
    deleteThreadModel(id);
    state.tokenUsage.delete(id);
    invalidateThreadSummaries();
    removeFromSidebar(id);
    toast('会话已删除');
  } catch (error) {
    toast(error.message || '无法删除会话');
  }
}

// 状态通知和实际请求可能先后抵达。整栏重画时只汇总一次请求，优先展示审批。
function waitingByThread() {
  const waiting = new Map();
  for (const request of pendingApprovals.values()) {
    const id = request.params?.threadId, kind = requestWaitingState(request);
    if (id && kind && waiting.get(id) !== 'waitingOnApproval') waiting.set(id, kind);
  }
  return waiting;
}

function activityKind(threadId, status, waiting) {
  const pending = waiting.get(threadId), flags = status?.activeFlags;
  return pending === 'waitingOnApproval' || flags?.includes('waitingOnApproval') ? 'waitingOnApproval'
    : pending === 'waitingOnUserInput' || flags?.includes('waitingOnUserInput') || hasPendingQuestions(threadId) ? 'waitingOnUserInput'
    : status?.type === 'active' ? 'working'
    : state.unread.has(threadId) && !markingSeen.has(state.unread.get(threadId)) ? 'unread' : '';
}

function showActivity(row, slot, kind) {
  if (slot.dataset.state === kind) return;
  slot.dataset.state = kind;
  const waiting = waitingStates[kind];
  slot.innerHTML = waiting ? uiIcon(waiting.icon)
    : kind === 'unread' ? '<span class="unread-dot"></span>'
    : kind === 'working' ? '<span class="turn-working-spinner thread-working-spinner"></span>' : '';
  slot.title = waiting?.label || (kind === 'unread' ? '已完成，未查看' : kind ? '正在处理' : '');
  if (kind) row.setAttribute('aria-description', slot.title);
  else row.removeAttribute('aria-description');
}

function syncGroupActivity({heading, activity}) {
  const kinds = heading.getAttribute('aria-expanded') === 'false' && activity.size
    ? new Set(activity.values()) : null;
  let slot = heading.querySelector('.group-status');
  if (!kinds) {
    slot?.remove();
    heading.removeAttribute('aria-description');
    return;
  }
  if (!slot) {
    slot = document.createElement('span');
    slot.className = 'icon-slot group-status';
    slot.setAttribute('aria-hidden', 'true');
    heading.append(slot);
  }
  showActivity(heading, slot, kinds.has('waitingOnApproval') ? 'waitingOnApproval'
    : kinds.has('waitingOnUserInput') ? 'waitingOnUserInput' : kinds.has('working') ? 'working' : 'unread');
}

// 重连时未读列表可能先于正文到达，旧内容和打开时的预览都不能替新回复确认已读。
const markingSeen = new Set();
export function threadContentReady() {
  state.shownCompletion = state.unread.get(state.active?.id);
  void markThreadSeen();
}

export async function markThreadSeen() {
  const origin = state, threadId = state.active?.id, unreadId = state.unread.get(threadId);
  if (!unreadId || unreadId !== state.shownCompletion || markingSeen.has(unreadId) ||
      document.hidden || !document.hasFocus() || $('.conversation-shell').inert ||
      !state.connected || state.recovering || $('#conversation').getAttribute('aria-busy') === 'true') return;
  markingSeen.add(unreadId);
  refreshSidebarActivity(threadId);
  try {
    await rpc('host/thread/seen', {threadId, unreadId});
    if (origin.unread.get(threadId) === unreadId) origin.unread.delete(threadId);
  } catch {
    // 断线时保留绿点，下一次成功同步后再确认。
  } finally {
    markingSeen.delete(unreadId);
    if (origin === state) refreshSidebarActivity(threadId);
  }
}
window.addEventListener('focus', markThreadSeen);
document.addEventListener('visibilitychange', markThreadSeen);

function syncSidebarActivity(threadId, status) {
  const group = sidebarGroupByThread.get(threadId);
  if (!group) return;
  const kind = activityKind(threadId, status, waitingByThread());
  if (kind) group.activity.set(threadId, kind);
  else group.activity.delete(threadId);
  syncGroupActivity(group);
  const row = group.threadsNode.querySelector(`.thread-item[data-id="${CSS.escape(threadId)}"]`);
  if (row) showActivity(row, row.querySelector('.thread-status'), kind);
}

export function refreshSidebarActivity(threadId, resolvedFlag) {
  if (!threadId) return;
  const thread = state.threads.find(item => item.id === threadId) || (state.active?.id === threadId ? state.active : null);
  // 提交成功时不必等下一条状态推送。其他尚未结束的同类请求仍由上面的列表保留。
  if (resolvedFlag && thread?.status?.activeFlags?.includes(resolvedFlag)) {
    thread.status = {...thread.status, activeFlags:thread.status.activeFlags.filter(flag => flag !== resolvedFlag)};
    state.threadListSignature = '';
  }
  syncSidebarActivity(threadId, thread?.status);
}

function updateSidebarThreadActivity(method, params) {
  const threadId = params.threadId || state.active?.id;
  if (!threadId) return;
  const turnId = params.turn?.id;
  let status = params.status;
  if (method === 'turn/started') {
    if (turnId) sidebarActiveTurns.set(threadId, turnId);
    status = {type: 'active'};
  } else if (method === 'turn/completed') {
    const active = sidebarActiveTurns.get(threadId);
    if (turnId && active && turnId !== active) return;
    sidebarActiveTurns.delete(threadId);
    status = {type: 'idle'};
  } else if (status?.type !== 'active') {
    sidebarActiveTurns.delete(threadId);
  }
  if (!status) return;
  const index = state.threads.findIndex(item => item.id === threadId);
  if (index >= 0) state.threads[index] = {...state.threads[index], status};
  syncSidebarActivity(threadId, status);
  state.threadListSignature = '';
}

function modifiedAt(thread) {
  return thread.updatedAt ?? thread.createdAt ?? 0;
}

export function threadWorkspaceName(thread) {
  if (state.config.team) return groupFor(thread).name;
  const key = sidebarProjectKey(thread);
  return key === '__tasks__' ? '无项目' : thread.sidebarProject?.name || sidebarProjectName(key);
}

function threadLabel(thread, pinned) {
  const name = document.createElement('span');
  name.className = 'thread-name';
  name.textContent = titleOf(thread);
  if (!pinned) return name;

  const projectless = sidebarProjectKey(thread) === '__tasks__';
  const workspace = document.createElement('span');
  workspace.className = 'thread-workspace';
  workspace.innerHTML = uiIcon(projectless ? 'messageSquare' : 'folderOpen');
  workspace.append(threadWorkspaceName(thread));
  const label = document.createElement('span');
  label.className = 'pinned-thread-label';
  label.append(name, workspace);
  return label;
}

function sessionOptionsButton(thread) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'session-options';
  button.title = '会话选项';
  button.setAttribute('aria-label', button.title + ' · ' + titleOf(thread));
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-controls', 'sessionDialog');
  button.setAttribute('aria-expanded', 'false');
  button.innerHTML = uiIcon('ellipsis');
  button.onclick = event => {
    event.stopPropagation();
    sessionOptions(thread, button);
  };
  return button;
}

export function selectSidebarThread(row) {
  // 点击已列出的会话只需要切换高亮，保留原有的焦点和文件夹展开状态。
  const previous = $('#threadList .thread-item.active');
  if (previous && previous !== row) {
    previous.classList.remove('active');
    previous.removeAttribute('aria-current');
  }
  row.classList.add('active');
  row.setAttribute('aria-current', 'true');
  expandedByDefault.add(row.closest('.sidebar-project-group').dataset.project);
  renderQueue();
}

function threadGroups(pins) {
  const groups = new Map();
  // 先排会话。每个项目第一次出现的位置就由它最近修改的会话决定。
  const ordered = [...state.threads];
  // 搜索和恢复能打开列表以外的会话，切走前保留当前行和会话菜单。
  if (state.active?.openedFromHistory && !ordered.some(thread => thread.id === state.active.id)) {
    ordered.push(state.active);
  }
  ordered.sort((a, b) =>
    Number(pins.has(b.id)) - Number(pins.has(a.id)) || modifiedAt(b) - modifiedAt(a) || b.id.localeCompare(a.id));
  if (state.config.team) return teamGroups(ordered, pins);
  for (const thread of ordered) {
    const key = pins.has(thread.id) ? '__pinned__' : sidebarProjectKey(thread);
    if (removedWorkspaces.has(key)) continue;
    const group = groups.get(key) || {key, name: key === '__pinned__' ? '置顶' : thread.sidebarProject?.name, threads: []};
    group.threads.push(thread);
    groups.set(key, group)
  }
  return groups;
}

export function listWorkspaces() {
  // 置顶只影响侧栏顺序。即使一个工作区的会话全部置顶，菜单里也能切回去。
  const groups = threadGroups(new Set());
  const current = currentSidebarProjectKey();
  const workspaces = [];
  // 刚选的目录可能还没有会话。
  const currentCwd = state.active?.cwd || state.workspaceContext?.cwd;
  if (current !== '__tasks__' && !removedWorkspaces.has(current) && currentCwd) {
    const name = groups.get(current)?.name || state.active?.sidebarProject?.name || sidebarProjectName(current);
    workspaces.push({name, cwd: currentCwd, current: true});
  }
  for (const group of groups.values()) {
    if (group.key === '__tasks__' || group.key === current) continue;
    const cwd = workspaceDirectory(group);
    if (cwd) workspaces.push({name: group.name || sidebarProjectName(group.key), cwd});
  }
  return workspaces;
}

function sidebarThreadRow(thread, pinned, kind) {
  const row = document.createElement('div');
  row.className = 'thread-item'+(state.active?.id === thread.id ? ' active' : '');
  if (state.active?.id === thread.id) row.setAttribute('aria-current', 'true');
  row.dataset.id = thread.id;
  if (state.config.team) row.classList.add('team-draggable');
  row.title = [titleOf(thread), shortPath(thread.cwd)].filter(Boolean).join(' — ');
  row.setAttribute('role', 'button');
  row.tabIndex = 0;
  const meta = document.createElement('span');
  meta.className = 'thread-meta';
  const time = document.createElement('time');
  time.textContent = formatAge(modifiedAt(thread));
  meta.append(time);
  const options = sessionOptionsButton(thread);
  const status = document.createElement('span');
  status.className = 'thread-status';
  status.setAttribute('aria-hidden', 'true');
  row.append(status, threadLabel(thread, pinned), meta, options);
  showActivity(row, status, kind);
  const open = () => openThread(thread.id, null, {sidebarRow: row});
  row.onclick = event => {
    if (event.target.closest('.session-options')) return;
    open()
  };
  row.onkeydown = event => {
    if (event.target.closest('.session-options')) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open()
    }
  };
  return row;
}

function fillGroupRows(group, compact, {heading, threadsNode, activity}) {
  const row = thread => sidebarThreadRow(thread, group.key === '__pinned__', activity.get(thread.id) || '');
  for (const thread of compact.rows) threadsNode.append(row(thread));
  const resize = () => threadsNode.style.setProperty('--sidebar-thread-count', String(threadsNode.childElementCount));
  if (!compact.canExpand) return resize();

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'sidebar-row sidebar-threads-toggle';
  threadsNode.append(toggle);
  // 保留最近几条、按钮焦点和其它分组的节点。只增删这组的较早会话。
  function showOlder(showAll) {
    if (showAll) {
      const older = document.createDocumentFragment();
      for (let i = compact.rows.length; i < group.threads.length; i++) older.append(row(group.threads[i]));
      toggle.before(older);
    } else {
      while (threadsNode.childElementCount > compact.rows.length + 1) toggle.previousElementSibling.remove();
    }
    toggle.setAttribute('aria-expanded', String(showAll));
    const label = showAll ? '收起' : `展开全部 ${group.threads.length} 条`;
    toggle.setAttribute('aria-label', label + ' · ' + heading.title);
    toggle.innerHTML = uiIcon('chevronDown') + label;
    resize();
  }
  toggle.onclick = () => {
    const next = !fullThreadLists.has(group.key);
    if (next) fullThreadLists.add(group.key);
    else fullThreadLists.delete(group.key);
    showOlder(next);
  };
  showOlder(fullThreadLists.has(group.key));
}

function renderThreads() {
  syncGroupControl();
  renderQueue();
  const list = $('#threadList');
  // 拖动中的标题不能被后台刷新替换，松手或取消时再按最新数据绘制。
  if (list.dataset.teamDrag) {
    list.dataset.teamDrag = 'refresh';
    return;
  }
  const groups = threadGroups(new Set(state.library.pins));
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const rowId = focused?.closest('.thread-item')?.dataset.id, wasOptions = focused?.classList.contains('session-options');
  const groupKey = focused?.closest('.sidebar-project-group')?.dataset.project;
  const workspaceAction = focused?.dataset.workspaceAction;
  const sections = document.createDocumentFragment();
  const currentKey = currentSidebarProjectKey();
  const waiting = waitingByThread();
  sidebarGroupByThread.clear();
  for (const group of groups.values()) {
    const compact = sidebarThreadView(group);
    const {folder} = compact;
    if (group.key === currentKey || group.threads.some(thread => thread.id === state.active?.id)) {
      expandedByDefault.add(group.key);
    }
    const expanded = sidebarProjectExpansion[group.key] ?? (state.config.team || folder || expandedByDefault.has(group.key));
    const section = document.createElement('section');
    section.className = 'sidebar-project-group';
    section.dataset.project = group.key;
    if (state.config.team && group.id !== undefined) section.dataset.folder = group.id;
    const header = document.createElement('div');
    header.className = 'sidebar-project-header';
    const heading = document.createElement('button');
    heading.type = 'button';
    heading.className = 'sidebar-project-row';
    heading.title = group.name || (group.key === '__tasks__' ? '任务' : shortPath(group.key));
    const icon = document.createElement('span');
    icon.className = 'icon-slot';
    const label = document.createElement('span');
    label.textContent = group.name || sidebarProjectName(group.key);
    heading.append(icon, label);
    if (state.config.team && group.id) {
      if (group.canReorder) heading.classList.add('team-draggable');
      if (group.isDefault) {
        heading.title += ' · 本机默认';
        heading.insertAdjacentHTML('beforeend', uiIcon('star', 'group-star'));
      }
    }
    header.append(heading);
    if (folder) header.append(...workspaceActions(group, heading.title));
    const threads = document.createElement('div');
    threads.className = 'sidebar-project-threads';
    // 折叠组先保留标题和状态，第一次展开时再创建会话行。
    const view = {heading, threadsNode:threads, activity:new Map()};
    for (const thread of group.threads) {
      sidebarGroupByThread.set(thread.id, view);
      const kind = activityKind(thread.id, thread.status, waiting);
      if (kind) view.activity.set(thread.id, kind);
    }
    function setExpanded(open) {
      heading.setAttribute('aria-expanded', String(open));
      icon.innerHTML = iconSvg(folder ? (open ? 'folderOpen' : 'folderClosed')
        : group.key === '__pinned__' ? 'pin' : 'messageSquare');
      if (open && !threads.childElementCount) fillGroupRows(group, compact, view);
      syncGroupActivity(view);
      threads.inert = !open;
      threads.classList.toggle('expanded', open);
    }
    setExpanded(expanded);
    heading.onclick = () => {
      const next = heading.getAttribute('aria-expanded') !== 'true';
      sidebarProjectExpansion[group.key] = next;
      saveSidebarProjectExpansion();
      setExpanded(next);
    };
    section.append(header, threads);
    sections.append(section)
  }
  list.replaceChildren(sections);
  if (!list.children.length) {
    const message = removedWorkspaces.size ? '打开“选择项目文件夹”可恢复已移除的分组' : '暂无对话';
    list.innerHTML = `<div class="list-state">${message}</div>`;
  }
  // List refresh and the navigation paint replace rows. Keep keyboard focus on its logical target.
  const groupTarget = workspaceAction ? `[data-workspace-action="${CSS.escape(workspaceAction)}"]` :
    focused?.classList.contains('sidebar-threads-toggle') ? '.sidebar-project-threads > .sidebar-threads-toggle' : '.sidebar-project-row';
  const restore = rowId ? list.querySelector(`.thread-item[data-id="${CSS.escape(rowId)}"]${wasOptions ? ' .session-options' : ''}`) :
  groupKey ? list.querySelector(`[data-project="${CSS.escape(groupKey)}"] ${groupTarget}`) : null;
  restore?.focus({preventScroll: true});
}

function renderHeader() {
  const t = state.active;
  if (!t) return;
  renderThreadTitle();
  setWorkspace(t.projectless ? null : t.cwd || state.config.home, {remember: !t.projectless});
  refreshComposerPlaceholder();
}

function showEmpty() {
  const root = $('#conversation');
  if (root.querySelector('[data-notice=pending]') && root.getAttribute('aria-busy') === 'true') return;
  const project = state.projectless ? null : (state.workspaceContext?.project || $('#projectName').textContent?.trim());
  root.innerHTML = `<div class="empty-state" id="emptyState">${brandMark('empty-brand-mark')}<h1>${project ? `我能为 ${escapeHtml(project)} 做些什么？`: '我能帮你做些什么？'}</h1></div>`
}

export {
  archiveThread,
  deleteThread,
  rememberedThreadId,
  addStartedThread,
  clearConversationRuntime,
  currentSidebarProjectKey,
  rememberActiveThread,
  renderHeader,
  renderRemovedWorkspaces,
  renderThreads,
  restoreSelectedWorkspace,
  shortPath,
  showEmpty,
  startNewTask,
  titleOf,
  updateSidebarThreadActivity,
  withSidebarProject
};
