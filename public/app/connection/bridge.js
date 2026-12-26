import { agentFetch, apiPath, config } from './access.js';
import { renderCliVersion } from './agent.js';
import { updateAgentActivity, setActivityOnline } from './agent-activity.js';
import { receiveActivityNotices } from '../ui/notifications.js';
import { updateTeamWorkspaces } from '../workspace/team-groups.js';
import { captureDraft } from '../composer/drafts.js';
import { discardSentDrafts, renderQueue, syncCompactHint } from "../composer/queue.js";
import { createBridgeError } from "../../shared/bridge-errors.js";
import { filterAppModels } from "../ui/core.js";
import { beginPending, endPending } from "../ui/motion.js";
import { $, state, toast } from "../ui/context.js";
import { onNotification, onServerRequest, resolveServerRequest } from "./events.js";
import { loadPermissionProfiles, receiveThreadModel, renderModels, syncModelLabel } from "../composer/models.js";
import { loadAccount } from "../ui/settings.js";
import {
  loadThreadSummaries,
  recoverActiveThread,
  scheduleThreadListRefresh,
  syncComposerSubmitState,
  syncTurnWorkingIndicator
} from "./sync.js";
import { refreshSidebarActivity, renderThreads, restoreLastThread } from "../threads/list.js";

async function postBridge(path, payload, signal) {
  const origin = config;
  const response = await agentFetch(path, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify(payload),
    cache: 'no-store',
    signal,
  });
  const data = await response.json();
  if (origin !== config) throw new DOMException('已切换 Agent', 'AbortError');
  if (!response.ok || data.type === 'rpc/error') throw createBridgeError(data.error, data.code);
  return data;
}

let retryTimer;

export function disconnect() {
  clearTimeout(retryTimer);
  state.events?.close();
  state.events = null;
  state.connected = false;
  $('#connectionNotice').hidden = true;
  pendingApprovals.clear();
}

function connectionLost() {
  if (!state.events) return;
  setActivityOnline(false);
  state.connected = false;
  const message = navigator.onLine ? '连接中断，正在重连' : '网络已断开，可继续写草稿';
  $('#connectionMessage').textContent = message;
  $('#connectionNotice').hidden = false;
  $('#retryConnection').disabled = false;
  setStatus('error', message);
  syncComposerSubmitState();
  syncTurnWorkingIndicator();
}

function connect() {
  clearTimeout(retryTimer);
  state.events?.close();
  const events = new EventSource(apiPath('/api/events'));
  state.events = events;
  events.onopen = () => {
    if (events !== state.events) return;
    $('#connectionNotice').hidden = true;
    setActivityOnline(true);
  };
  events.onmessage = event => {
    if (events === state.events) handle(JSON.parse(event.data));
  };
  events.onerror = () => {
    if (events !== state.events) return;
    connectionLost();
    // Network errors retry automatically. A rejected HTTP response closes the stream.
    if (events.readyState === EventSource.CLOSED) {
      retryTimer = setTimeout(async () => {
        try {
          const response = await agentFetch('/api/auth/status', {cache:'no-store'});
          const status = await response.json();
          if (events === state.events && !status.authenticated) return location.reload();
        } catch {}
        if (events === state.events) connect();
      }, 2500);
    }
  };
}

// After a sleep or a change of network the old socket can still appear open.
// Re-subscribe to the queues and approvals before allowing another send.
export function reconnect() {
  if (!state.events) return;
  state.connected = false;
  if ($('#connectionNotice').hidden) setStatus('connecting', '正在连接 ' + config.agent.name);
  else {
    $('#connectionMessage').textContent = '正在重新连接…';
    $('#retryConnection').disabled = true;
  }
  syncComposerSubmitState();
  syncTurnWorkingIndicator();
  connect();
}

window.addEventListener('online', reconnect);
window.addEventListener('offline', connectionLost);
$('#retryConnection').onclick = reconnect;

// Let a pending edit finish before switching, especially a queue withdrawal
// whose reply is the only remaining copy of the original draft.
export let pendingEdits = 0;
const edits = new Set(['host/queue', 'host/library', 'host/thread/fork', 'host/thread/navigate', 'thread/archive',
  'thread/unarchive', 'thread/delete', 'thread/name/set', 'account/logout', 'turn/interrupt']);
async function rpc(method, params = {}, signal) {
  const editing = edits.has(method);
  if (editing) pendingEdits++;
  try {
    const reply = await postBridge('/api/rpc', {id: state.rpcId++, method, params}, signal);
    if (reply.type !== 'rpc/result') throw createBridgeError('请求失败');
    return reply.result;
  } finally {
    if (editing) pendingEdits--;
  }
}

async function respondToAgent(requestId, result, error) {
  pendingEdits++;
  try {
    return await postBridge('/api/respond', {requestId, result, error});
  } finally {
    pendingEdits--;
  }
}

const pendingApprovals = new Map();

function reconcileApprovals(requests) {
  const current = new Set(requests.map(req => req.id));
  for (const id of pendingApprovals.keys()) {
    if (!current.has(id)) resolveServerRequest(id);
  }
  for (const req of requests) onServerRequest(req);
}

