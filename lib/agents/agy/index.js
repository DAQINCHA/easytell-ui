import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { setting } from "../../config/environment.js";
import { readOptional, writePrivate } from "../../threads/library.js";
import { resolveSafeRegularFile } from "../../security/server-security.js";
import { createAgyEvents } from "./events.js";
import { createModelQuotaReader } from "./usage.js";

export const agyEngine = {
  capabilities:{queue:true, export:true, archive:true, deleteThread:true, confirmNativeDelete:true, modelQuota:true},
  teamWarning:"团队成员会使用服务端的 Antigravity 身份。请使用允许团队使用的授权，勿共享个人订阅额度。",
  create:createAntigravity,
};

// 只读官方更新器的稳定版清单，不启动更新器，也不发送本机路径或登录信息。
async function latestVersion() {
  const os = process.platform === "win32" ? "windows" : process.platform;
  const arch = process.arch === "x64" ? "amd64" : process.arch;
  if (!["linux", "darwin", "windows"].includes(os) || !["amd64", "arm64"].includes(arch)) return "";
  const url = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/" + os + "_" + arch + ".json";
  const response = await fetch(url, {
    headers:{accept:"application/json"}, redirect:"error", cache:"no-store", signal:AbortSignal.timeout(5000),
  });
  return response.ok ? (await response.json()).version : "";
}

function page(rows, {cursor, limit, sortDirection}, newestFirst = false) {
  const start = Math.max(0, parseInt(cursor, 10) || 0);
  const end = start + Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  if ((sortDirection !== "asc") !== newestFirst) rows = rows.toReversed();
  return {data:rows.slice(start, end), nextCursor:end < rows.length ? String(end) : null};
}

function prompt(input, uploads) {
  return input.map(part => {
    if (part.type === "text") return {type:"text", text:part.text};
    if (part.type === "localImage" || part.type === "local_image") {
      const path = resolveSafeRegularFile(uploads, relative(uploads, part.path));
      const mimeType = path && {".png":"image/png",".jpeg":"image/jpeg",".jpg":"image/jpeg",".webp":"image/webp",".gif":"image/gif"}[extname(path).toLowerCase()];
      if (!mimeType || !/^attachment-[a-z0-9]{6}$/i.test(basename(dirname(path))) || statSync(path).size > 8*1024*1024) {
        throw new Error("无法读取附件图片，请重新上传");
      }
      return {type:"image", mimeType, data:readFileSync(path, "base64")};
    }
    throw new Error("Antigravity 不支持这类输入");
  });
}

