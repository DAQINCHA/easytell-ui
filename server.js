import { resolve } from "node:path";
import { createApplication } from "./lib/application.js";
import { createCodexAgent } from "./lib/agents/codex.js";
import { createPiAgent } from "./lib/agents/pi.js";

const engines = [
  { id: "codex", name: "Codex", create: createCodexAgent, port: 8911 },
  { id: "pi", name: "Pi", create: createPiAgent, port: 8913 },
];
const choice = process.env.BATON_AGENT || "both";
const enabled = engines.filter(agent => choice === "both" || agent.id === choice);
if (!enabled.length) throw new Error("BATON_AGENT 可选 both、codex 或 pi");
const used = new Set();
const root = resolve(process.env.BATON_DATA_DIR || resolve(import.meta.dirname, "data"));
for (const engine of enabled) {
  const prefix = "BATON_" + engine.id.toUpperCase();
  engine.port = Number(process.env[prefix + "_PORT"] || (enabled.length === 1 && process.env.PORT) || engine.port);
  engine.teamPort = Number(process.env[prefix + "_TEAM_PORT"] || engine.port + 1);
  for (const port of [engine.port, engine.teamPort]) {
    if (!Number.isInteger(port) || port < 1 || port > 65535 || used.has(port)) {
      throw new Error("管理员和团队端口必须有效且互不重复");
    }
    used.add(port);
  }
}

const apps = [];
let closing = false;
async function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  const timeout = setTimeout(() => process.exit(1), 6500);
  timeout.unref();
  await Promise.allSettled(apps.map(app => app.close()));
  process.exitCode = code;
}
try {
  const entrances = enabled.map(({ id, name, port }) => ({ id, name, port }));
  for (const engine of enabled) {
    apps.push(await createApplication({
      engine, entrances, appRoot: import.meta.dirname, dataDir: resolve(root, engine.id),
    }));
  }
  process.once("SIGINT", () => shutdown());
  process.once("SIGTERM", () => shutdown());
} catch (error) {
  console.error("Easy Baton 启动失败", error.code || error.message);
  await shutdown(1);
}
