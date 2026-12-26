import { createServer } from "node:http";
import { resolve } from "node:path";
import { createApplication } from "./lib/application.js";
import { createActivityFeed } from "./lib/connection/agent-activity.js";
import { loadEngine, selectEngines } from "./lib/agents/registry.js";
import { legacyTeamPort, reservedRoots } from "./lib/config/agent-compatibility.js";
import { createAdminLogin } from "./lib/security/password-store.js";
import { createTeamAccess } from "./lib/team/access.js";
import { createTemplateStore } from "./lib/threads/library.js";
import { networkListeners } from "./lib/security/server-security.js";
import { setting } from "./lib/config/environment.js";

const enabled = selectEngines(setting("AGENT") ?? "both");
const primary = enabled[0].id.toUpperCase();
const port = Number(setting("PORT") || process.env.PORT || setting(primary + "_PORT") || 8899);
const teamPort = Number(setting("TEAM_PORT") || legacyTeamPort(enabled) || (enabled.length === 1 ? port + 1 : 8900));
const root = resolve(setting("DATA_DIR") || resolve(import.meta.dirname, "data"));
const listeners = networkListeners(setting("LISTEN"), setting("HOST") || "127.0.0.1");
if (port === teamPort || [port, teamPort].some(n => !Number.isInteger(n) || n < 1 || n > 65535)) {
  throw new Error("管理员和团队端口必须有效且互不重复");
}

const apps = new Map();
const failures = new Map();
const activityFeed = enabled.length > 1 ? createActivityFeed() : null;
// 不允许从另一个 Agent 的普通文件接口绕过生成图的会话归属检查。
const protectedRoots = () => [...reservedRoots(), ...[...apps.values()].flatMap(app => app.protectedRoots())];
const admin = createAdminLogin(root);
const teamAccess = createTeamAccess({root, enabled, admin, teamPort, listeners, listen:() => listen(teamPort, true)});
const templates = createTemplateStore(root);
const entrances = [];
let servers = [];
let closing = false;

// The agent belongs to this request, never to a shared login or a server-wide
// selection. Open tabs, running turns and event streams can use different agents.
async function listen(number, team = false) {
  const sockets = listeners.map(({address, sources}) => createServer((req, res) => {
    function reject(status, error) {
      res.writeHead(status, {"content-type":"application/json; charset=utf-8", "cache-control":"no-store"});
      res.end(JSON.stringify({error}));
    }
    if (sources && !sources.check(req.socket.remoteAddress)) return reject(403, "Network not allowed");
    if (sources && address !== "127.0.0.1" &&
        req.headers.host !== address && req.headers.host !== address + ":" + req.socket.localPort) {
      return reject(403, "Unexpected host");
    }
    let url;
    try { url = new URL(req.url || "/", "http://localhost"); }
    catch { return reject(400, "Invalid request URL"); }
    const ids = url.searchParams.getAll("agent");
    if (ids.length > 1 || url.searchParams.getAll("workspace").length > 1) return reject(400, "无效的入口参数");
    const selected = ids[0] ?? (team ? teamAccess.entrances()[0]?.id : entrances[0].id);
    if (failures.has(selected) && (!team || teamAccess.granted(selected))) {
      return reject(503, failures.get(selected));
    }
    if (team && !teamAccess.allows(selected)) {
      // A bookmark or a reconnect can outlive a grant. Never route an API
      // request intended for one Agent to a different Agent.
      if (selected && ["/", "/index.html"].includes(url.pathname) && teamAccess.entrances().length) {
        res.writeHead(302, {location:"/", "cache-control":"no-store"});
        return res.end();
      }
      return reject(403, "该 Agent 未开放团队访问");
    }
    const app = apps.get(selected);
    if (!app) return reject(404, "未启用此 Agent");
    req.team = team;
    req.agent = team ? teamAccess.cookieKey() : "admin";
    app.handleHttp(req, res, url).catch(() => {
      if (res.headersSent) res.destroy();
      else reject(500, "WebUI request failed");
    });
  }));
  const results = await Promise.allSettled(sockets.map((server, i) => new Promise((resolve, reject) => {
    const {address} = listeners[i];
    server.once("error", reject);
    server.listen(number, address, () => {
      server.off("error", reject);
      console.log(`EasyTell UI${team ? " team" : ""} listening on http://${address}:${number}`);
      resolve();
    });
  })));
  const failed = results.find(row => row.status === "rejected");
  if (failed) {
    for (const server of sockets) if (server.listening) { server.close(); server.closeAllConnections(); }
    throw failed.reason;
  }
  return sockets;
}

async function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  const timeout = setTimeout(() => process.exit(1), 6500);
  timeout.unref();
  for (const server of servers) { server.close(); server.closeAllConnections(); }
  teamAccess.close();
  await Promise.allSettled([...apps.values()].map(app => app.close()));
  process.exitCode = code;
}
try {
  for (const entry of enabled) {
    let engine;
    try {
      engine = await loadEngine(entry);
      const app = createApplication({
        engine, entrances, activityFeed, appRoot:import.meta.dirname, dataDir:resolve(root, engine.id),
        admin, templates, listeners, protectedRoots, teamAccess,
      });
      apps.set(engine.id, app);
      entrances.push(app.entrance);
    } catch (error) {
      const reason = entry.name + (engine ? " 初始化失败" : " 模块加载失败");
      failures.set(entry.id, reason);
      // 原始异常可能包含本机路径或会话库内容。
      console.error("[easytell-ui]", reason, error?.code || error?.name || "");
    }
  }
  if (!apps.size) throw new Error("所有已启用的 Agent 均不可用");
  servers = await listen(port);
  teamAccess.resume();
  process.once("SIGINT", () => shutdown());
  process.once("SIGTERM", () => shutdown());
} catch (error) {
  console.error("EasyTell UI 启动失败", error.code || error.message);
  await shutdown(1);
}
