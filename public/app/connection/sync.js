import { renderQueue } from "../composer/queue.js";
import { icon as uiIcon } from "../ui/icons.js";
import { createLatestRequestGate } from "../ui/core.js";
import { rpc } from "./bridge.js";
import { syncAttachmentUploadControls } from "../composer/input.js";
import { scheduleDraftSave } from "../composer/drafts.js";
import { $, hasComposerInput, scrollBottom, state, toast } from "../ui/context.js";
import { finishConversationRead, historyPage, nearConversationBottom, restoreRecentTurns, subscribeToLoadedThread } from "../threads/history.js";
import { updateContextUsage } from "../composer/models.js";
import { currentSidebarProjectKey, renderThreads, renderThreadTitle, restoreSidebarPosition, sidebarProjectKey, threadContentReady, titleOf } from "../threads/list.js";
import { restoreQuestions } from "../messages/questions.js";
import { ensureTurnTimeline, renderTurn } from "../messages/timeline.js";

const ACTIVE_THREAD_SYNC_ACTIVE_MS = 10_000, ACTIVE_THREAD_SYNC_IDLE_MS = 30_000, THREAD_LIST_POLL_MS = 30_000;
const threadListRequests = createLatestRequestGate();
let olderFolderThreads = null;
let activeThreadSyncTimer = null, activeThreadSyncGeneration = 0, activeThreadSyncPromise = null, activeThreadSyncPromiseGeneration = -1, activeThreadSyncSignature = '', threadListTimer = null, threadListInFlight = false;

function threadSummarySignature(threads) {
  return JSON.stringify(threads.map(thread => [thread.id, thread.updatedAt, titleOf(thread), thread.status, thread.cwd, thread.sidebarProject]))
}

// A list page fetched before a rename must not restore the old name.
export function invalidateThreadSummaries() {
  threadListRequests.next();
  olderFolderThreads = null;
}

async function loadThreadSummaries({reuseOlder = false} = {}) {
  const request = threadListRequests.next();
  const order = {sortKey: 'updated_at', sortDirection: 'desc'};
  const result = await rpc('thread/list', {...order, limit: 50});
  if (!threadListRequests.isCurrent(request)) return;
  const listed = result.data || [];
  const listedIds = new Set(listed.map(thread => thread.id));
  // 同一文件夹的会话可能分布在多页。常规刷新时，分页位置没变就复用旧页。
  if (!result.nextCursor) olderFolderThreads = null;
  else if (!reuseOlder || olderFolderThreads?.cursor !== result.nextCursor) {
    if (!state.threads.length) applyThreadSummaries(listed, listedIds);
    const older = [], seen = new Set();
    let cursor = result.nextCursor;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const page = await rpc('thread/list', {...order, cursor, limit: 100});
      if (!threadListRequests.isCurrent(request)) return;
      for (const thread of page.data) {
        if (sidebarProjectKey(thread) !== '__tasks__') older.push(thread);
      }
      cursor = page.nextCursor;
    }
    olderFolderThreads = {cursor: result.nextCursor, threads: older};
  }
  // 置顶会话可能已提前补到首页，翻页时只保留最新的一条。
  for (const thread of olderFolderThreads?.threads || []) {
    if (listedIds.has(thread.id)) continue;
    listedIds.add(thread.id);
    listed.push(thread);
  }
  applyThreadSummaries(listed, listedIds);
  restoreSidebarPosition();
}

function applyThreadSummaries(listed, listedIds) {
  const now = Date.now();
  // 按响应到达时的侧栏合并。服务器首次列出同一 ID 后，直接使用正式记录。
  const pending = state.threads.filter(thread => thread.pendingListUntil && !listedIds.has(thread.id) &&
    (thread.pendingListUntil > now || thread.status?.type === 'active'));
  const threads = [...pending, ...listed];
  const previousKey = currentSidebarProjectKey();
  const nextSignature = threadSummarySignature(threads), changed = nextSignature !== state.threadListSignature;
  state.threadListSignature = nextSignature;
  state.threads = threads;
  const summary = state.active && listed.find(thread => thread.id === state.active.id);
  if (summary) {
    const {turns, status:previousStatus} = state.active;
    state.active = {...state.active, ...summary, sidebarProject: summary.sidebarProject, turns};
    renderThreadTitle();
    if (previousStatus?.type === 'notLoaded') void subscribeToLoadedThread(summary);
    if (summary.status?.type === 'active' && !activeTurnId()) scheduleActiveThreadSync(0);
  }
  if (changed || previousKey !== currentSidebarProjectKey()) renderThreads();
}

function scheduleThreadListRefresh(delay = THREAD_LIST_POLL_MS) {
  clearTimeout(threadListTimer);
  if (!document.hidden && state.connected) threadListTimer = setTimeout(refreshThreadList, delay, {reuseOlder: delay > 0})
}

