import {config} from "./access.js";
import {$, state, toast} from "./context.js";
import {incompleteAttachment} from "./attachments.js";

export function initAgent(onSelect) {
  const {capabilities, agent, entrances} = config;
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
