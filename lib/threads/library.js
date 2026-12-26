import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { legacyAgentIds } from "../agents/registry.js";

const defaults = [
  {id:"review", title:"检查改动", command:"check", text:"检查当前项目的改动，按影响从大到小列出问题和建议。先不要改文件。"},
  {id:"summary", title:"整理进度", command:"summary", text:"简短整理已完成的工作、未解决的问题和下一步建议。"},
];

export function readOptional(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

export function writePrivate(file, value) {
  const tmp = file + "." + randomUUID();
  writeFileSync(tmp, JSON.stringify(value), {mode:0o600, flag:"wx"});
  renameSync(tmp, file);
}

export function createTemplateStore(root) {
  const file = join(root, "templates.json");
  const listeners = new Set();
  let rows = readOptional(file), incomplete = false;
  if (rows === undefined) {
    const legacy = [];
    for (const id of legacyAgentIds) {
      try {
        const templates = readOptional(join(root, id, "webui-library.json"))?.templates;
        if (templates === undefined) continue;
        if (!Array.isArray(templates) || templates.some(item => !item || typeof item !== "object")) throw new Error();
        legacy.push(templates);
      } catch {
        incomplete = true;
        console.warn(`[easytell-ui] ${id} 旧模板读取失败，已保留原文件，暂停编辑模板`);
      }
    }
    rows = legacy.length ? [] : defaults;
    // Preserve both texts when previous installations used the same shortcut.
    for (const item of legacy.flat()) {
      if (rows.some(old => old.title === item.title && old.text === item.text && old.command === item.command)) continue;
      // 尚未保存到共用文件时也要保证相同的旧模板在重启后沿用同一编号。
      let id = item.id;
      for (let n = 2; rows.some(old => old.id === id); n++) id = item.id + "-" + n;
      const command = rows.some(old => old.command === item.command) ? "" : item.command;
      rows.push({...item, id, command});
    }
  }
  if (!Array.isArray(rows)) throw new Error("无法读取共用任务模板");
  return {
    list:() => rows,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    replace(next) {
      if (incomplete) throw new Error("旧模板未能完整读取，请修复后重启服务再编辑");
      mkdirSync(root, {recursive:true, mode:0o700});
      writePrivate(file, next);
      rows = next;
      for (const notify of listeners) notify();
    },
  };
}

export function createLibrary({ dataDir, request, workspace, broadcast, team = false, getSharedTemplates, templates:templateStore }) {
  const file = join(dataDir, "webui-library.json");
  let data = readOptional(file);
  if (data === undefined) data = {pins:[], branches:[]};
  const owners = team && team.owners;
  function checkOwner(id) {
    if (owners && owners.has(id) && owners.get(id) !== team.id) {
      throw new Error("多个团队工作区登记了同一会话，已暂停该入口");
    }
  }
  // One library per team workspace. An empty folder ID means ungrouped.
  // The keys also identify exactly which threads were created in this workspace.
  if (team) {
    if (data.byThread !== undefined && (!data.byThread || typeof data.byThread !== "object" || Array.isArray(data.byThread))) {
      throw new Error("团队会话归属索引无效");
    }
    data.groups ??= [];
    data.byThread ??= {};
    // An offline import can arrive while the running server still saves its
    // old library. Merge into the latest copy at startup, once per batch.
    const batch = readOptional(join(dataDir, "webui-import.json"));
    for (const id of Object.keys(data.byThread)) checkOwner(id);
    if (batch?.id && batch.id !== data.appliedImport) {
      const byName = new Map(data.groups.map(group => [group.name, group]));
      for (const {threadId, groupName} of batch.threads) {
        if (owns(threadId)) continue;
        checkOwner(threadId);
        let group = byName.get(groupName);
        if (groupName && !group) {
          group = {id:randomUUID(), name:groupName};
          data.groups.push(group);
          byName.set(groupName, group);
        }
        data.byThread[threadId] = group?.id || "";
      }
      persist({appliedImport:batch.id});
    }
    if (owners) for (const id of Object.keys(data.byThread)) owners.set(id, team.id);
  }

  function snapshot({includeModels = false} = {}) {
    const {appliedImport, threadModels, ...library} = data;
    if (includeModels) library.threadModels = threadModels ?? {};
    return { type: "host/library", ...library, templates:getSharedTemplates() };
  }

  function persist(change) {
    const next = { ...data, ...change };
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    writePrivate(file, next);
    data = next;
  }

  // New threads, forks and permanent removals are the only membership changes.
  // Publish the reverse index only after the atomic disk write succeeds.
  function save(change, member) {
    if (member) checkOwner(member);
    persist(change);
    if (owners && member) {
      if (owns(member)) owners.set(member, team.id);
      else owners.delete(member);
    }
    const result = snapshot();
    broadcast(result);
    return result;
  }

  function owns(threadId) {
    return typeof threadId === "string" && Object.hasOwn(data.byThread || {}, threadId);
  }

  function register(threadId, groupId) {
    if (typeof threadId !== "string" || !threadId) throw new Error("无效会话");
    const group = data.groups.find(row => row.id === groupId);
    return save({byThread:{...data.byThread, [threadId]:group?.id || ""}}, threadId);
  }

  function setThreadModel(threadId, {model, effort}, ifMissing) {
    if (typeof threadId !== "string" || !/^[\w-][\w.-]{0,127}$/.test(threadId)) throw new Error("无效会话");
    if (team && !owns(threadId)) throw new Error("当前工作区找不到这条对话");
    const models = data.threadModels ?? {};
    const previous = Object.hasOwn(models, threadId) ? models[threadId] : null;
    if (previous && ifMissing) return previous;
    if (typeof model !== "string" || !model.trim() || model.length > 512 || /[\x00-\x1f]/.test(model) ||
        typeof effort !== "string" || !/^[\w-]{1,64}$/.test(effort)) throw new Error("模型或思考强度无效");
    if (previous?.model === model && previous.effortByModel[model] === effort) return previous;
    const preference = {model, effortByModel:{...previous?.effortByModel, [model]:effort},
      revision:(previous?.revision || 0) + 1};
    persist({threadModels:{...models, [threadId]:preference}});
    // 重连时随会话库下发完整设置，日常只推送这一条，避免刷新整个侧栏。
    broadcast({type:"host/threadModel", threadId, preference});
    return preference;
  }

  // 只在提交时校对。排队中的消息和正在执行的任务保留原来的选择。
  function checkTurnModel(threadId, turn) {
    if (!turn?.model || !turn.effort) return;
    const saved = setThreadModel(threadId, turn, true);
    if (saved.model !== turn.model || saved.effortByModel[saved.model] !== turn.effort) {
      throw new Error("这条会话的模型或思考强度已变更，请确认后重新发送");
    }
  }

  function changeGroup({action, id, name, threadId, targetId, after}) {
    const groups = data.groups.slice();
    const group = action === "group/create" ? null : groups.find(row => row.id === id);
    if (action !== "group/create" && !(action === "group/move" && id === "") && !group) {
      throw new Error("文件夹已不存在");
    }
    if (action === "group/move" || threadId !== undefined) {
      if (!owns(threadId)) throw new Error("当前工作区找不到这条对话");
    }
    if (action === "group/create" || action === "group/rename") {
      name = typeof name === "string" ? name.trim() : "";
      if (!name || name.length > 40 || /[\r\n]/.test(name)) throw new Error("文件夹名称需为 1 至 40 个字符");
      if (["置顶","未分组","已归档"].includes(name) || groups.some(row => row !== group && row.name === name)) {
        throw new Error("这个名称已被使用");
      }
      if (group) groups[groups.indexOf(group)] = {id, name};
      else {
        id = randomUUID();
        groups.push({id, name});
      }
    } else if (action === "group/delete") {
      const byThread = {...data.byThread};
      for (const key of Object.keys(byThread)) if (byThread[key] === id) byThread[key] = "";
      return save({groups:groups.filter(row => row !== group), byThread});
    } else if (action === "group/reorder") {
      const target = groups.find(row => row.id === targetId);
      if (!target || target === group) throw new Error("文件夹位置已变化");
      groups.splice(groups.indexOf(group), 1);
      groups.splice(groups.indexOf(target) + (after ? 1 : 0), 0, group);
    } else if (action !== "group/move") throw new Error("未知的文件夹操作");
    const change = {groups};
    if (action === "group/move" || (action === "group/create" && threadId)) {
      change.byThread = {...data.byThread, [threadId]:id};
    }
    save(change);
    return {id};
  }

  function update(params) {
    const {action, threadId, id} = params;
    if (action === "model") return setThreadModel(threadId, params, params.ifMissing === true);
    if (team && typeof action === "string" && action.startsWith("group/")) return changeGroup(params);
    if (action === "pin" || action === "unpin") {
      if (team && !owns(threadId)) throw new Error("当前工作区找不到这条对话");
      if (!/^[\w-]{1,128}$/.test(threadId || "")) throw new Error("无效会话");
      const pins = data.pins.filter(value => value !== threadId);
      if (action === "pin") pins.unshift(threadId);
      if (pins.length > 50) throw new Error("最多可置顶 50 个会话");
      return save({ pins });
    }
    if (!["save", "remove"].includes(action)) throw new Error("未知操作");
    if (team) throw new Error("只有管理员可以管理任务模板");
    const templates = getSharedTemplates().slice();
    const index = templates.findIndex(row => row.id === id);
    if (id && index < 0) throw new Error("模板已不存在，请刷新");
    if (action === "remove") {
      if (index < 0) throw new Error("请选择模板");
      templates.splice(index, 1);
    } else {
      const title = String(params.title || "").trim();
      const text = String(params.text || "").trim();
      const command = String(params.command || "").trim().replace(/^\//, "").toLowerCase();
      if (!title || !text || title.length > 60 || text.length > 16000) throw new Error("请输入标题和内容，最多 60 和 16000 字");
      if (command) {
        if (!/^[\p{L}\d_-]{1,32}$/u.test(command)) throw new Error("命令只能使用文字、数字、下划线和短横线");
        if (["plan","model","project","reasoning","compact","skills","side"].includes(command)
          || templates.some(item => item.command === command && item.id !== id)) throw new Error("命令名已被占用");
      }
      templates[index < 0 ? templates.length : index] = { id:id || randomUUID(), title, text, command };
    }
    templateStore.replace(templates);
    return snapshot();
  }

  async function addPinned(threads) {
    const missing = data.pins.filter(id => !threads.some(thread => thread.id === id));
    for (const threadId of missing) {
      try {
        const {thread} = await request("thread/read", {threadId, includeTurns:false});
        if (thread) threads.push(thread);
      } catch { /* A pinned conversation may have been removed outside WebUI. */ }
    }
  }

  async function fork({ threadId, turnId, kind, model }) {
    if (!["edit", "retry", "branch"].includes(kind)) throw new Error("无效分支操作");
    const { thread: source } = await request("thread/read", { threadId, includeTurns: true });
    if (source.status?.type === "active" || source.turns.some(turn => turn.status === "inProgress")) {
      throw new Error("请等待当前任务结束再建立分支");
    }
    const index = source.turns.findIndex(turn => turn.id === turnId);
    if (index < 0) throw new Error("找不到所选历史消息，请重新打开会话");
    const count = kind === "branch" ? index + 1 : index;
    const params = { cwd: workspace(source.cwd), model, sandbox:"read-only", approvalPolicy:"never" };
    // lastTurnId is inclusive. Never truncate or roll back the source.
    const result = count === 0
      ? await request("thread/start", params)
      : await request("thread/fork", {...params, threadId, lastTurnId:source.turns[count - 1].id});
    const child = result.thread;
    if (typeof child?.id !== "string" || !child.id || child.id === threadId || (child.turns?.length ?? 0) !== count) {
      throw new Error("未能按所选位置建立分支，已停止，原会话未修改");
    }
    const relation = {id:child.id, parent:threadId, turnId, kind};
    const change = {branches:[...data.branches, relation]};
    if (team) change.byThread = {...data.byThread, [child.id]:data.byThread[threadId] || ""};
    save(change, child.id);
    return { thread:child };
  }

  function forget(threadId) {
    const pins = data.pins.filter(id => id !== threadId);
    const branches = data.branches.filter(row => row.id !== threadId && row.parent !== threadId);
    const change = {};
    if (Object.hasOwn(data.threadModels ?? {}, threadId)) {
      change.threadModels = {...data.threadModels};
      delete change.threadModels[threadId];
    }
    if (owns(threadId)) {
      change.byThread = {...data.byThread};
      delete change.byThread[threadId];
    }
    if (change.threadModels || change.byThread || pins.length !== data.pins.length || branches.length !== data.branches.length) {
      save({pins, branches, ...change}, threadId);
      if (change.threadModels) broadcast({type:"host/threadModel", threadId, preference:null});
    }
  }

  return { update, snapshot, addPinned, fork, forget, owns, register, checkTurnModel };
}
