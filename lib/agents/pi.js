import { execFile } from "node:child_process";
import { mkdirSync, statSync, readFileSync } from "node:fs";
import { basename, dirname, relative, extname } from "node:path";
import { resolveSafeRegularFile } from "../server-security.js";
import { openPi } from "./pi-process.js";
import { createPiEvents } from "./pi-events.js";
import { createPiStore, page } from "./pi-store.js";

const mime = {".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".png":"image/png",
  ".gif":"image/gif", ".webp":"image/webp"};
const modelKey = model => model.provider + "/" + model.id;

function prompt(input, root) {
  const images = [], lines = [], skills = [];
  let total = 0;
  for (const part of input) {
    if (part.type === "text" && typeof part.text === "string") lines.push(part.text);
    else if (part.type === "skill") skills.push(part.name);
    else if (part.type === "localImage") {
      const rel = relative(root, part.path);
      const file = resolveSafeRegularFile(root, rel);
      const mimeType = mime[extname(rel).toLowerCase()];
      if (!file || !/^attachment-[a-z0-9]{6}[/\\][^/\\]+$/i.test(rel) || !mimeType) {
        throw new Error("图片不属于当前工作区，或格式不受支持");
      }
      const size = statSync(file).size;
      total += size;
      if (size > 8*1024*1024 || total > 32*1024*1024 || images.length >= 6) {
        throw new Error("Pi 每次最多支持 6 张图片，单张 8 MB，合计 32 MB");
      }
      images.push({type:"image", mimeType, data:readFileSync(file, "base64")});
    } else throw new Error("无法传递此附件，请重新上传");
  }
  if (skills.length > 1) throw new Error("Pi 每次只能调用一个技能");
  let message = lines.join("\n").trim();
  if (skills.length) message = "/" + skills[0] + " " + message.replace("$" + skills[0], "").trim();
  if (!message && !images.length) throw new Error("请输入消息");
  return {message:message || "请查看图片。", images};
}

