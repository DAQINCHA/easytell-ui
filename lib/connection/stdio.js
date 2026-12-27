import { spawn } from "node:child_process";

// 每个连接单独记录请求。回复、写入失败、超时和进程退出只结算一次。
export function pendingRequests(write) {
  const pending = new Map();

  function take(id) {
    const job = pending.get(id);
    if (job) {
      pending.delete(id);
      clearTimeout(job.timer);
    }
    return job;
  }

  function send(message, timeout, timeoutMessage) {
    const {id} = message;
    const job = Promise.withResolvers();
    if (timeout !== null) {
      job.timer = setTimeout(() => {
        pending.delete(id);
        job.reject(new Error(timeoutMessage));
      }, timeout);
    }
    pending.set(id, job);
    try { write(message); }
    catch (error) { take(id)?.reject(error); }
    return job.promise;
  }

  function disconnect(reason) {
    for (const id of pending.keys()) take(id).reject(new Error(reason));
  }

  return {send, take, disconnect};
}

// 独立进程组退出时连同它拉起的子进程一起结束。Windows 只发给当前进程。
export function signalGroup(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== "win32" && child.pid) {
    try { process.kill(-child.pid, signal); return; } catch {}
  }
  child.kill(signal);
}

export function spawnGroup(bin, args, options, onClose) {
  const child = spawn(bin, args, {...options, windowsHide:true, detached:process.platform !== "win32"});
  let failed = false;
  child.stderr.resume();
  child.on("error", () => { failed = true; });
  child.stdin.on("error", () => signalGroup(child, "SIGTERM"));
  child.once("close", () => onClose(failed));
  return child;
}
