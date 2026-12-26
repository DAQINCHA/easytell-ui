export const waitingStates = {
  waitingOnApproval: {icon:"shield", label:"等待权限审批"},
  waitingOnUserInput: {icon:"circleHelp", label:"有问题待回答"},
};

// 主会话由对应的 Agent 标记。子任务和临时会话不单独发出通知。
export async function taskNotificationThread({threadId, turn}, request, cached) {
  if (!turn?.id || !["completed", "failed"].includes(turn.status)) return null;
  return notificationThread(threadId, request, cached);
}

export async function notificationThread(threadId, request, cached) {
  if (!threadId) return null;
  if (cached?.id === threadId && typeof cached.isMainThread === "boolean") {
    if (!cached.isMainThread) return null;
    if (cached.name?.trim() && (cached.cwd || cached.sidebarProject || cached.projectless)) return cached;
  }
  try {
    const {thread} = await request("thread/read", {threadId, includeTurns:false});
    return thread?.id === threadId && thread.isMainThread === true ? thread : null;
  } catch {
    return null;
  }
}

// 只有旧版请求没列出可选操作时，才根据请求类型和附带的规则补全。
function commandDecisions(params) {
  const prefix = params.proposedExecpolicyAmendment;
  const commandRule = {acceptWithExecpolicyAmendment: {execpolicy_amendment: prefix}};
  const networkRules = (params.proposedNetworkPolicyAmendments ?? []).map(rule =>
    ({applyNetworkPolicyAmendment: {network_policy_amendment: rule}}));
  if (Array.isArray(params.availableDecisions)) {
    return params.availableDecisions.flatMap(decision => {
      if (decision === "acceptWithExecpolicyAmendment") return commandRule;
      if (decision === "applyNetworkPolicyAmendment") return networkRules;
      return decision;
    });
  }
  const decisions = ["accept"];
  if (params.networkApprovalContext || networkRules.length) {
    decisions.push("acceptForSession", ...networkRules);
  } else if (!params.additionalPermissions && prefix) {
    decisions.push(commandRule);
  }
  decisions.push("cancel");
  return decisions;
}

function approvalActions(decisions, sessionLabel) {
  const actions = {primary: null, deny: null, leading: null, options: []};
  const multiplePrefixes = decisions.filter(d => d?.acceptWithExecpolicyAmendment).length > 1;
  for (const decision of decisions) {
    if (decision === "accept") {
      actions.primary = {label: "仅允许一次", decision};
    } else if (decision === "decline") {
      actions.deny = {label: "拒绝", decision};
    } else if (decision === "cancel") {
      if (decisions.includes("decline")) actions.options.push({label: "停止本轮任务", decision, destructive: true});
      else actions.deny = {label: "拒绝并停止本轮", decision};
    } else if (decision === "acceptForSession") {
      actions.options.push({label: sessionLabel, decision});
    } else if (decision?.acceptWithExecpolicyAmendment) {
      const prefix = decision.acceptWithExecpolicyAmendment.execpolicy_amendment;
      if (!Array.isArray(prefix) || !prefix[0] || prefix.some(part => typeof part !== "string" || /[\r\n]/.test(part))) continue;
      const label = multiplePrefixes ? `允许以「${prefix.join(" ")}」开头的命令` : "允许类似命令";
      actions.options.push({label, decision});
    } else if (decision?.applyNetworkPolicyAmendment) {
      const rule = decision.applyNetworkPolicyAmendment.network_policy_amendment;
      if (!rule?.host) continue;
      if (rule.action === "allow") {
        const option = {label: `始终允许 ${rule.host}`, decision};
        if (!actions.leading) actions.leading = option;
        else actions.options.push(option);
      } else if (rule.action === "deny") {
        actions.options.push({label: `始终拒绝 ${rule.host}`, decision, destructive: true});
      }
    }
  }
  return actions;
}

