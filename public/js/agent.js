import {config} from "./access.js";
import {$, state, toast} from "./context.js";
import {incompleteAttachment} from "./attachments.js";

// 每个入口有自己的登录和存储空间。切换仅导航到另一个入口首页，
// 不传递地址栏参数、会话 ID、目录或未发送的内容。
export function initAgent() {
  const {capabilities, agent, entrances} = config;
  for (const node of document.querySelectorAll("[data-capability]")) {
    node.hidden = !capabilities[node.dataset.capability];
  }
  if (!capabilities.plan) state.planMode = false;
  if (capabilities.cacheUsage) {
    $("#usageLabel").textContent = "用量与缓存";
    $("#usageTitle").textContent = "本轮用量";
    $("#teamWarning").textContent = "只向可信成员开放。成员共用 Pi 账号和任务模板。工作区只限制网页内的浏览范围，Pi 执行命令时有服务账号的文件和网络权限。";
  }
  const picker = $("#agentPicker");
  const select = $("#agentSelect");
  $("#agentLabel").textContent = agent.name;
  const direct = entrances.find(entry => entry.id === agent.id && entry.port === Number(location.port));
  if (!direct || entrances.length < 2) {
    picker.classList.add("fixed-agent");
    select.disabled = true;
    return;
  }
  for (const entry of entrances) select.add(new Option(entry.name, entry.id, false, entry.id === agent.id));
  select.onchange = () => {
    const chosen = entrances.find(row => row.id === select.value);
    select.value = agent.id;
    if (!chosen || chosen.id === agent.id) return;
    if (state.composerMentions.some(incompleteAttachment)) return toast("请等附件上传完成再切换");
    const url = new URL("/", location.origin);
    url.port = String(chosen.port);
    location.assign(url);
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
