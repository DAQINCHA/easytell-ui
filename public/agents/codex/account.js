import { usageSlot } from "../../app/connection/agent.js";
import { agentFetch, apiPath } from "../../app/connection/access.js";
import { createLatestRequestGate } from "../../app/ui/core.js";
import { rpc } from "../../app/connection/bridge.js";
import { $, state, toast } from "../../app/ui/context.js";
import { syncPermissionControl } from "../../app/composer/models.js";
import { loadAccountUsage, visibleUsageDetails } from "../../app/ui/settings.js";

const accountRequestGate = createLatestRequestGate();
const accountUsageRequestGate = createLatestRequestGate();

// 与 Codex 的订阅档位名称一致，按账号返回的套餐标识显示。
const planLabels = new Map([
  ["free", "Free"], ["go", "Go"], ["plus", "Plus"],
  ["prolite", "Pro 100"], ["pro", "Pro 200"], ["promax", "Pro 500"],
  ["team", "Business"], ["self_serve_business_usage_based", "Business"],
  ["self_serve_business_prolite", "Business Premium"],
  ["business", "Enterprise"], ["enterprise", "Enterprise"], ["ent26", "Enterprise"],
  ["edu", "Edu"], ["edu_plus", "Edu Plus"], ["edu_pro", "Edu Pro"],
]);

function accountPlanLabel(planType) {
  const label = planLabels.get(planType?.toLowerCase());
  return label ? `ChatGPT ${label}` : "ChatGPT 账号";
}

export function mount(signal) {
  $('#accountButton').addEventListener('click', () => toggleAccountMenu(), {signal});
  $('#accountLogout').addEventListener('click', logout, {signal});
}

async function logout() {
  const origin = state;
  if ($('#accountLogout').hidden) return;
  if (!confirm('确定退出登录吗？')) return;
  try {
    await rpc('account/logout');
    if (origin !== state) return;
    toggleAccountMenu(false);
    await loadAccount(true)
  } catch (error) {
    if (origin === state) toast(error.message)
  }
}

export function dispose() {
  accountRequestGate.next();
  accountUsageRequestGate.next();
  state.account = null;
  toggleAccountMenu(false);
  $('#accountButton').hidden = true;
  $('#accountLogout').hidden = true;
  $('#accountMenuName').textContent = '';
  $('#accountMenuSubtitle').textContent = '';
  $('#accountButton').title = '账号信息';
  $('#accountMenuAvatar').replaceChildren();
  $('#accountAvatar').replaceChildren();
}

export async function loadAccount(refresh = false) {
  const requestId = accountRequestGate.next();
  accountUsageRequestGate.next();
  const detail = usageSlot(visibleUsageDetails(), 'account');
  if (detail) detail.textContent = '正在读取额度…';
  try {
    const response = await agentFetch(`/api/account${refresh ? '?refresh=1' : ''}`, {cache: 'no-store'}), account = await response.json();
    if (!response.ok) throw new Error(account.error || '无法加载账号');
    if (!accountRequestGate.isCurrent(requestId)) return;
    renderAccount(account);
    loadAccountUsage();
  } catch {
    if (accountRequestGate.isCurrent(requestId)) {
      renderAccount({displayName: null, avatarUrl: null, planType: null, initials: '?'});
      loadAccountUsage();
    }
  }
}

export async function loadUsage(root) {
  const detail = usageSlot(root, 'account');
  const requestId = accountUsageRequestGate.next();
  if (!state.connected) {
    detail.textContent = '等待连接 ' + state.config.agent.name + '…';
    return;
  }
  if (state.account?.type === 'apiKey') {
    detail.textContent = 'API 密钥模式不提供订阅额度';
    return;
  }
  if (!detail.hasChildNodes()) {
    const pending = document.createElement('span');
    pending.className = 'usage-loading';
    pending.textContent = '正在读取额度…';
    detail.append(pending);
  }
  const current = () => root === visibleUsageDetails() && accountUsageRequestGate.isCurrent(requestId);
  try {
    const usage = await rpc('account/rateLimits/read');
    if (current()) renderAccountUsage(usage, detail);
  } catch {
    if (current()) detail.textContent = '暂时无法读取额度，请稍后重试';
  }
}

function renderAccountUsage(usage, detail) {
  const compact = Boolean(detail.closest('#sidebarUsageDetails'));
  const formatTime = date => date.toLocaleString('zh-CN', compact
    ? {month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'} : undefined);
  detail.replaceChildren();
  const limits = usage?.rateLimits;
  const windows = [limits?.primary, limits?.secondary].filter(item => Number.isFinite(item?.usedPercent));
  if (!windows.length) {
    detail.textContent = '暂无可用额度数据';
    return;
  }
  if (usage.recordedAt) {
    const source = document.createElement('small');
    source.textContent = (compact ? '' : state.config.agent.name + ' ') + '最近记录 · ' + formatTime(new Date(usage.recordedAt));
    detail.append(source);
  }
  const percent = new Intl.NumberFormat('zh-CN', {style:'percent', maximumFractionDigits:1});
  for (const [duration, name] of [[300, '5 小时'], [10080, '本周']]) {
    const limit = windows.find(item => item.windowDurationMins === duration);
    if (!limit) continue;
    const remaining = Math.max(0, Math.min(100, 100 - limit.usedPercent));
    const line = document.createElement('div');
    line.className = 'usage-detail';
    const label = document.createElement('strong');
    if (compact) {
      const bar = document.createElement('progress');
      bar.max = 100;
      bar.value = remaining;
      bar.setAttribute('aria-hidden', 'true');
      line.append(name, bar);
    }
    label.textContent = (compact ? '' : name + '剩余 ') + percent.format(remaining / 100);
    line.append(label);
    if (limit.resetsAt) {
      const time = document.createElement('small');
      time.textContent = formatTime(new Date(limit.resetsAt * 1000)) + ' 重置';
      line.append(time);
    }
    detail.append(line);
  }
}

export function renderAccount(account) {
  state.account = account;
  syncPermissionControl();
  const button = $('#accountButton');
  button.hidden = true;
  $('#accountLogout').hidden = true;
  toggleAccountMenu(false);
  if (!state.config.capabilities.account || state.config.team || account?.avatarUrl !== '/api/account/avatar') return;

  // 只在真实头像加载成功后显示入口，失败时不占位。
  const image = new Image();
  image.alt = '';
  image.onload = () => {
    if (account !== state.account) return;
    const displayName = account.remote || account.displayName === 'Profile' ? '' : account.displayName?.trim();
    button.title = displayName || (account.remote ? '管理员' : state.config.agent.name + ' 账号');
    $('#accountMenuName').textContent = button.title;
    $('#accountMenuSubtitle').textContent = accountPlanLabel(account.planType);
    $('#accountMenuAvatar').replaceChildren(image.cloneNode());
    $('#accountAvatar').replaceChildren(image);
    $('#accountLogout').hidden = !!account.remote;
    button.hidden = false;
  };
  image.src = apiPath(account.avatarUrl + '?v=' + Date.now());
}

export function toggleAccountMenu(force) {
  const menu = $('#accountMenu');
  const open = Boolean(state.config.capabilities.account && (force ?? menu.hidden));
  menu.hidden = !open;
  $('#accountButton').setAttribute('aria-expanded', String(open));
}