// 压缩和排队共用状态流，Agent 可单独支持其中一项。
function queueState(row) {
  const {queue, compact} = config.capabilities;
  return {...row, items:queue ? row.items : [], compacting:compact && row.compacting};
}

function handle(message) {
  if (message.type === 'host/activity') {
    if (updateAgentActivity(message)) receiveActivityNotices(message);
    return;
  }
  if (message.type === 'host/workspaces') return updateTeamWorkspaces(message);
  if (message.type === 'host/signedOut') {
    if (config.team) captureDraft();
    disconnect();
    if (config.team && message.redirect) return location.replace('/');
    if (!message.disabled) return location.reload();
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    $('#app').inert = true;
    $('#teamNotice').textContent = '管理员已关闭团队访问。重新开放后请刷新页面。';
    $('#teamNotice').hidden = false;
    return;
  }
  if (message.type === 'host/unreads') {
    state.unread = new Map(message.entries);
    if (state.threads.length) renderThreads();
    return;
  }
  if (message.type === 'host/unread') {
    const {threadId, unreadId} = message;
    if (unreadId) state.unread.set(threadId, unreadId);
    else state.unread.delete(threadId);
    refreshSidebarActivity(threadId);
    return;
  }
  if (message.type === 'host/queues') {
    state.queues = new Map(message.queues.map(queueState).filter(row => row.items.length || row.compacting)
      .map(row => [row.threadId, row]));
    discardSentDrafts();
    renderQueue();
    return;
  }
  if (message.type === 'host/queue') {
    const queue = queueState(message.queue);
    if (queue.items.length || queue.compacting) state.queues.set(queue.threadId, queue);
    else state.queues.delete(queue.threadId);
    discardSentDrafts();
    if (queue.threadId === state.active?.id) renderQueue();
    return;
  }
  if (message.type === 'host/threadModel') return receiveThreadModel(message.threadId, message.preference);
  if (message.type === 'host/library') {
    const {threadModels, ...library} = message;
    state.library = library;
    if (threadModels) {
      state.threadModels = new Map(Object.entries(threadModels));
      if (state.models.length) renderModels();
    }
    renderThreads();
    document.dispatchEvent(new Event('librarychange'));
    return;
  }
  if (message.type === 'bridge/status') {
    renderCliVersion(message);
    if (message.status === 'disconnected') {
      reconcileApprovals([]);
      if (message.error) toast(message.error, 5000);
    }
    if (message.status === 'connected') {
      const shouldLoad = !state.connected;
      state.connected = true;
      setStatus('connected', config.agent.name + ' 已连接');
      if (shouldLoad) {
        syncTurnWorkingIndicator();
        recoverActiveThread();
        loadInitial();
      }
    }
    else {
      state.connected = false;
      setStatus('connecting', message.error || '正在连接 ' + config.agent.name);
      syncTurnWorkingIndicator()
    }
    syncComposerSubmitState();
    return;
  }
  if (message.type === 'bridge/approvals') reconcileApprovals(message.requests);
  if (message.type === 'agent/notification') onNotification(message.payload.method, message.payload.params || {});
  if (message.type === 'agent/request') onServerRequest(message.payload);
}

function setStatus(kind, text) {
  $('#agentPicker').dataset.status = kind;
  if (!config.activityFeed) $('#agentPicker').title = text;
  syncCompactHint();
  const hint = $('#bridgeStatus');
  if (kind === 'connecting') {
    if (hint.getAttribute('aria-busy') !== 'true') beginPending(hint);
  } else endPending(hint);
  hint.textContent = kind === 'connected' ? '' : text || kind;
  $('#statusDot').className = 'status-dot'+(kind === 'connected' ? ' connected' : kind === 'error' ? ' error' : '');
  $('#statusText').textContent = text || kind;
}

async function loadInitial(refreshAccount = false) {
  const origin = config;
  const events = state.events;
  loadAccount(refreshAccount);
  const permissions = loadPermissionProfiles({refresh: true});
  const restore = restoreLastThread();
  const list = $('#threadList'), modelButton = $('#modelButton');
  const finishList = beginPending(list), finishModels = beginPending(modelButton);
  if (!state.models.length) $('#modelLabel').textContent = '正在加载模型…';
  try {
    await Promise.all([
      restore,
      loadThreadSummaries().then(() => {
        if (origin === config) scheduleThreadListRefresh();
      }).catch (error => {
        if (origin !== config || events !== state.events) return;
        const placeholder = list.querySelector('.startup-pending');
        if (placeholder) {
          placeholder.classList.remove('startup-pending');
          placeholder.textContent = '无法加载对话列表'
        }
        throw error;
      }).finally(finishList),
      rpc('model/list', {limit: 200, cwd:config.defaultCwd}).then(result => {
        if (origin !== config || events !== state.events) return;
        state.models = filterAppModels(result.data || []);
        renderModels();
      }).finally(() => {
        finishModels();
        if (origin === config && !state.models.length) syncModelLabel()
      }),
      permissions
    ]);
  } catch (e) {
    if (origin === config && events === state.events) toast(e.message);
  }
}

export { connect, loadInitial, pendingApprovals, respondToAgent, rpc, setStatus };
