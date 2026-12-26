import { features } from "../connection/features.js";
import { agentStorage } from "../connection/access.js";
import { icon as uiIcon } from "../ui/icons.js";
import { activityGroupSummary, summarizeActivity } from "./surfaces.js";
import { renderAssistantMarkdown, renderItemImages } from "./rendering.js";
import { revealScene } from "../ui/motion.js";
import { escapeHtml, icons, state } from "../ui/context.js";
import { shortPath } from "../threads/list.js";
import { ensureTurnTimeline, imageCwd, syncWorkedForDivider, upsertItem } from "./timeline.js";

function expansionKey(node) {
  const group = node.hasAttribute('data-agent-activity-group');
  const id = group ? node.dataset.activityGroupAnchor : node.dataset.itemId;
  const thread = state.active?.id, turn = node.closest('[data-turn-id]')?.dataset.turnId;
  return thread && turn && id ? ['easy-baton-activity-' + (group ? 'group' : 'item'), thread, turn, id].join(':') : null;
}

function savedExpansion(node) {
  const key = expansionKey(node), saved = key && agentStorage.getItem(key);
  return saved === 'open' ? true : saved === 'closed' ? false : null;
}

function saveExpansion(node, open) {
  const key = expansionKey(node);
  if (key) agentStorage.setItem(key, open ? 'open' : 'closed');
}

function setActivityGroupOpen(activity, open, persist = false) {
  const button = activity.querySelector('.activity-summary'), items = activity.querySelector('.activity-items');
  button.classList.toggle('open', open);
  items.classList.toggle('open', open);
  if (persist && open) revealScene(items);
  if (persist && !activity.classList.contains('single')) saveExpansion(activity, open);
}

function createActivityGroup(stream, itemId, standalone = false) {
  const activity = document.createElement('div');
  activity.className = 'activity-group active';
  activity.dataset.agentActivityGroup = '';
  activity.dataset.activityGroupAnchor = String(itemId || 'activity');
  if (standalone) activity.dataset.standalone = 'true';
  activity.innerHTML = `<button class="activity-summary open"><span class="activity-summary-icon" aria-hidden="true"></span><span class="activity-summary-copy loading-shimmer">正在处理</span>${icons.chevron}</button><div class="activity-items open"></div>`;
  activity.querySelector('.activity-summary').onclick = () => setActivityGroupOpen(activity, !activity.querySelector('.activity-summary').classList.contains('open'), true);
  stream.append(activity);
  return activity;
}

const rows = new WeakMap();

export function activityRow(turnId, id) {
  const row = rows.get(state.activityItems.get(turnId)?.get(String(id)));
  return row && state.turns.get(turnId)?.contains(row) ? row : null;
}

function ensureActivity(turnId, root, itemId, standalone = false) {
  const turn = ensureTurnTimeline(turnId, root), stream = turn.querySelector('.turn-event-stream');
  const existing = itemId && activityRow(turnId, itemId)?.closest('[data-agent-activity-group]');
  if (existing) return existing;
  let activity = standalone ? null : state.activities.get(turnId);
  if (!activity?.isConnected || activity.parentElement !== stream || stream.lastElementChild !== activity || activity.dataset.standalone === 'true') {
    activity = createActivityGroup(stream, itemId, standalone);
    state.activities.set(turnId, activity)
  }
  return activity
}

function joinActivityText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter(part => typeof part === 'string').join('\n');
  return''
}

function activityOutput(item) {
  if (item.type === 'reasoning') return joinActivityText(item.summary).trim() || joinActivityText(item.content).trim();
  const output = item.aggregatedOutput ?? item.output?.aggregatedOutput ?? item.output;
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) return output.join('\n');
  return joinActivityText(item.content) || (item.result ? JSON.stringify(item.result, null, 2) : '')
}

function commandFooter(item, data) {
  if (data.active) return{label: '', icon: ''};
  if (item.status === 'declined') return {label:'已拒绝，未执行', icon:''};
  if (item.executionStatus === 'interrupted' || item.status === 'interrupted' || item.status === 'cancelled') return{label: '已停止', icon: ''};
  const exitCode = item.exitCode ?? item.output?.exitCode;
  if (data.tone === 'error') return{label: exitCode == null ? '失败' : `退出码 ${exitCode}`, icon: ''};
  return{label: '成功', icon: icons.check}
}