export function buildApprovalModel(request, agentName = "Agent") {
  const method = request.method;
  const params = request.params || {};
  const base = {
    reason: params.reason || null,
    cwd: params.cwd || null,
    command: params.command || null,
  };

  if (method === "item/commandExecution/requestApproval") {
    const decisions = commandDecisions(params);
    const policy = decisions.find(d => d?.applyNetworkPolicyAmendment)?.applyNetworkPolicyAmendment;
    const network = params.networkApprovalContext || policy?.network_policy_amendment;
    return {
      ...base,
      kind: network ? "network" : "exec",
      identity: network ? "网络访问" : "终端",
      title: network ? `允许 ${agentName} 连接 ${network.host || "互联网"} 吗？` : `允许 ${agentName} 运行这条命令吗？`,
      subtitle: network?.host ? `${network.host} 不在当前网络允许列表中` : params.cwd || null,
      ...approvalActions(decisions, "本次对话中允许"),
    };
  }

  if (method === "item/fileChange/requestApproval") {
    return {
      ...base,
      kind: "patch",
      identity: "编辑文件",
      title: `允许 ${agentName} 编辑以下文件吗？`,
      subtitle: params.grantRoot || null,
      ...approvalActions(params.availableDecisions ?? ["accept", "acceptForSession", "decline"], "允许所有编辑"),
    };
  }

  if (method === "item/permissions/requestApproval") {
    const permissions = params.permissions || {};
    const rows = permissionRows(permissions);
    const network = permissions.network?.enabled;
    const reads = rows.filter((row) => row.label === "读取").map((row) => row.value);
    const writes = rows.filter((row) => row.label === "写入").map((row) => row.value);
    const paths = [...new Set([...reads, ...writes])].join(", ");
    let action = network ? "访问互联网" : "";
    const fileAction = reads.length && writes.length ? `查看并编辑 ${paths} 的内容` : writes.length ? `编辑 ${paths} 的内容` : reads.length ? `查看 ${paths} 的内容` : "";
    if (action && fileAction) action += `并${fileAction}`; else action ||= fileAction || "使用额外权限";
    const decision = (scope) => ({ permissions, scope, strictAutoReview: false });
    return {
      ...base,
      kind: "permission",
      identity: network && !fileAction ? "网络访问" : "权限",
      title: `允许 ${agentName} ${action}吗？`,
      subtitle: params.reason || null,
      reason: null,
      primary: { label: "仅允许一次", decision: decision("turn") },
      options: [{ label: "本次对话中允许", decision: decision("session") }],
      deny: { label: "拒绝", decision: { permissions: {}, scope: "turn" } },
      permissions,
    };
  }

  throw new Error(`不支持的审批请求：${method}`);
}

