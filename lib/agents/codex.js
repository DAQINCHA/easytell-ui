import { execFile, spawn } from "node:child_process";

// Codex multiplexes conversations through a single app-server. Only boot it
// after a logged-in page subscribes, never on a health or static file request.
export function createCodexAgent({ defaultCwd, onMessage, onStatus, onDisconnect, env }) {
  const bin = process.env.BATON_CODEX_BIN || "codex";
  const capabilities = {
    permissions: true, account: true, plan: true, sideChat: true, review: true,
    regenerateTitle: true, deleteThread: true, fork: true, subagents: true,
  };
  let child, ready, restart, closed = false, nextId = 0;
  const pending = new Map();
  const status = { status: "connecting", cliVersion: "" };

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
    } else if (message.method) onMessage(message);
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
        catch { console.error("[Easy Baton] 无法处理 Codex 消息"); }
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
        item.reject(new Error("Codex 已断开"));
      }
      pending.clear();
      onDisconnect();
      if (!closed) {
        onStatus();
        restart = setTimeout(connect, failed ? 30000 : 3000);
        restart.unref();
      }
    });
    ready = call("initialize", {
      clientInfo:{name:"easy-baton", title:"Easy Baton", version:"0.1.0"},
      capabilities:{experimentalApi:true},
    }).then(info => {
      sendRaw({method:"initialized", params:{}});
      status.status = "connected";
      delete status.error;
      onStatus(info?.codexHome);
    });
    ready.catch(() => { if (child === proc) kill("SIGTERM"); });
    execFile(bin, ["--version"], {...options, timeout:5000}, (error, stdout) => {
      if (error || child !== proc) return;
      status.cliVersion = stdout.match(/\d+\.\d+\.\d+(?:[-+][\w.+-]+)?/)?.[0] || "";
      if (status.status === "connected") onStatus();
    });
  }

  async function request(method, params = {}) {
    if (closed) throw new Error("服务正在关闭");
    connect();
    await ready;
    return call(method, params);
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

  return { capabilities, status, connect, close, request, sendRaw, releaseThread };
}