function renderCommandShell(out, item, data) {
  if (out.dataset.outputKind !== 'command') {
    out.dataset.outputKind = 'command';
    out.className = 'activity-output command-shell-wrap';
    out.innerHTML = '<div class="command-shell"><div class="command-shell-body"><div class="command-shell-command"><span aria-hidden="true">$</span><code></code></div><div class="command-shell-output"><pre></pre></div></div><div class="command-shell-footer"></div></div>'
  }
  const output = activityOutput(item), pre = out.querySelector('.command-shell-output pre'), footer = commandFooter(item, data);
  out.querySelector('.command-shell-command code').textContent = data.detail;
  pre.textContent = output || (data.active ? '' : '无输出');
  pre.classList.toggle('empty', !output);
  out.querySelector('.command-shell-footer').innerHTML = `${footer.icon}<span>${footer.label}</span>`
}

function isExplorationActivity(item, data = summarizeActivity(item)) {
  return item.type === 'commandExecution' && ['read', 'search', 'list'].includes(data.category)
}

function renderActivityOutput(out, item, data) {
  if (item.type === 'imageView') {
    out.dataset.outputKind = 'image';
    out.className = 'activity-output activity-image-output';
    out.innerHTML = renderItemImages(item, {cwd: imageCwd(item), className: 'activity-image-grid'}) || '<div class="message-image-unavailable">图片不可用</div>';
    return
  }
  if (item.type === 'commandExecution' && data.category === 'command') {
    renderCommandShell(out, item, data);
    return
  }
  if (item.type === 'fileChange') {
    features.review?.renderFileChangeOutput(out, item, data, activityOutput(item));
    return
  }
  if (item.type === 'reasoning') {
    const text = activityOutput(item);
    out.dataset.outputKind = 'reasoning';
    out.className = 'activity-output reasoning-output message-text';
    out.innerHTML = text ? renderAssistantMarkdown(text, {cwd: imageCwd(item)}) : '';
    return
  }
  out.dataset.outputKind = 'plain';
  out.className = 'activity-output';
  out.textContent = isExplorationActivity(item, data) ? '' : activityOutput(item) || ''
}

function setActivityExpanded(row, expanded, persist = false) {
  row.classList.toggle('expanded', expanded);
  row.setAttribute('aria-expanded', String(expanded));
  if (persist && expanded) revealScene(row.nextElementSibling);
  if (persist) saveExpansion(row, expanded);
}

function activityIconName(item, data = summarizeActivity(item)) {
  if (item.type === 'reasoning') return null;
  if (data.tone === 'error') return'triangleAlert';
  if (item.type === 'fileChange') return'fileDiff';
  if (data.category === 'image') return'image';
  if (data.category === 'read') return'file';
  if (data.category === 'search' || item.type === 'webSearch') return'search';
  if (data.category === 'list') return'list';
  if (data.category === 'command') return'terminal';
  return'wrench'
}

function activityItemId(item) {
  return String(item.id || item.callId || item.requestId || `${item.type}-${Date.now()}`)
}

function commandRowSummary(item, data, expanded) {
  if (data.active) return data.label;
  if (item.status === 'declined') return expanded ? '已拒绝命令' : '已拒绝，未执行 ' + data.detail;
  const interrupted = item.executionStatus === 'interrupted' || item.status === 'interrupted' || item.status === 'cancelled', command = data.detail;
  if (expanded || !command) return interrupted ? '已停止命令' : '已运行命令';
  return `${interrupted ? '已停止' : '已运行'} ${command}`
}

function updateCommandRowSummary(row, item, data, expanded = row.classList.contains('expanded')) {
  const summary = row.querySelector('.activity-name');
  if (summary) summary.textContent = commandRowSummary(item, data, expanded)
}

function updateActivitySummary(activity) {
  const turnId = activity.closest('[data-turn-id]')?.dataset.turnId;
  const summary = activity.querySelector('.activity-summary-copy');
  if (!turnId || !summary) return;
  const all = state.activityItems.get(turnId);
  const items = Array.from(activity.querySelectorAll('.activity-item'), row => all?.get(row.dataset.itemId)).filter(Boolean);
  const {item, active, label} = activityGroupSummary(items);
  const holder = activity.querySelector('.activity-summary-icon'), icon = item && activityIconName(item);
  if (holder) {
    holder.hidden = !icon;
    holder.innerHTML = icon ? uiIcon(icon) : '';
  }
  activity.classList.toggle('single', items.length === 1);
  activity.classList.toggle('active', active);
  summary.classList.toggle('loading-shimmer', active);
  summary.textContent = label;
  setActivityGroupOpen(activity, items.length === 1 || (savedExpansion(activity) ?? active));
  syncWorkedForDivider(turnId);
}

