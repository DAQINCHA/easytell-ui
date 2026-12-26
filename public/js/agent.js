import {config} from "./access.js";
import {$, state, toast} from "./context.js";
import {incompleteAttachment} from "./attachments.js";

let originalWarning;

export function initAgent(onSelect) {
  const {capabilities, agent, entrances} = config;
  for (const node of document.querySelectorAll("[data-capability]")) {
    node.hidden = !capabilities[node.dataset.capability];
  }
  originalWarning ??= $("#teamWarning").textContent;
  $("#usageLabel").textContent = capabilities.cacheUsage ? "用量与缓存" : "剩余额度";
  $("#usageTitle").textContent = capabilities.cacheUsage ? "本轮用量" : "状态与额度";
  $("#teamWarning").textContent = capabilities.cacheUsage
    ? "只向可信成员开放。成员共用 Pi 账号和任务模板。工作区只限制网页内的浏览范围，Pi 执行命令时有服务账号的文件和网络权限。"
    : originalWarning;
  $("#cliName").textContent = agent.name + " CLI";
  $("#cliVersion").textContent = "";
  $("#cliVersionInfo").hidden = $("#cliVersionBadge").hidden = true;
  $(".sidebar-product").title = "";
  $("#agentLabel").textContent = agent.name;
  const select = $("#agentSelect");
  if (entrances.length < 2) {
    $("#agentPicker").classList.add("fixed-agent");
    select.disabled = true;
    return;
  }
  if (!select.options.length) {
    for (const entry of entrances) select.add(new Option(entry.name, entry.id));
  }
  select.value = agent.id;
  select.onchange = () => {
    const chosen = entrances.find(row => row.id === select.value);
    select.value = agent.id;
    if (!chosen || chosen.id === agent.id) return;
    const pending = state.composerMentions.find(incompleteAttachment);
    if (pending) return toast(pending.error ? "请先移除上传失败的附件" : "请等附件上传完成再切换");
    onSelect(chosen);
  };
}

export function renderAgentUsage(detail) {
  const usage = state.tokenUsage.get(state.active?.id);
  if (!state.active) detail.textContent = "打开对话后可查看本轮用量";
  else if (!usage) detail.textContent = "等待首次用量回报";
  else {
    const count = usage.usedTokens.toLocaleString("zh-CN");
    const hit = usage.input ? Math.round(usage.cacheRead / usage.input * 100) + "%" : "暂无";
    detail.textContent = "本轮 " + count + " tokens，缓存命中率 " + hit;
  }
}
