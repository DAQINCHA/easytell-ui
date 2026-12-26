import {agentFetch, config} from "./access.js";
import {$, state} from "../ui/context.js";
import { features } from "./features.js";

export function initAgent() {
  const {capabilities, agent} = config;
  $('#manageUploads').hidden = config.team || !capabilities.manageUploads;
  for (const node of document.querySelectorAll("[data-capability]")) {
    node.hidden = !capabilities[node.dataset.capability];
  }
  const {account, modelQuota, cacheUsage} = capabilities;
  const hasQuota = account || modelQuota;
  $("#usageSeparator").hidden = $("#sidebarUsage").hidden = $("#sidebarUsageDetails").hidden = !hasQuota && !cacheUsage;
  $("#sidebarUsageDetails").toggleAttribute("data-account", !!hasQuota);
  $("#usageLabel").textContent = cacheUsage ? (hasQuota ? "额度与用量" : "用量与缓存") : "剩余额度";
  $("#usageTitle").textContent = cacheUsage ? (hasQuota ? "额度、用量与缓存" : "会话用量与缓存")
    : (hasQuota ? "状态与额度" : "上下文用量");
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
  features.cacheUsage?.renderAgentUsage(root);
}