function addActivity(item, activity, id = activityItemId(item)) {
  const data = summarizeActivity(item), turnId = activity.closest('[data-turn-id]').dataset.turnId;
  const items = state.activityItems.get(turnId) || new Map(), box = activity.querySelector('.activity-items');
  let row = activityRow(turnId, id);
  items.set(id, item);
  state.activityItems.set(turnId, items);
  if (!row) {
    row = document.createElement('div');
    row.className = 'activity-item entering';
    row.dataset.itemId = id;
    box.append(row);
    const out = document.createElement('div');
    out.className = 'activity-output';
    box.append(out)
  }
  rows.set(item, row);
  const imageView = item.type === 'imageView', reasoning = item.type === 'reasoning', command = item.type === 'commandExecution' && data.category === 'command', fileChange = item.type === 'fileChange', wasActive = row.dataset.activityWasActive === 'true', savedExpanded = savedExpansion(row), existingExpanded = row.dataset.expansionInitialized ? row.classList.contains('expanded') : imageView, expanded = reasoning ? (data.active ? true : wasActive ? false : (savedExpanded ?? existingExpanded)) : (savedExpanded ?? existingExpanded);
  row.dataset.expansionInitialized = 'true';
  row.dataset.activityWasActive = String(data.active);
  row.className = `activity-item ${command ? 'command-activity ' : ''}${reasoning ? 'reasoning-activity ' : ''}${imageView ? 'image-activity ' : ''}${fileChange ? 'file-change-activity ' : ''}${data.active ? 'active' : 'settled'} ${data.tone}`;
  if (command) {
    row.innerHTML = `<span class="activity-command-icon">${icons.terminal}</span><div class="activity-copy"><div class="activity-name ${data.active ? 'loading-shimmer' : ''}">${escapeHtml(commandRowSummary(item, data, expanded))}</div></div><span class="activity-command-chevron">${icons.chevron}</span>`
  } else if (reasoning) {
    row.innerHTML = `<div class="activity-copy"><div class="activity-name ${data.active ? 'loading-shimmer' : ''}">${escapeHtml(data.label)}</div></div><span class="activity-reasoning-chevron">${icons.chevron}</span>`
  } else {
    const detail = shortPath(data.detail || '');
    row.innerHTML = `<span class="activity-motion" aria-hidden="true">${uiIcon(activityIconName(item, data))}</span><div class="activity-copy"><div class="activity-name ${data.active ? 'loading-shimmer' : ''}"><span class="activity-label">${escapeHtml(data.label)}</span>${detail ? ` <span class="activity-detail">${escapeHtml(detail)}</span>`: ''}</div></div><span class="activity-result">${fileChange ? icons.chevron : ''}</span>`
  }
  const reasoningOutput = reasoning && !!activityOutput(item), expandable = imageView || command || fileChange || (reasoning && !data.active && reasoningOutput) || (!reasoning && !isExplorationActivity(item, data) && !!activityOutput(item));
  if (reasoning && data.active && reasoningOutput) {
    row.removeAttribute('role');
    row.removeAttribute('aria-expanded');
    row.tabIndex = -1;
    row.classList.add('expanded')
  } else if (expandable) {
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    setActivityExpanded(row, expanded)
  } else {
    row.removeAttribute('role');
    row.removeAttribute('aria-expanded');
    row.tabIndex = -1;
    row.classList.remove('expanded')
  }
  // 实时命令需要接收后续输出。已结束的命令和文件差异等展开后再排版。
  let rendered = false;
  const showOutput = () => {
    if (rendered) return;
    renderActivityOutput(row.nextElementSibling, item, data);
    rendered = true;
  };
  if (data.active || row.classList.contains('expanded')) showOutput();
  row.onclick = expandable ? () => {
    const next = !row.classList.contains('expanded');
    if (next) showOutput();
    setActivityExpanded(row, next, true);
    if (command) updateCommandRowSummary(row, item, data, next)
  } : null;
  row.onkeydown = expandable ? event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      row.click()
    }
  } : null;
  return row
}

function applyTerminalInteraction(p) {
  const itemId = String(p.itemId), current = state.activityItems.get(p.turnId)?.get(itemId);
  if (current?.type !== 'commandExecution') return;
  let buffer = current.terminalInputBuffer || '', commands = [];
  for (const char of String(p.stdin || '')) {
    if (char === '\r' || char === '\n') {
      const command = buffer.trim();
      if (command) commands.push(command);
      buffer = '';
      continue
    }
    if (char === '\u0003') {
      buffer = '';
      continue
    }
    if (char === '\b' || char === '\u007f') {
      buffer = buffer.slice(0, -1);
      continue
    }
    buffer += char
  }
  const actions = [...(current.commandActions || []), ...commands.map(command => ({type: 'unknown', command}))];
  upsertItem({...current, status: 'inProgress', terminalInputBuffer: buffer, commandActions: actions}, p.turnId)
}

export {
  activityItemId,
  activityOutput,
  addActivity,
  applyTerminalInteraction,
  createActivityGroup,
  ensureActivity,
  joinActivityText,
  updateActivitySummary
};
