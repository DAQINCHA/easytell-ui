import { rpc } from "../../app/connection/bridge.js";
import { $, state } from "../../app/ui/context.js";
import { appendQuotaWindow, quotaTime } from "../../app/ui/quota.js";
import { visibleUsageDetails } from "../../app/ui/settings.js";

let pending, snapshot;

export function dispose() {
  pending = snapshot = null;
}

function groupLabel(name) {
  if (/^gemini models$/i.test(name)) return 'Gemini';
  if (/^claude and gpt models$/i.test(name)) return 'Claude/GPT';
  return name || '模型';
}

function currentGroup(groups) {
  const model = state.models.find(item => item.model === state.selectedModel);
  const family = (model?.displayName || state.selectedModel || '').match(/gemini|claude|gpt/i)?.[0].toLowerCase();
  return (family && groups.find(group => group.name.toLowerCase().includes(family))) || groups[0];
}

function appendGroup(root, group) {
  if (!group.windows.length) root.append('此组未提供额度数据');
  for (const limit of group.windows) {
    appendQuotaWindow(root, limit.period === '5h' ? '5 小时' : '每周', limit);
  }
}

function render(root) {
  if (!root) return;
  if (pending) return root.textContent = '正在读取额度…';
  if (!snapshot) return root.textContent = '打开「工具与设置」可查询剩余额度';
  if (snapshot.error) return root.textContent = snapshot.error;
  const {groups, checkedAt} = snapshot;
  if (!groups.length) return root.textContent = '此账号未提供额度数据';
  root.replaceChildren();
  if (root.id === 'sidebarUsageDetails') {
    const group = currentGroup(groups);
    $('#usageLabel').textContent = groupLabel(group.name) + ' 额度';
    appendGroup(root, group);
    return;
  }
  const source = document.createElement('small');
  source.textContent = '上次查询 · ' + quotaTime(checkedAt, false);
  root.append(source);
  for (const group of groups) {
    const heading = document.createElement('h3');
    heading.textContent = groupLabel(group.name);
    root.append(heading);
    appendGroup(root, group);
  }
}

// 详情和上下文弹窗只展示本次查询，打开弹窗时仍在加载也不会再查一次。
export function showDetails() {
  render($('#usageDetails'));
}

export async function refresh() {
  $('#usageLabel').textContent = '剩余额度';
  if (pending) return render(visibleUsageDetails());
  const request = rpc('host/modelQuota');
  pending = request;
  render(visibleUsageDetails());
  const result = await request.catch(() => ({error:'额度读取失败，请检查 CLI 版本和登录状态'}));
  if (pending !== request) return;
  pending = null;
  snapshot = result;
  render(visibleUsageDetails());
}
