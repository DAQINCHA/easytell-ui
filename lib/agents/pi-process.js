import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { navigationExtension } from "./pi-tree.js";

// 同 Easy-Pi 的 PiBridge，每个活跃会话独立运行。目录由服务端决定。
// 查询模型和指令用 --no-session，不会在用户侧栏创建空对话。
export function openPi({ bin, env, cwd, directory, file, sessionId, selected, titleOnly = false, onEvent, onExit }) {
  const args = ["--mode", "rpc"];
  if (titleOnly) {
    args.push("--no-session", "--no-tools", "--no-extensions", "--no-context-files");
    // 只传本次启动参数，不通过 set_model / set_thinking_level 改写 Pi 的偏好。
    if (selected) {
      if (typeof selected !== "string" || selected.length > 512 || /(^|\/)-|[\s\0]/.test(selected)) {
        throw new Error("Pi 命名模型名称无效");
      }
      const slash = selected.indexOf("/");
      if (slash > 0) args.push("--provider", selected.slice(0, slash));
      args.push("--model", selected.slice(slash + 1));
    }
  } else {
    args.push("--tools", "+codemode");
    if (directory) args.push("--session-dir", directory, "--extension", navigationExtension);
    else args.push("--no-session");
    if (selected) args.push("--provider", selected.slice(0, selected.indexOf("/")), "--model", selected.slice(selected.indexOf("/") + 1));
    if (file) args.push("--session", file);
    else if (sessionId) args.push("--session-id", sessionId);
  }
  const grouped = process.platform !== "win32";
  const child = spawn(bin, args, {cwd, env, detached:grouped, windowsHide:true, stdio:["pipe","pipe","pipe"]});
  const pending = new Map();
  const ended = Promise.withResolvers();
  let seq = 0, closing = false, failed = false;
  child.stderr.resume();
  child.on("error", () => { failed = true; });
  child.stdin.on("error", () => kill("SIGTERM"));
  child.once("close", () => {
    for (const {timer, reject} of pending.values()) {
      clearTimeout(timer);
      reject(new Error(failed ? "无法启动 Pi，请检查安装路径" : "Pi 进程已退出"));
    }
    pending.clear();
    ended.resolve();
    onExit?.(closing);
  });

  const lines = createInterface({input:child.stdout, crlfDelay:Infinity});
  lines.on("line", line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.type === "response") {
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.success) item.resolve(message.data || {});
      else item.reject(new Error(message.error || "Pi 请求失败"));
    } else if (!closing) {
      try { onEvent?.(message); }
      catch { console.warn("[EasyTell UI] Pi 消息处理失败"); }
    }
  });

  function kill(signal) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (grouped && child.pid) {
      try { process.kill(-child.pid, signal); return; } catch {}
    }
    child.kill(signal);
  }
  function write(message) {
    if (closing || !child.stdin.writable) throw new Error("Pi 已断开");
    child.stdin.write(JSON.stringify(message) + "\n");
  }
  function call(type, fields = {}, timeout = 45000) {
    const id = "baton-" + ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Pi 请求超时 " + type));
      }, timeout);
      pending.set(id, {resolve, reject, timer});
      try { write({...fields, type, id}); }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
    });
  }
  function respond(id, payload) {
    // Pi 不会对 extension_ui_response 再发一条应答。
    write({type:"extension_ui_response", id, ...payload});
  }
  async function close() {
    if (closing) return ended.promise;
    closing = true;
    child.stdin.end();
    const soft = setTimeout(() => kill("SIGTERM"), 1200);
    const hard = setTimeout(() => kill("SIGKILL"), 3200);
    await ended.promise;
    clearTimeout(soft);
    clearTimeout(hard);
  }
  return {call, respond, close};
}
