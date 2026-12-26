import { state } from "../../app/ui/context.js";
import { usageSlot } from "../../app/connection/agent.js";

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
