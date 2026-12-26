import { execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { resolveSafeRegularFile } from "../../security/server-security.js";
import { setting } from "../../config/environment.js";
import { codexHome, generatedDirectory } from "../../config/agent-compatibility.js";
import { LiveSessionStore } from "./live-session-service.js";
import { createAccountIdentityLoader, fetchProfileAvatar, resolveAccountIdentity, toPublicAccountIdentity } from "./profile-service.js";
import { createSidebarProjects } from "./sidebar-projects.js";
import { createSideChats } from "./side-chat.js";
import { createThreadTitles } from "./thread-titles.js";
import { createUsageReader } from "./usage.js";
import { createGeneratedImages } from "./generated-images.js";
import { createReview } from "./review.js";

export const codexEngine = {
  capabilities:{
    permissions:true, account:true, plan:true, sideChat:true, review:true,
    regenerateTitle:true, deleteThread:true, fork:true, subagents:true, generatedImages:true,
    skills:true, compact:true, queue:true, steer:true, export:true, archive:true,
  },
  teamWarning:"请只向你信任的团队成员开放访问。他们共用你的 Codex 登录和额度，可以查看和使用你的全部任务模板。选择完全访问权限后，他们还能操作工作区以外的文件。",
  // 子任务也有独立会话，只有可确认来源的主会话才发桌面通知。
  isMainThread:thread => thread.ephemeral === false && !thread.sideTask && !thread.parentThreadId &&
    !thread.attachedToThreadId && thread.threadSource !== "subagent" && !thread.source?.subAgent &&
    ["cli", "vscode", "appServer", "exec"].includes(thread.source),
  create:createCodexAgent,
};

// Keep the full account and upstream avatar URL local to this adapter.
function createAccount(request) {
  const loader = createAccountIdentityLoader(async refreshToken => {
    const response = await request("account/read", {refreshToken});
    return resolveAccountIdentity(response);
  });
  async function get({remote, team, refresh}) {
    if (team) {
      const {account} = await request("account/read", {refreshToken:false}).catch(() => ({}));
      return {type:account?.type ?? "unknown", remote:true};
    }
    return toPublicAccountIdentity(await loader.get(!remote && refresh), {remote});
  }
  async function avatar({remote, refresh}) {
    const {imageUrl} = await loader.get(!remote && refresh);
    return imageUrl ? fetchProfileAvatar(imageUrl) : null;
  }
  async function fallback({remote}) {
    const identity = await resolveAccountIdentity({account:null, requiresOpenaiAuth:true});
    return toPublicAccountIdentity(identity, {remote});
  }
  return {get, avatar, fallback, invalidate:loader.invalidate};
}

// Codex multiplexes conversations through a single app-server. Only boot it
// after a logged-in page subscribes, never on a health or static file request.
export function createCodexAgent({ defaultCwd, workspace, onMessage, onStatus, onDisconnect, env }) {
  const bin = setting("CODEX_BIN") || "codex";
  let child, ready, restart, closed = false, nextId = 0;
  const pending = new Map();
  const status = { status: "connecting", cliVersion: "" };
  let home = codexHome(env);
  const sessionsRoot = () => join(home, "sessions");
  const generatedRoot = () => generatedDirectory(home);
  const generatedImages = createGeneratedImages(generatedRoot, env.HOME || process.cwd());
  const review = createReview();
  const liveSessions = new LiveSessionStore();
  const projects = createSidebarProjects(request);
  const group = threads => projects.group(threads, home);
  const account = createAccount(request);
  const usageReader = createUsageReader(request, sessionsRoot);
  const threadTitles = createThreadTitles({request, sendRaw});
  const sideChats = createSideChats({request, sendRaw, workspace});

  async function live(threadId) {
    if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
    if (!liveSessions.pathFor(threadId)) await request("thread/read", {threadId, includeTurns:false});
    const path = liveSessions.pathFor(threadId);
    if (!path) return {active:false, turn:null, lastEventAt:null};
    const root = sessionsRoot();
    const rel = relative(root, resolve(path));
    const safePath = rel && !rel.startsWith("..") ? resolveSafeRegularFile(root, rel) : null;
    if (!safePath) throw new Error("Thread rollout is outside the Codex sessions directory");
    return liveSessions.read(safePath);
  }

  function notifyStatus() {
    projects.invalidate();
    onStatus();
  }

  function sendRaw(message) {
    if (!child?.stdin.writable || closed) throw new Error("Codex 未连接");
    child.stdin.write(JSON.stringify(message) + "\n");
  }

  function call(method, params) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Codex 请求超时 " + method));
      }, 30000);
      pending.set(id, {resolve, reject, timer});
      try { sendRaw({id, method, params}); }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
    });
  }

  function receive(message) {
    const item = pending.get(message.id);
    if (item && ("result" in message || "error" in message)) {
      clearTimeout(item.timer);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message || "Codex 请求失败"));
      else item.resolve(message.result);
    } else if (message.method) {
      if (message.id === undefined) {
        const {method, params} = message;
        if (method === "thread/archived" || method === "thread/deleted") liveSessions.forgetThread(params?.threadId);
        if (method === "project/changed" || method === "thread/project/updated") projects.invalidate();
        if (method === "account/updated") {
          account.invalidate();
          usageReader.invalidate();
        }
        if (method === "account/rateLimits/updated") {
          const limitId = params?.rateLimits?.limitId;
          if (limitId && limitId !== "codex") return;
          usageReader.update(params?.rateLimits);
        }
      }
      onMessage(message);
    }
  }

  function kill(signal) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform !== "win32" && child.pid) {
      try { process.kill(-child.pid, signal); return; } catch {}
    }
    child.kill(signal);
  }

  function connect() {
    if (closed || child) return;
    clearTimeout(restart);
    if (status.status === "disconnected") {
      status.status = "connecting";
      delete status.error;
      notifyStatus();
    }
    const options = {cwd:defaultCwd, env, windowsHide:true};
    // Drop the native writer as soon as the last subscription is released.
    // This applies to our app-server only, never to the user's CLI settings.
    const proc = spawn(bin, ["app-server", "--stdio", "-c", "thread_unload_delay_secs=0"], {
      ...options, stdio:["pipe","pipe","pipe"], detached:process.platform !== "win32",
    });
    child = proc;
    let buffer = "", failed = false;
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        try { receive(JSON.parse(line)); }
        catch { console.error("[EasyTell UI] 无法处理 Codex 消息"); }
      }
    });
    proc.stderr.resume();
    proc.on("error", () => { failed = true; });
    proc.stdin.on("error", () => kill("SIGTERM"));
    proc.once("close", () => {
      child = null;
      status.status = "disconnected";
      status.cliVersion = "";
      status.error = failed ? "无法启动 Codex，请检查安装路径" : "Codex 已断开，正在重连";
      for (const item of pending.values()) {
        clearTimeout(item.timer);
        item.reject(new Error(failed ? status.error : "Codex 已断开"));
      }
      pending.clear();
      liveSessions.clear();
      account.invalidate();
      onDisconnect();
      if (!closed) {
        notifyStatus();
        restart = setTimeout(connect, failed ? 30000 : 3000);
        restart.unref();
      }
    });
    ready = call("initialize", {
      clientInfo:{name:"easytell-ui", title:"EasyTell UI", version:"0.1.0"},
      capabilities:{experimentalApi:true},
    }).then(info => {
      sendRaw({method:"initialized", params:{}});
      status.status = "connected";
      delete status.error;
      if (info?.codexHome) home = resolve(info.codexHome);
      notifyStatus();
    });
    ready.catch(() => { if (child === proc) kill("SIGTERM"); });
    execFile(bin, ["--version"], {...options, timeout:5000}, (error, stdout) => {
      if (error || child !== proc) return;
      status.cliVersion = stdout.match(/\d+\.\d+\.\d+(?:[-+][\w.+-]+)?/)?.[0] || "";
      if (status.status === "connected") notifyStatus();
    });
  }

  async function request(method, params = {}) {
    if (closed) throw new Error("服务正在关闭");
    connect();
    await ready;
    // Enforce read-only plans at the last boundary, also for queued turns.
    if (method === "turn/start" && params.collaborationMode?.mode === "plan") {
      params = {...params, permissions:null, approvalPolicy:"never", approvalsReviewer:null,
        sandboxPolicy:{type:"readOnly", networkAccess:false}};
    }
    const result = await call(method, method === "model/list" ? {limit:200} : params);
    if (method === "thread/list" && !params.archived && Array.isArray(result?.data)) {
      for (const thread of result.data) liveSessions.rememberThread(thread);
    } else if (method === "thread/delete" || method === "thread/archive") {
      liveSessions.forgetThread(params.threadId);
    } else if (result?.thread && !result.thread.ephemeral) {
      liveSessions.rememberThread(result.thread);
    }
    return result;
  }

  async function close() {
    closed = true;
    clearTimeout(restart);
    if (!child) return;
    const stopped = new Promise(resolve => child.once("close", resolve));
    kill("SIGTERM");
    const timer = setTimeout(() => kill("SIGKILL"), 3500);
    await stopped;
    clearTimeout(timer);
  }

  // A subscribed, idle Codex thread still holds the CLI's exclusive writer.
  function releaseThread(threadId) {
    return call("thread/unsubscribe", {threadId});
  }

  async function latestVersion() {
    // 读取当前 App Server 使用的 Codex 主目录，不额外发起联网查询。
    const info = JSON.parse(await readFile(join(home, "version.json"), "utf8"));
    return info.latest_version;
  }

  return {
    status, connect, close, request, sendRaw, releaseThread, latestVersion,
    live, group, generatedRoot, generatedImages, review, account, usageReader, threadTitles, sideChats,
  };
}
