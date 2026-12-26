import {agentFetch, config} from "./access.js";
import {$, state} from "./context.js";

export function initAgent() {
  const {capabilities, agent} = config;
  $('#manageUploads').hidden = config.team || !capabilities.manageUploads;
  for (const node of document.querySelectorAll("[data-capability]")) {
    node.hidden = !capabilities[node.dataset.capability];
  }
  const {account, cacheUsage} = capabilities;
  $("#usageSeparator").hidden = $("#sidebarUsage").hidden = $("#sidebarUsageDetails").hidden = !account && !cacheUsage;
  $("#usageLabel").textContent = cacheUsage ? (account ? "额度与用量" : "用量与缓存") : "剩余额度";
  $("#usageTitle").textContent = cacheUsage ? (account ? "额度、用量与缓存" : "会话用量与缓存")
    : (account ? "状态与额度" : "上下文用量");
  $("#teamWarning").textContent = config.teamWarning || "只向可信成员开放。团队成员共用服务账号和任务模板。";
  $("#uploadTitle").textContent = agent.name + " 上传文件";
  $("#cliName").textContent = agent.name + " CLI";
  renderCliVersion({});
  $("#agentLabel").textContent = agent.name;
}

function showCliUpdate(version) {
  const info = $('#cliVersionInfo');
  info.toggleAttribute('data-update', !!version);
  info.title = version ? '可升级到 ' + version : '';
  $('#cliUpdateHint').textContent = info.title;
}

export async function checkCliUpdate() {
  showCliUpdate('');
  state.waitingForVersion = !$('#cliVersion').textContent;
  if (state.waitingForVersion || !state.canCheckVersion) return;
  const request = new AbortController();
  state.versionRequest?.abort();
  state.versionRequest = request;
  let update = '';
  try {
    const response = await agentFetch('/api/cli-update', {cache:'no-store', signal:request.signal});
    if (response.ok) update = (await response.json()).version;
  } catch { /* 查不到新版时只显示当前版本。 */ }
  if (state.versionRequest === request) {
    state.versionRequest = null;
    showCliUpdate(update);
  }
}

export function renderCliVersion({cliVersion:version = '', canCheckVersion}) {
  state.canCheckVersion = canCheckVersion;
  if ($('#cliVersion').textContent !== version) {
    state.versionRequest = null;
    showCliUpdate('');
  }
  $('#cliVersion').textContent = version;
  $('#cliVersionInfo').hidden = !version;
  $('.sidebar-product').title = version ? `${config.agent.name} CLI ${version}` : '';
  const badge = $('#cliVersionBadge');
  badge.hidden = !version || !document.documentElement.classList.contains('mac-shell');
  badge.textContent = version ? `CLI ${version}` : '';
  if (version && state.waitingForVersion && !$('#toolsMenu').hidden) void checkCliUpdate();
}

// 同时提供账号额度和会话用量时，异步返回的额度不能清掉正在更新的缓存统计。
export function usageSlot(root, kind) {
  const {account, cacheUsage} = state.config.capabilities;
  if (!root || !account || !cacheUsage) return root;
  let slot = root.querySelector('[data-usage="' + kind + '"]');
  if (!slot) {
    slot = document.createElement("div");
    slot.dataset.usage = kind;
    root.append(slot);
  }
  return slot;
}

export function renderAgentUsage(root) {
  const detail = usageSlot(root, "cache");
  const tokens = state.tokenUsage.get(state.active?.id)?.tokens;
  if (!state.active) return detail.textContent = "打开对话后可查看累计用量";
  if (!tokens) return detail.textContent = "等待首次用量回报";
  const {total, input, output, cacheRead, cacheWrite} = tokens;
  const number = value => value.toLocaleString("zh-CN");
  const hit = input + cacheRead ? (cacheRead / (input + cacheRead)).toLocaleString("zh-CN", {
    style:"percent", maximumFractionDigits:1,
  }) : "暂无";
  if (root.id === "sidebarUsageDetails") {
    detail.textContent = "累计 " + number(total) + " tokens，缓存命中率 " + hit;
    return;
  }
  detail.replaceChildren();
  for (const [label, value] of [
    ["当前分支累计", number(total) + " tokens"], ["未缓存输入", number(input)],
    ["输出", number(output)], ["缓存读取", number(cacheRead)],
    ["缓存写入", number(cacheWrite)], ["缓存命中率", hit],
  ]) {
    const line = document.createElement("div");
    line.className = "usage-detail";
    const count = document.createElement("strong");
    count.textContent = value;
    line.append(label, count);
    detail.append(line);
  }
}
