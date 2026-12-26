import { config } from './access.js';
import { $, state } from '../ui/context.js';
import { icon as uiIcon } from '../ui/icons.js';

// The feed survives switching the foreground conversation. It contains no
// message bodies, approval arguments, model choices or drafts.
const snapshots = new Map(), reads = new Map(), retrying = new Set();
let online = navigator.onLine, visit;

function entrance(id) {
  if (config.activityFeed && !config.team) return config.entrances.find(entry => entry.id === id);
}

// A notification may finish loading after an Agent switch. Always read the
// source Agent explicitly, without ever resuming its native session.
export async function activityThread(agentId, threadId) {
  if (!entrance(agentId) || !threadId) return null;
  if (config.agent.id === agentId) {
    const cached = state.active?.id === threadId ? state.active : state.threads.find(t => t.id === threadId);
    if (cached?.isMainThread && cached.name && cached.cwd) return cached;
  }
  const key = JSON.stringify([agentId, threadId]);
  if (!reads.has(key)) {
    const request = fetch('/api/rpc?agent=' + encodeURIComponent(agentId), {
      method:'POST', headers:{'Content-Type':'application/json'}, signal:AbortSignal.timeout(8000),
      body:JSON.stringify({id:1, method:'thread/read', params:{threadId, includeTurns:false}})
    }).then(response => response.json()).then(({result}) => {
      const thread = result?.thread;
      if (thread?.id !== threadId || !thread.isMainThread) return null;
      const {id, name, cwd, sidebarProject, projectless} = thread;
      return {id, name, cwd, sidebarProject, projectless, isMainThread:true};
    }).catch(() => null).finally(() => reads.delete(key));
    reads.set(key, request);
  }
  return reads.get(key);
}

export function updateAgentActivity(message) {
  if (!entrance(message.agent)) return false;
  snapshots.set(message.agent, message);
  refreshAgentActivity();
  return true;
}

export function setActivityOnline(value) {
  online = value;
  refreshAgentActivity();
}

function describe(entry) {
  const data = snapshots.get(entry.id);
  const {status, running = [], waiting = [], queued = 0} = data || {};
  const rows = new Map();
  for (const row of running) rows.set(row.threadId, '工作中');
  for (const row of waiting) rows.set(row.threadId, row.kind === 'waitingOnApproval' ? '待审批' : '待回答');
  const busy = [...rows.values()].filter(value => value === '工作中').length;
  const count = rows.size + queued;
  const labels = [];
  let kind = 'idle', priority = 0;
  if (!online || status === 'disconnected') {
    kind = 'offline';
    priority = 3;
    labels.push(online ? '已断开' : '网络已断开');
  } else if (status !== 'connected') {
    kind = 'connecting';
    labels.push('连接中');
  } else if (waiting.length) {
    kind = 'waiting';
    priority = 4;
    labels.push(waiting.length > 1 ? waiting.length + ' 项待处理' : rows.get(waiting[0].threadId));
  } else if (count) {
    kind = 'running';
    priority = 2;
  } else labels.push('空闲');
  if (kind === 'running' || kind === 'waiting') {
    if (busy) labels.push(busy === 1 ? '工作中' : busy + ' 项工作中');
    if (queued) labels.push(queued + ' 条排队');
  }
  return {entry, kind, labels, priority, count, rows, data};
}

export function refreshAgentActivity() {
  const button = $('#agentPicker');
  if (config.team) {
    // 团队入口只显示授权名单，不订阅或推断其他 Agent 的任务状态。
    const panel = $('#agentActivityPanel');
    button.disabled = config.entrances.length < 2;
    button.setAttribute('aria-label', config.agent.name + (button.disabled ? '' : '，切换 Agent'));
    if (panel.open) {
      if (button.disabled) panel.close();
      else renderList(config.entrances.map(entry => ({entry})));
    }
    return;
  }
  if (button.disabled) return;
  const agents = config.entrances.map(describe);
  const background = online ? agents.filter(a => a.entry.id !== config.agent.id && a.priority) : [];
  const top = background.sort((a,b) => b.priority - a.priority)[0];
  const label = top ? top.entry.name + ' ' + top.labels[0] : '';
  const count = background.reduce((n, a) => n + a.count, 0);
  button.dataset.state = top?.kind || 'idle';
  button.title = agents.map(a => a.entry.name + ' · ' + a.labels.join(' · ')).join('\n');
  button.setAttribute('aria-label', config.agent.name + '，切换 Agent 和查看状态，' + button.title.replaceAll('\n', '，'));
  $('#agentActivityLabel').textContent = label;
  $('#agentActivityCount').hidden = !top;
  $('#agentActivityCount').textContent = top?.kind === 'offline' ? '!' : String(count);
  if ($('#agentActivityPanel').open) renderList(agents);
}