async function refreshThreadList(options) {
  if (threadListInFlight) {
    scheduleThreadListRefresh(1000);
    return
  }
  threadListInFlight = true;
  try {
    await loadThreadSummaries(options)
  } catch {} finally {
    threadListInFlight = false;
    scheduleThreadListRefresh()
  }
}

function refreshThreadsSoon({historyChanged = false} = {}) {
  if (historyChanged) olderFolderThreads = null;
  scheduleThreadListRefresh(600)
}

function resetActiveThreadSync() {
  finishConversationRead();
  activeThreadSyncGeneration++;
  state.recovering = false;
  clearTimeout(activeThreadSyncTimer);
  activeThreadSyncTimer = null;
  activeThreadSyncSignature = ''
}

export function recoverActiveThread() {
  if (!state.active || document.hidden || !state.connected ||
      $('#conversation').getAttribute('aria-busy') === 'true') return;
  state.recovering = true;
  state.turnRevision++;
  syncComposerSubmitState();
  scheduleActiveThreadSync(0);
}

function scheduleActiveThreadSync(delay = ACTIVE_THREAD_SYNC_IDLE_MS, openingTurn) {
  clearTimeout(activeThreadSyncTimer);
  if (!state.active) return;
  if (!document.hidden && state.connected) activeThreadSyncTimer = setTimeout(syncActiveThread, delay, openingTurn)
}

async function latestThreadTurn(threadId, openingTurn, page) {
  const generation = activeThreadSyncGeneration;
  const current = () => generation === activeThreadSyncGeneration && threadId === state.active?.id;
  try {
    const previousUsage = state.tokenUsage.get(threadId);
    const live = await rpc('host/thread/live', {threadId});
    if (!current()) return null;
    // 打开历史会话时补回用量，保留请求发出后收到的实时更新。
    if (live?.tokenUsage !== undefined && state.tokenUsage.get(threadId) === previousUsage) {
      updateContextUsage(threadId, live.tokenUsage);
    }
    if (live?.active && live.turn) return live.turn;
    // 首次同步刚读到的已完成会话时，只补用量。后续轮询照常检查新回复。
    if (live?.active === false && openingTurn?.status === 'completed' &&
        openingTurn === state.active.turns?.at(-1) && state.active.status?.type !== 'active' && !activeTurnId()) return null;
  } catch {}
  if (!current()) return null;
  if (page) return page.turns.at(-1);
  try {
    const result = await rpc('thread/turns/list', {threadId, limit: 1, sortDirection: 'desc', itemsView: 'full'});
    return result.data?.[0] || null
  } catch {
    if (!current()) return null;
    const result = await rpc('thread/read', {threadId, includeTurns: true});
    return result.thread?.turns?.at(-1) || null
  }
}

function activeTurnId() {
  return $('#sendButton')?.dataset.turnId || ''
}

function syncComposerSubmitState() {
  renderQueue();
  const button = $('#sendButton');
  if (!button) return;
  const mode = activeTurnId() ? (state.config.capabilities.queue && hasComposerInput() ? 'queue' : 'stop') : 'send';
  const label = mode === 'stop' ? '停止' : mode === 'queue' ? '加入队列' : '发送消息';
  button.dataset.submitMode = mode;
  button.classList.toggle('stop', mode === 'stop');
  button.classList.toggle('steer', mode === 'queue');
  button.innerHTML = uiIcon(mode === 'stop' ? 'square' : 'arrowUp');
  button.title = label;
  button.setAttribute('aria-label', label);
  syncAttachmentUploadControls()
}

function syncTurnWorkingIndicator() {
  const root = $('#conversation'), current = root.querySelector('.turn-working');
  const turnId = state.connected ? activeTurnId() : '';
  const previousTurn = current?.closest('[data-turn-id]');
  if (current && previousTurn?.dataset.turnId === turnId) return;
  current?.remove();
  if (previousTurn && !previousTurn.querySelector('.turn-event-stream > *, .turn-final-slot > *')) previousTurn.remove();
  if (!turnId) return;
  const turn = ensureTurnTimeline(turnId, root);
  const indicator = document.createElement('div');
  indicator.className = 'turn-working';
  indicator.setAttribute('role', 'status');
  indicator.innerHTML = '<span class="turn-working-spinner" aria-hidden="true"></span><span>正在处理</span>';
  turn.append(indicator);
}

function setActiveTurnId(turnId = '') {
  const button = $('#sendButton');
  if (!button) return;
  button.dataset.turnId = turnId || '';
  if (turnId && state.active) renderThreadTitle();
  syncComposerSubmitState();
  syncTurnWorkingIndicator()
}

function syncTurnRuntime(turn) {
  restoreQuestions(turn);
  const active = turn?.status === 'inProgress';
  if (active) setActiveTurnId(turn.id); else if (activeTurnId() === turn?.id) setActiveTurnId('')
}

