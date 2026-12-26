import { createServer } from "node:http";
import { resolve } from "node:path";
import { createApplication } from "./lib/application.js";
import { createActivityFeed } from "./lib/agent-activity.js";
import { engines, selectEngines } from "./lib/agents/registry.js";
import { createAdminLogin } from "./lib/password-store.js";
import { createTemplateStore } from "./lib/library.js";
import { networkListeners } from "./lib/server-security.js";

const enabled = selectEngines(process.env.BATON_AGENT || "both");
const port = Number(process.env.BATON_PORT || process.env.PORT ||
  process.env["BATON_" + enabled[0].id.toUpperCase() + "_PORT"] || 8911);
const used = new Set();
const root = resolve(process.env.BATON_DATA_DIR || resolve(import.meta.dirname, "data"));
const listeners = networkListeners(process.env.BATON_LISTEN, process.env.BATON_HOST || "127.0.0.1");
function reserve(value) {
  if (!Number.isInteger(value) || value < 1 || value > 65535 || used.has(value)) {
    throw new Error("管理员和团队端口必须有效且互不重复");
  }
  used.add(value);
  return value;
}
reserve(port);
for (const engine of enabled) {
  const configured = process.env["BATON_" + engine.id.toUpperCase() + "_TEAM_PORT"];
  engine.teamPort = reserve(Number(configured || (enabled.length === 1 ? port + 1 : engine.teamPort)));
}

const apps = new Map();
const activityFeed = enabled.length > 1 ? createActivityFeed() : null;
// 不允许从另一个 Agent 的普通文件接口绕过生成图的会话归属检查。
const reservedRoots = engines.flatMap(engine => engine.protectedRoots?.() || []);
const protectedRoots = () => [...reservedRoots, ...[...apps.values()].flatMap(app => app.protectedRoots())];
const admin = createAdminLogin(root, enabled);
const templates = createTemplateStore(root, engines);
const entrances = [];
let servers = [];
let closing = false;

// The agent belongs to this request, never to a shared login or a server-wide
// selection. Open tabs, running turns and event streams can use different agents.
async function listen(number, teamId = null) {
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
    if (ids.length > 1 || (teamId && ids.length && ids[0] !== teamId)) return reject(400, "无效的 Agent");
    const app = apps.get(teamId ?? ids[0] ?? enabled[0].id);
    if (!app) return reject(404, "未启用此 Agent");
    req.team = Boolean(teamId);
    req.agent = teamId || "admin";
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
      console.log(`Easy Baton${teamId ? " " + teamId + " team" : ""} listening on http://${address}:${number}`);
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
  await Promise.allSettled([...apps.values()].map(app => app.close()));
  process.exitCode = code;
}
try {
  for (const engine of enabled) {
    const app = createApplication({
      engine, entrances, activityFeed, appRoot:import.meta.dirname, dataDir:resolve(root, engine.id),
      admin, templates, port, listeners, protectedRoots, listenTeam:number => listen(number, engine.id),
    });
    apps.set(engine.id, app);
    entrances.push(app.entrance);
  }
  servers = await listen(port);
  for (const app of apps.values()) app.resumeTeam();
  process.once("SIGINT", () => shutdown());
  process.once("SIGTERM", () => shutdown());
} catch (error) {
  console.error("Easy Baton 启动失败", error.code || error.message);
  await shutdown(1);
}