async function retry(id) {
  if (retrying.has(id) || !entrance(id)) return;
  retrying.add(id);
  refreshAgentActivity();
  try {
    const response = await fetch('/api/reconnect?agent=' + encodeURIComponent(id), {
      method:'POST', headers:{'Content-Type':'application/json'}, body:'{}', signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error();
  } catch {
    $('#agentActivityError').textContent = '连接失败，请稍后重试。';
  } finally {
    retrying.delete(id);
    refreshAgentActivity();
  }
}

function renderList(agents) {
  const list = $('#agentActivityList');
  const focused = document.activeElement?.dataset.activityKey;
  list.replaceChildren();
  for (const {entry, kind, labels, rows, data} of agents) {
    const group = document.createElement('section');
    group.dataset.agent = entry.id;
    if (kind) group.dataset.state = kind;
    const bar = document.createElement('div');
    bar.className = 'agent-summary';
    group.append(bar);
    const link = (threadId = '') => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.activityKey = entry.id + '/' + threadId;
      button.onclick = () => {
        $('#agentActivityPanel').close();
        if (threadId || entry.id !== config.agent.id) visit(entry.id, threadId);
      };
      return button;
    };
    const agent = link();
    agent.innerHTML = config.team ? '<strong></strong>' : '<span class="agent-light"></span><strong></strong><small></small>';
    agent.querySelector('strong').textContent = entry.name;
    if (labels) agent.querySelector('small').textContent = labels.join(' · ');
    if (entry.id === config.agent.id) {
      agent.setAttribute('aria-current', 'true');
      agent.querySelector('strong').insertAdjacentHTML('afterend', uiIcon('check'));
    }
    bar.append(agent);
    if (config.team) {
      list.append(group);
      continue;
    }
    if (kind === 'offline' && online) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'retry-agent';
      button.dataset.activityKey = 'retry/' + entry.id;
      button.textContent = '重连';
      button.setAttribute('aria-label', '重新连接 ' + entry.name);
      button.disabled = retrying.has(entry.id);
      button.onclick = () => retry(entry.id);
      bar.append(button);
    }
    if (kind !== 'offline' && kind !== 'connecting') {
      // Keep the last finished task reachable even after the banner fades.
      const last = data.recent?.at(-1);
      if (last && !rows.has(last.threadId) && Date.now() - last.at < 300000) {
        rows.set(last.threadId, last.status === 'failed' ? '任务失败' : '刚刚完成');
      }
      for (const [id, label] of rows) {
        const button = link(id);
        button.className = 'agent-job';
        button.innerHTML = '<span></span><small></small>' + uiIcon('chevronRight');
        const title = button.querySelector('span');
        title.textContent = '查看对话';
        button.querySelector('small').textContent = label;
        group.append(button);
        activityThread(entry.id, id).then(thread => {
          if (!button.isConnected) return;
          if (!thread) return;
          title.textContent = thread.name || thread.sidebarProject?.name || thread.cwd?.split('/').at(-1) || '新对话';
          button.title = title.textContent;
        });
      }
    }
    list.append(group);
  }
  if (focused) [...list.querySelectorAll('button')].find(button => button.dataset.activityKey === focused)?.focus({preventScroll:true});
}

export function initAgentActivity(onVisit) {
  if (!config.team && (!config.activityFeed || config.entrances.length < 2)) return;
  visit = onVisit;
  const button = $('#agentPicker'), panel = $('#agentActivityPanel');
  if (config.team) {
    $('#agentActivityTitle').textContent = '切换 Agent';
    panel.querySelector('[data-dismiss]').setAttribute('aria-label', '关闭 Agent 列表');
  }
  button.disabled = config.entrances.length < 2;
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-controls', panel.id);
  button.setAttribute('aria-expanded', 'false');
  button.onclick = () => {
    $('#agentActivityError').textContent = '';
    panel.showModal();
    button.setAttribute('aria-expanded', 'true');
    refreshAgentActivity();
  };
  panel.onclick = event => {
    if (event.target !== panel) return;
    const {top, bottom, left, right} = panel.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) panel.close();
  };
  panel.onclose = () => {
    button.setAttribute('aria-expanded', 'false');
    $('#agentActivityList').replaceChildren();
  };
}