function shellWords(command = "") {
  return String(command).match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s]+/g)?.map((word) => word.replace(/^(['"])(.*)\1$/, "$2")) || [];
}

function hasShellControl(command = "") {
  let quote = null;
  const value = String(command);
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "\\" && quote !== "'") { index++; continue; }
    if (char === "'" || char === '"') {
      if (quote === char) quote = null;
      else if (quote == null) quote = char;
      continue;
    }
    if (quote !== "'" && (char === "`" || (char === "$" && value[index + 1] === "("))) return true;
    if (quote == null && (";&|<>\n\r".includes(char))) return true;
  }
  return false;
}

function explorationCommand(command = "") {
  if (hasShellControl(command)) return null;
  const words = shellWords(command);
  const name = words[0]?.split("/").at(-1);
  const hasOption = (options) => words.some((word) => options.some((option) => word === option || word.startsWith(`${option}=`)));
  if (name === "find" && hasOption(["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"])) return null;
  if (name === "fd" && hasOption(["-x", "-X", "--exec", "--exec-batch"])) return null;
  if (["cat", "head", "tail", "bat", "less"].includes(name)) {
    const target = [...words.slice(1)].reverse().find((word) => !word.startsWith("-")) || "文件";
    return { category: "read", detail: target, activeLabel: "正在读取", completedLabel: "已读取" };
  }
  if (["rg", "grep", "ag", "ack"].includes(name)) {
    const values = words.slice(1).filter((word) => !word.startsWith("-"));
    const query = values[0];
    return { category: "search", detail: query || "文件", activeLabel: "正在搜索", completedLabel: "已搜索" };
  }
  if (["ls", "find", "fd"].includes(name)) {
    const target = words.slice(1).find((word) => !word.startsWith("-"));
    return { category: "list", detail: target ? `${target} 中的文件` : "文件", activeLabel: "正在列出", completedLabel: "已列出" };
  }
  return null;
}

const taskLabels = {
  spawnAgent: ["正在启动子任务", "已启动子任务"],
  sendInput: ["正在向子任务发送消息", "已向子任务发送消息"],
  resumeAgent: ["正在恢复子任务", "已恢复子任务"],
  wait: ["正在等待子任务", "已等待子任务"],
  closeAgent: ["正在关闭子任务", "已关闭子任务"],
};

export function summarizeActivity(item) {
  const {type, status} = item;
  const active = ["inProgress", "running", "pendingInit"].includes(status);
  const failed = ["failed", "declined", "errored", "interrupted", "cancelled", "canceled"].includes(status);
  const tone = failed ? "error" : active ? "active" : "success";
  const info = (label, detail, category) => category
    ? {label, detail, category, active, tone} : {label, detail, active, tone};
  if (type === "imageView") {
    const paths = item.imagePaths || [];
    return info(active ? "正在查看图片" : failed ? "图片查看失败" : "已查看图片",
      paths.length === 1 ? paths[0] : paths.length ? paths.length + " 张图片" : "", "image");
  }
  if (type === "commandExecution") {
    const command = item.command || (item.commandActions || []).map(a => a?.command).filter(Boolean).join("\n");
    const exploration = !failed && explorationCommand(command);
    if (exploration) return info(active ? exploration.activeLabel : exploration.completedLabel, exploration.detail, exploration.category);
    return info(active ? "正在运行命令" : status === "declined" ? "已拒绝命令" : failed ? "命令运行失败" : "已运行命令",
      command, "command");
  }
  if (type === "fileChange") {
    const changes = item.changes || [];
    return info(active ? "正在编辑文件" : failed ? "文件编辑失败" : changes.length === 1 ? "已编辑 1 个文件" : "已编辑文件",
      changes.map(c => c.path || c.filePath).filter(Boolean).join(", "));
  }
  if (type === "collabAgentToolCall") {
    const labels = Object.hasOwn(taskLabels, item.tool) ? taskLabels[item.tool] : ["正在更新子任务", "已更新子任务"];
    const count = item.receiverThreadIds?.length;
    return info(active ? labels[0] : failed ? "子任务失败" : labels[1], item.prompt || (count ? count + " 个子任务" : ""), "side-task");
  }
  if (type === "subAgentActivity") {
    const stopped = item.kind === "interrupted";
    return {label:stopped ? "子任务已中断" : item.kind === "interacted" ? "子任务正在运行" : "子任务已启动",
      detail:item.agentPath || item.agentThreadId || "", category:"side-task",
      active:!stopped && active, tone:stopped ? "error" : active ? "active" : "success"};
  }
  if (type === "webSearch") return info(active ? "正在搜索网页" : failed ? "搜索失败" : "已搜索网页", item.query || "");
  if (type === "reasoning") return info(active ? "思考中" : "已思考", "");
  return info(active ? "正在处理" : failed ? "工具调用失败" : "已完成", item.tool || type || "");
}

// The most recent running operation wins. Otherwise keep the first item
// in each category and build both the label and icon choice in one pass.
export function activityGroupSummary(items) {
  let edits = 0, commands = 0, declined = 0;
  const first = new Map(), parts = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i], data = summarizeActivity(item);
    if (data.active) return {item, active:true, label:data.label};
    if (data.category === "command") {
      if (item.status === "declined") declined++;
      else commands++;
    }
    if (data.tone === "error") first.set("error", item);
    else {
      if (item.type === "fileChange") edits += Math.max(1, item.changes?.length || 0);
      first.set(["read","search","list"].includes(data.category) ? "explore" : data.category || item.type, item);
    }
  }
  if (edits) parts.push("已编辑 " + edits + " 个文件");
  if (first.has("explore")) parts.push("已查看文件");
  if (commands) parts.push("已运行 " + commands + " 条命令");
  if (declined) parts.push("已拒绝 " + declined + " 条命令");
  if (first.has("webSearch")) parts.push("已搜索网页");
  if (first.has("image")) parts.push("已查看图片");
  const item = first.get("fileChange") || first.get("explore") || first.get("command") ||
    first.get("webSearch") || first.get("image") || first.get("error") || items[0];
  return {item, active:false, label:parts.join("、") || (first.has("error") ? "操作失败" : "处理过程")};
}

export function permissionRows(permissions = {}) {
  const rows = [];
  if (permissions.network?.enabled) rows.push({ label: "网络", value: "允许访问网络" });
  const fs = permissions.fileSystem || {};
  for (const path of fs.read || []) rows.push({ label: "读取", value: path });
  for (const path of fs.write || []) rows.push({ label: "写入", value: path });
  for (const entry of fs.entries || []) {
    const path = entry.path?.path || entry.path?.pattern || entry.path?.value?.kind || "文件系统";
    rows.push({ label: ({read: "读取", write: "写入", deny: "禁止"})[entry.access] || entry.access || "访问", value: path });
  }
  return rows;
}