function syncTurnSnapshot(turn, threadId = state.active?.id) {
  if (!turn || !threadId || threadId !== state.active?.id) return false;
  const root = $('#conversation'), nearBottom = nearConversationBottom(root), turns = state.active.turns || [], index = turns.at(-1)?.id === turn.id ? turns.length-1 : turns.findIndex(existing => existing.id === turn.id);
  const previousTurn = index < 0 ? turns.at(-1) : turns[index - 1];
  if (index < 0) turns.push(turn); else turns[index] = turn;
  state.active.turns = turns;
  if (turns.length === 1) renderThreadTitle();
  root.querySelectorAll('.conversation-loading').forEach(node => node.remove());
  renderTurn(turn, root, null, previousTurn);
  syncTurnRuntime(turn);
  if (nearBottom) {
    state.readingHistory = false;
    scrollBottom()
  }
  return true
}

function syncActiveThread(openingTurn) {
  if (activeThreadSyncPromise) {
    if (activeThreadSyncPromiseGeneration === activeThreadSyncGeneration) return activeThreadSyncPromise;
    const generation = activeThreadSyncGeneration;
    return activeThreadSyncPromise.then(() => {
      if (generation === activeThreadSyncGeneration) return syncActiveThread(openingTurn);
    });
  }
  activeThreadSyncPromiseGeneration = activeThreadSyncGeneration;
  activeThreadSyncPromise = runActiveThreadSync(openingTurn).finally(() => {
    activeThreadSyncPromise = null
  });
  return activeThreadSyncPromise
}

async function runActiveThreadSync(openingTurn) {
  if (!state.active || !state.connected) {
    scheduleActiveThreadSync();
    return
  }
  const generation = activeThreadSyncGeneration, threadId = state.active.id;
  const {turnRevision, recovering} = state;
  const current = () => generation === activeThreadSyncGeneration && threadId === state.active?.id && state.connected;
  let nextDelay = ACTIVE_THREAD_SYNC_IDLE_MS;
  try {
    let page;
    if (recovering) {
      try {
        page = await historyPage(threadId);
      } catch (error) {
        if (!current() || error.name === 'AbortError' || error instanceof TypeError) return;
        // 与打开历史时使用相同的兼容路径，兼顾不支持分页的 CLI。
        const {thread} = await rpc('thread/read', {threadId, includeTurns:true});
        page = {turns:thread.turns || []};
      }
    }
    if (!current() || turnRevision !== state.turnRevision) return;
    const turn = await latestThreadTurn(threadId, openingTurn, page);
    if (!current() || turnRevision !== state.turnRevision) return;
    if (page) {
      // 活跃的 CLI 可能已经写入新一轮，本地实时快照比历史页更新。
      if (turn?.status === 'inProgress') {
        if (page.turns.at(-1)?.id === turn.id) page.turns.pop();
        page.turns.push(turn);
      }
      restoreRecentTurns(page);
      state.recovering = false;
      syncComposerSubmitState();
    }
    if (turn) {
      const signature = JSON.stringify(turn);
      nextDelay = turn.status === 'inProgress' ? ACTIVE_THREAD_SYNC_ACTIVE_MS : ACTIVE_THREAD_SYNC_IDLE_MS;
      if (!page && signature !== activeThreadSyncSignature) syncTurnSnapshot(turn, threadId);
      activeThreadSyncSignature = signature;
      if (turn.status === 'completed') threadContentReady();
    }
  } catch {
    if (recovering && current() && turnRevision === state.turnRevision) {
      nextDelay = 5000;
      toast('暂时无法同步会话，正在重试。草稿已保留。');
    }
  } finally {
    if (current()) scheduleActiveThreadSync(turnRevision !== state.turnRevision ? 0 : nextDelay);
  }
}

function resizePrompt() {
  scheduleDraftSave();
  const e = $('#prompt');
  e.style.height = 'auto';
  e.style.height = Math.min(190, e.scrollHeight)+'px';
  syncComposerSubmitState()
}

function scrollOpenedThreadToBottom() {
  const root = $('#conversation'), generation = activeThreadSyncGeneration, apply = () => {
    if (generation === activeThreadSyncGeneration) root.scrollTop = root.scrollHeight
  };
  requestAnimationFrame(() => {
    apply();
    requestAnimationFrame(apply)
  })
}

export {
  resizePrompt,
  scrollOpenedThreadToBottom,
  activeThreadSyncGeneration,
  activeThreadSyncTimer,
  activeTurnId,
  loadThreadSummaries,
  refreshThreadList,
  refreshThreadsSoon,
  resetActiveThreadSync,
  scheduleActiveThreadSync,
  scheduleThreadListRefresh,
  setActiveTurnId,
  syncActiveThread,
  syncComposerSubmitState,
  syncTurnRuntime,
  syncTurnSnapshot,
  syncTurnWorkingIndicator,
  threadListTimer
};