export function createPiAgent({ defaultCwd, dataDir, workspace, env, onMessage, onStatus, uploadsFor }) {
  const bin = process.env.BATON_PI_BIN || "pi";
  const capabilities = {
    permissions:false, account:false, plan:false, sideChat:false, review:false,
    regenerateTitle:false, deleteThread:false, fork:true, subagents:false,
    cacheUsage:true, nativeCommands:true, modelOptions:true,
  };
  const status = {status:"connecting", cliVersion:""};
  const store = createPiStore(dataDir);
  const events = createPiEvents({store, onMessage});
  const sessions = new Map(), openings = new Map(), processes = new Set(), catalogs = new Map();
  let checking = false, closed = false, retry;
  function connect() {
    if (closed || checking || status.status === "connected") return;
    checking = true;
    clearTimeout(retry);
    execFile(bin, ["--version"], {env, cwd:defaultCwd, timeout:8000}, (error, output) => {
      checking = false;
      if (closed) return;
      status.status = error ? "disconnected" : "connected";
      status.cliVersion = output?.match(/\d+\.\d+\.\d+(?:[-+][\w.+-]+)?/)?.[0] || "";
      status.error = error ? "无法启动 Pi，请检查安装路径" : "";
      onStatus();
      if (error) {
        retry = setTimeout(connect, 30000);
        retry.unref();
      }
    });
  }

  function launch(options) {
    if (closed) throw new Error("服务正在关闭");
    const proc = openPi({bin, env, ...options, onExit(intentional) {
      processes.delete(proc);
      options.onExit?.(intentional);
    }});
    processes.add(proc);
    return proc;
  }

  // 只向浏览器返回展示需要的模型字段。供应商配置及请求头留在 Pi。
  async function discover(cwd, selected) {
    const proc = launch({cwd, selected});
    try {
      const [state, {levels}, {models}, {commands}] = await Promise.all([
        proc.call("get_state"), proc.call("get_available_thinking_levels"),
        proc.call("get_available_models"), proc.call("get_commands"),
      ]);
      const current = state.model && modelKey(state.model);
      if (selected && selected !== current) throw new Error("Pi 未能使用所选模型");
      const data = models.map(model => {
        const active = modelKey(model) === current;
        const options = active ? levels : model.reasoning ? ["auto"] : ["off"];
        return {
          model:modelKey(model), displayName:model.name || model.id, description:model.provider,
          isDefault:active, defaultReasoningEffort:active ? state.thinkingLevel : options[0],
          supportedReasoningEfforts:options.map(reasoningEffort => ({reasoningEffort})),
          needsOptions:!active && !!model.reasoning,
        };
      });
      return {data, commands:commands.filter(c => c.name && !c.name.startsWith("builtin:"))
        .map(c => ({name:c.name, kind:c.source, description:c.description || "", path:c.sourceInfo?.path || c.name}))};
    } finally { void proc.close(); }
  }
  function catalog(cwd, selected = "") {
    const key = JSON.stringify([cwd, selected]);
    const saved = catalogs.get(key);
    if (saved?.expires > Date.now()) return saved.promise;
    const promise = discover(cwd, selected);
    catalogs.set(key, {expires:Date.now()+60000, promise});
    if (catalogs.size > 32) catalogs.delete(catalogs.keys().next().value);
    promise.catch(() => catalogs.delete(key));
    return promise;
  }
  function summary(meta, include = false) {
    const {id, cwd, name, preview, createdAt, updatedAt} = meta;
    const row = sessions.get(id);
    const type = row?.turn ? "active" : row ? "idle" : "notLoaded";
    return {id, cwd, name, preview, createdAt, updatedAt, status:{type}, turns:include ? turns(meta) : []};
  }
  function turns(meta) {
    const active = sessions.get(meta.id)?.turn;
    const rows = active && !store.sessionFile(meta) ? [] : store.history(meta).turns;
    if (active) {
      const index = rows.findIndex(t => t.id === active.id);
      if (index >= 0) rows.splice(index);
      rows.push(active);
    }
    return rows;
  }
  function live(id) {
    const meta = store.get(id);
    const turn = sessions.get(id)?.turn;
    return {active:!!turn, turn:turn || null, tokenUsage:meta.tokenUsage};
  }

  function retire(row) {
    sessions.delete(row.meta.id);
    return row.proc.close();
  }
  const sweep = setInterval(() => {
    const idle = [...sessions.values()].filter(row => !row.busy && !row.turn && !events.waiting(row))
      .sort((a,b) => b.lastUsed-a.lastUsed);
    for (const [index,row] of idle.entries()) {
      if (index >= 8 || Date.now() - row.lastUsed > 900000) void retire(row);
    }
  }, 60000);
  sweep.unref();

  async function start(cwd, original, branch) {
    const file = original && store.sessionFile(original);
    if (original && !file && (branch || original.inputs.length)) throw new Error("Pi 会话尚未写入磁盘，请新建会话");
    mkdirSync(store.directory, {recursive:true, mode:0o700});
    const row = {lastUsed:Date.now(), submitted:[], turn:null};
    const proc = row.proc = launch({
      cwd, file, sessionId:original?.id, directory:store.directory,
      onEvent(event) {
        if (row.meta) events.record(row, event);
      },
      onExit(intentional) {
        if (row.meta && sessions.get(row.meta.id) === row) {
          sessions.delete(row.meta.id);
          if (!intentional) events.finish(row, "failed");
        }
      },
    });
    try {
      let state = await proc.call("get_state");
      if (original && state.sessionId !== original.id) throw new Error("Pi 会话编号不一致");
      if (original && !file) {
        if (!state.sessionFile || dirname(state.sessionFile) !== store.directory) throw new Error("Pi 会话路径异常");
        original.file = basename(state.sessionFile);
      }
      if (branch) {
        const result = branch.before ? await proc.call("fork", {entryId:branch.before}) : await proc.call("clone");
        if (result.cancelled) throw new Error("Pi 取消了创建分支");
        state = await proc.call("get_state");
      }
      row.meta = original && !branch ? original : store.register(state, cwd, branch?.extra);
      if (branch && turns(row.meta).length !== branch.count) throw new Error("新分支长度不符，已停止");
      sessions.set(row.meta.id, row);
      return row;
    } catch (error) {
      void proc.close();
      throw error;
    }
  }

  async function open(meta) {
    const current = sessions.get(meta.id);
    if (current) { current.lastUsed = Date.now(); return current; }
    if (!openings.has(meta.id)) openings.set(meta.id,
      start(workspace(meta.cwd), meta).finally(() => openings.delete(meta.id)));
    return openings.get(meta.id);
  }

  async function fork(meta, lastTurnId) {
    if (sessions.get(meta.id)?.turn) throw new Error("请等待任务结束再创建分支");
    const {turns, users} = store.history(meta);
    const count = turns.findIndex(t => t.id === lastTurnId) + 1;
    if (!count) throw new Error("找不到这轮对话");
    const consumed = turns.slice(0,count).flatMap(turn => turn.items).filter(i => i.type === "userMessage").length;
    if (count < turns.length && !users[consumed]) throw new Error("无法定位目标分支");
    const extra = {inputs:meta.inputs.slice(0,consumed), preview:meta.preview, name:(meta.name || meta.preview) + " · 分支"};
    const row = await start(workspace(meta.cwd), meta, {count, before:users[consumed], extra});
    return {thread:summary(row.meta, true)};
  }

  async function submit(row, params, insert) {
    if (row.busy || !!row.turn !== insert || (insert && row.turn.id !== params.expectedTurnId)) {
      throw new Error("会话状态已变化，请确认后再发送");
    }
    if (params.collaborationMode?.mode === "plan") throw new Error("Pi 不支持只读计划模式");
    if (params.cwd && params.cwd !== row.meta.cwd) throw new Error("工作区不匹配");
    const {proc, meta} = row;
    const payload = prompt(params.input, uploadsFor(meta.id));
    const submitted = {content:params.input, expanded:payload.message.startsWith("/")};
    const previous = meta.outcome;
    row.busy = true;
    try {
      if (!insert) {
        const state = await proc.call("get_state");
        if (state.isStreaming || state.isCompacting) throw new Error("Pi 正在执行任务");
        let model = state.model;
        if (params.model && (!model || modelKey(model) !== params.model)) {
          const {models} = await proc.call("get_available_models");
          model = models.find(m => modelKey(m) === params.model);
          if (!model) throw new Error("所选模型不可用，请重新选择");
          await proc.call("set_model", {provider:model.provider, modelId:model.id});
        }
        row.contextWindow = model?.contextWindow;
        if (params.effort && params.effort !== "auto") {
          const {levels} = await proc.call("get_available_thinking_levels");
          if (!levels.includes(params.effort)) throw new Error("该模型不支持此思考强度，请重新选择");
          await proc.call("set_thinking_level", {level:params.effort});
        }
      }
      if (insert && row.turn?.id !== params.expectedTurnId) throw new Error("no active turn");
      row.submitted.push(submitted);
      const result = await proc.call(insert ? "steer" : "prompt", payload);
      if (insert) return {};
      // A short extension may settle in the same stdout chunk as the preflight reply.
      if (meta.outcome && meta.outcome !== previous) return {turn:meta.outcome};
      if (result.disposition === "handled" && !row.turn) {
        row.submitted = [];
        return {handled:true};
      }
      return {turn:events.begin(row)};
    } catch (error) {
      row.submitted = row.submitted.filter(s => s !== submitted);
      throw error;
    } finally { row.busy = false; }
  }

  async function request(method, p = {}) {
    if (method === "model/list") {
      const cwd = workspace(p.cwd || defaultCwd);
      const {data} = await catalog(cwd);
      if (!data.length) throw new Error("Pi 没有可用模型，请先在 Pi 中配置供应商");
      if (!p.model) return {data};
      if (!data.some(m => m.model === p.model)) throw new Error("选择的模型不可用");
      return {data:(await catalog(cwd, p.model)).data.filter(m => m.model === p.model)};
    }
    if (method === "skills/list") {
      const {commands} = await catalog(workspace(p.cwds[0]));
      return {data:[{skills:commands}]};
    }
    if (method === "thread/list") return page(store.list(p), p, meta => summary(meta));
    if (method === "thread/start") return {thread:summary((await start(workspace(p.cwd))).meta)};
    const meta = store.get(p.threadId);
    if (method === "thread/read" || method === "thread/resume") return {thread:summary(meta, !!p.includeTurns)};
    if (method === "thread/turns/list") {
      const rows = turns(meta);
      if (p.sortDirection !== "asc") rows.reverse();
      return page(rows, p, t => p.itemsView === "summary"
        ? {...t, items:t.items.filter(i => ["userMessage","agentMessage"].includes(i.type))} : t);
    }
    if (method === "thread/fork") return fork(meta, p.lastTurnId);
    if (method === "thread/archive" || method === "thread/unarchive") {
      meta.archived = method === "thread/archive";
      store.save(meta);
      events.notify(meta.archived ? "thread/archived" : "thread/unarchived", {threadId:meta.id});
      return {thread:summary(meta)};
    }
    if (method === "thread/name/set") {
      meta.name = p.name;
      store.save(meta);
      events.notify("thread/name/updated", {threadId:meta.id, name:p.name});
      return {};
    }
    if (method === "turn/interrupt") {
      const row = sessions.get(meta.id);
      if (!row?.turn || row.turn.id !== p.turnId) throw new Error("no active turn");
      row.stopping = true;
      try { return await row.proc.call("abort", {}, 180000); }
      catch (error) { row.stopping = false; throw error; }
    }
    if (method === "turn/start" || method === "turn/steer") return submit(await open(meta), p, method === "turn/steer");
    if (method === "thread/compact/start") {
      const row = await open(meta);
      if (row.turn || row.busy) throw new Error("请先等待当前任务结束");
      row.busy = true;
      try {
        await row.proc.call("compact", {}, 180000);
        events.notify("thread/compacted", {threadId:meta.id});
        return {};
      } finally { row.busy = false; }
    }
    throw new Error("Pi 不支持此操作");
  }

  async function close() {
    closed = true;
    clearInterval(sweep);
    clearTimeout(retry);
    await Promise.allSettled([...processes].map(p => p.close()));
  }
  return {capabilities, status, request, sendRaw:events.sendRaw, live, group:threads => threads, connect, close};
}