function createAntigravity({defaultCwd, dataDir, workspace, uploadsFor, isTeamThread, teamWorkspaceFor, env, onMessage, onStatus, onDisconnect}) {
  const bin = setting("AGY_BIN") || "agy";
  const options = {cwd:defaultCwd, env, windowsHide:true};
  const status = {status:"connecting", cliVersion:""};
  const pending = new Map(), sessions = new Map(), deleting = new Set();
  const index = join(dataDir, "webui-sessions.json");
  let metadata = new Map(Object.entries(readOptional(index) ?? {}));
  let child, ready, closed = false, seq = 0, listing, models;
  const events = createAgyEvents(onMessage, (id, result) => {
    if (child?.stdin.writable) write({id, result});
  });

  function write(message) {
    if (!child?.stdin.writable) throw new Error("Antigravity 未连接");
    child.stdin.write(JSON.stringify({jsonrpc:"2.0", ...message}) + "\n");
  }

  function call(method, params) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      write({id, method, params});
      const timer = method === "session/prompt" ? null : setTimeout(() => {
        pending.delete(id);
        reject(new Error("Antigravity 请求超时 " + method));
      }, 45000);
      pending.set(id, {resolve, reject, timer});
    });
  }

  function receive(message) {
    const {id, method, params, result, error} = message;
    if (method) {
      const row = sessions.get(params?.sessionId);
      if (method === "session/update") events.update(row, params.update);
      else if (method === "session/request_permission") events.approve(row, message);
      else if (id != null) write({id, error:{code:-32601, message:"Method not supported"}});
      return;
    }
    const job = pending.get(id);
    if (!job) return;
    clearTimeout(job.timer);
    pending.delete(id);
    if (error) job.reject(new Error(error.code === -32000 ? "请先在服务账号下运行 agy login" : error.message));
    else job.resolve(result);
  }

  function connect() {
    if (closed || ready) return ready;
    status.status = "connecting";
    delete status.error;
    const proc = child = spawn(bin, ["acp"], {...options, stdio:["pipe","pipe","ignore"]});
    proc.stdin.on("error", () => proc.kill());
    proc.on("error", () => { status.error = "无法启动 Antigravity，请检查 agy 路径"; });
    createInterface({input:proc.stdout, crlfDelay:Infinity}).on("line", line => {
      try { receive(JSON.parse(line)); }
      catch { console.warn("[EasyTell UI] 无法处理 Antigravity 消息"); }
    });
    proc.once("close", () => {
      child = ready = models = null;
      for (const job of pending.values()) {
        clearTimeout(job.timer);
        job.reject(new Error("Antigravity 进程已退出"));
      }
      pending.clear();
      for (const row of sessions.values()) events.finish(row, "failed", "Antigravity 已断开");
      sessions.clear();
      status.status = "disconnected";
      status.error ||= "Antigravity 已断开，请重新连接";
      onDisconnect();
      onStatus();
    });
    ready = call("initialize", {protocolVersion:1, clientCapabilities:{}, clientInfo:{name:"easytell-ui", version:"0.1.0"}})
      .then(({agentInfo}) => {
        status.cliVersion = agentInfo?.version || "";
        status.status = "connected";
        onStatus();
      }).catch(error => { proc.kill(); throw error; });
    return ready;
  }

  async function close() {
    closed = true;
    if (!child) return;
    const proc = child;
    const done = new Promise(resolve => proc.once("close", resolve));
    proc.stdin.end();
    const timer = setTimeout(() => proc.kill("SIGKILL"), 3000);
    await done;
    clearTimeout(timer);
  }

  // 官方 models 命令只读取目录，不为每次打开网页创建空会话。
  async function catalog() {
    const {stdout} = await promisify(execFile)(bin, ["models"], {...options, timeout:30000})
      .catch(() => { throw new Error("无法读取 Antigravity 模型，请检查 agy login 状态"); });
    const levels = ["auto", "none", "low", "medium", "high", "xhigh", "max"];
    const groups = new Map();
    for (const line of stdout.split(/\r?\n/)) {
      const [modelId, name] = line.trim().split("\t");
      if (!modelId || !name) continue;
      // 只有名称和 ID 都以同一强度结尾才拆分，保留 Orchestrator (Neon) 等独立模型。
      const match = /^(.+) \((\w+)\)$/.exec(name);
      const level = match?.[2].toLowerCase();
      const split = levels.includes(level) && level !== "auto" && modelId.endsWith("-" + level);
      const model = split ? modelId.slice(0, -level.length - 1) : modelId;
      const reasoningEffort = split ? level : "auto";
      const group = groups.get(model) ?? {model, displayName:split ? match[1] : name,
        defaultReasoningEffort:reasoningEffort, supportedReasoningEfforts:[]};
      if (!split) group.defaultReasoningEffort = "auto";
      group.supportedReasoningEfforts.push({reasoningEffort, modelId});
      groups.set(model, group);
    }
    const data = [...groups.values()];
    if (!data.length) throw new Error("Antigravity 没有可用模型");
    // 保留官方列表中的首选档位，菜单按强度从低到高显示。
    for (const group of data) group.supportedReasoningEfforts.sort((a, b) =>
      levels.indexOf(a.reasoningEffort) - levels.indexOf(b.reasoningEffort));
    return {data};
  }

  async function resolveModelId(model, effort) {
    const {data} = await request("model/list");
    const useDefault = !effort || effort === "auto";
    for (const group of data) {
      if (group.model === model) {
        const level = useDefault ? group.defaultReasoningEffort : effort;
        const option = group.supportedReasoningEfforts.find(item => item.reasoningEffort === level);
        if (!option) throw new Error("该模型不支持此思考强度，请重新选择");
        return option.modelId;
      }
      // 旧版网页及排队任务直接传入完整 ID。
      if (useDefault && group.supportedReasoningEfforts.some(item => item.modelId === model)) return model;
    }
    throw new Error("选择的 Antigravity 模型不可用，请重新选择");
  }

  function remember(row, change) {
    const next = new Map(metadata);
    if (change) next.set(row.id, {...metadata.get(row.id), ...change});
    else if (!next.delete(row.id)) return;
    mkdirSync(dataDir, {recursive:true, mode:0o700});
    writePrivate(index, Object.fromEntries(next));
    metadata = next;
  }

  function summary(row, include = false) {
    const {id, cwd, title, preview, updatedAt} = row;
    return {id, cwd, name:metadata.get(id)?.name || title || "", preview, createdAt:row.createdAt, updatedAt,
      status:{type:row.live ? "active" : row.turns ? "idle" : "notLoaded"}, turns:include ? row.turns : []};
  }

  function release(row) {
    row.turns = null;
    row.closing = call("session/close", {sessionId:row.id}).then(() => true, () => false);
  }

  // 只接受原生列表或 session/new 返回的会话号和工作区。网页不能指定任意会话路径。
  async function refresh() {
    const seen = new Set();
    let cursor;
    do {
      const result = await call("session/list", {cursor});
      for (const entry of result.sessions) {
        const {sessionId:id, cwd, title} = entry;
        if (deleting.has(id)) { seen.add(id); continue; }
        if (!id || !cwd) continue;
        try { if (workspace(cwd) !== cwd) continue; } catch { continue; }
        const updatedAt = Math.floor(Date.parse(entry.updatedAt)/1000) || 0;
        const row = sessions.get(id) || {id, cwd, createdAt:updatedAt};
        if (row.cwd !== cwd) continue;
        if (row.turns && !row.live && !row.busy && !row.loading && updatedAt > row.updatedAt) release(row);
        if (!row.live) {
          row.title = title;
          row.updatedAt = Math.max(row.updatedAt || 0, updatedAt);
        }
        sessions.set(id, row);
        seen.add(id);
      }
      cursor = result.nextCursor;
    } while (cursor);
    const idle = [...sessions.values()].filter(r => !r.live && !r.busy && !r.loading && !deleting.has(r.id))
      .sort((a,b) => (b.used || 0) - (a.used || 0));
    let kept = 0;
    for (const row of idle) {
      const gone = !seen.has(row.id) && !row.fresh;
      if (row.turns && (gone || ++kept > 8)) release(row);
      if (gone) sessions.delete(row.id);
      if (seen.has(row.id)) row.fresh = false;
    }
    return seen;
  }

  function list() {
    return listing ??= refresh().finally(() => { listing = null; });
  }

  async function remove(row, team) {
    const {id} = row;
    // clean 也接受编号前缀和批量筛选。只允许当前入口已经列出的完整会话编号。
    if (isTeamThread(id) !== team || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
      throw new Error("无法核对会话编号，请刷新列表");
    }
    if (row.live || row.busy || row.loading) throw new Error("请等待会话加载或当前任务结束后再删除");
    deleting.add(id);
    try {
      if (row.turns) release(row);
      if (row.closing && !(await row.closing)) throw new Error("无法关闭会话，请重新打开该会话后再删除");
      if (sessions.get(id) !== row || isTeamThread(id) !== team || (team && teamWorkspaceFor(id) !== row.cwd)) {
        throw new Error("会话或工作区已变化，请刷新列表");
      }
      await promisify(execFile)(bin, ["conversations", "clean", "--yes", id], {...options, timeout:30000})
        .catch(() => { throw new Error("Antigravity 未确认删除，请检查会话是否被占用并刷新列表"); });
      // 官方命令会跳过仍被占用的会话。等旧列表读完，再独立核对，成功后才移除网页归属。
      if (listing) await listing;
      if ((await list()).has(id)) throw new Error("会话仍在 Antigravity 中，请关闭占用它的终端或应用后重试");
      sessions.delete(id);
      try { remember(row, null); }
      catch { events.notify("error", {threadId:id, message:"会话已删除，网页索引未能清理"}); }
      events.notify("thread/deleted", {threadId:id});
      return {};
    } finally { deleting.delete(id); }
  }

  async function load(row) {
    row.used = Date.now();
    if (row.closing) await row.closing;
    if (deleting.has(row.id) || sessions.get(row.id) !== row) throw new Error("会话状态已变化，请刷新列表");
    if (row.loading) return row.loading;
    if (row.turns) return;
    const cwd = workspace(row.cwd);
    row.turns = [];
    row.loading = call("session/load", {sessionId:row.id, cwd, mcpServers:[]})
      .then(() => {
        const outcomes = metadata.get(row.id)?.outcomes;
        for (const turn of row.turns) {
          turn.status = outcomes?.[turn.id] || turn.status;
          for (const item of turn.items) if (item.status === "inProgress") item.status = turn.status;
        }
      }).catch(error => { row.turns = null; throw error; })
      .finally(() => { row.loading = null; });
    return row.loading;
  }

  async function submit(row, p) {
    const sessionId = row.id;
    if (p.cwd !== row.cwd || row.live) throw new Error("工作区或会话状态已变化");
    const blocks = prompt(p.input, uploadsFor(sessionId));
    row.busy = true;
    try {
      await load(row);
      if (p.model) await call("session/set_model", {sessionId, modelId:await resolveModelId(p.model, p.effort)});
    } finally { row.busy = false; }
    row.preview ||= blocks.find(b => b.type === "text")?.text.slice(0,120) || "图片";
    const turn = events.begin(row, p.input, true);
    call("session/prompt", {sessionId, prompt:blocks}).then(({stopReason}) => {
      const status = stopReason === "end_turn" ? "completed" : stopReason === "cancelled" ? "interrupted" : "failed";
      events.finish(row, status, "Antigravity 停止原因 " + stopReason);
    }, error => events.finish(row, "failed", error.message)).then(() => {
      if (turn.status !== "completed") {
        remember(row, {outcomes:{...metadata.get(sessionId)?.outcomes, [turn.id]:turn.status}});
      }
    }).catch(() => events.notify("error", {threadId:sessionId, message:"Antigravity 会话状态未能保存"}));
    return {turn};
  }

  async function request(method, p = {}, team = false) {
    await connect();
    if (method === "model/list") return models ??= catalog().catch(error => { models = null; throw error; });
    if (method === "thread/start") {
      const cwd = workspace(p.cwd);
      const {sessionId:id} = await call("session/new", {cwd, mcpServers:[]});
      const now = Math.floor(Date.now()/1000);
      const row = {id, cwd, createdAt:now, updatedAt:now, turns:[], used:Date.now(), fresh:true};
      sessions.set(id, row);
      return {thread:summary(row)};
    }
    if (method === "thread/list") {
      await list();
      const rows = [...sessions.values()].filter(r => isTeamThread(r.id) === team &&
        !!metadata.get(r.id)?.archived === !!p.archived && (!p.cwd || r.cwd === p.cwd))
        .sort((a,b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
      return page(rows.map(row => summary(row)), p, true);
    }
    if (!sessions.has(p.threadId)) await list();
    const row = sessions.get(p.threadId);
    if (!row) throw new Error("找不到这条对话");
    if (deleting.has(row.id)) throw new Error("正在删除会话，请稍候");
    if (method === "thread/archive" || method === "thread/unarchive") {
      const archived = method === "thread/archive";
      if (archived && (row.live || row.busy)) throw new Error("请等待当前任务结束后再归档");
      remember(row, {archived});
      events.notify(archived ? "thread/archived" : "thread/unarchived", {threadId:row.id});
      return {thread:summary(row)};
    }
    // 归档预览和搜索只读取轮次。其它窗口要先恢复会话才能继续操作。
    if (metadata.get(row.id)?.archived && method !== "thread/turns/list") throw new Error("请先恢复已归档会话");
    if (method === "thread/delete") return remove(row, team);
    if (method === "thread/read" || method === "thread/resume") {
      if (p.includeTurns || method === "thread/resume") await load(row);
      return {thread:summary(row, p.includeTurns)};
    }
    if (method === "thread/turns/list") {
      await load(row);
      const result = page(row.turns, p);
      if (p.itemsView === "summary") result.data = result.data.map(t => ({...t,
        items:t.items.filter(i => i.type === "userMessage" || i.type === "agentMessage")}));
      return result;
    }
    if (method === "thread/name/set") {
      remember(row, {name:p.name});
      events.notify("thread/name/updated", {threadId:row.id, name:p.name});
      return {};
    }
    if (method === "turn/start") return submit(row, p);
    if (method === "turn/interrupt") {
      if (!row.live || row.live.id !== p.turnId) throw new Error("no active turn");
      row.stopping = true;
      write({method:"session/cancel", params:{sessionId:row.id}});
      events.cancel(row);
      return {};
    }
    throw new Error("Antigravity 不支持该操作");
  }

  const readModelQuota = createModelQuotaReader(bin, options);
  return {status, connect, request, close, latestVersion, readModelQuota, sendRaw:events.sendRaw, live(id) {
    const turn = sessions.get(id)?.live;
    return {active:!!turn, turn};
  }};
}
