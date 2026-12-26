import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { setting } from "./environment.js";

// 旧安装留下的数据和保护规则不随模块的启用、加载或撤销登记而改变。
export const legacyAgentIds = Object.freeze(["codex", "pi"]);
export const codexHome = (env = process.env) => resolve(env.CODEX_HOME || join(env.HOME || process.cwd(), ".codex"));
export const generatedDirectory = home => join(home, "generated_images");
function piHome(env) {
  const home = env.HOME || homedir();
  return resolve((env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent")).replace(/^~(?=\/|$)/, () => home));
}

export function piSessionRoot(env = process.env) {
  const dir = env.PI_CODING_AGENT_SESSION_DIR;
  return dir ? resolve(dir.replace(/^~(?=\/|$)/, () => env.HOME || homedir())) : join(piHome(env), "sessions");
}

export const reservedRoots = () => [codexHome(), piHome(process.env), piSessionRoot()];

// 兼容旧版多入口共用的团队端口，以及早期独立网页的密码变量。
export function legacyTeamPort(enabled) {
  const prefix = enabled.length === 1 ? enabled[0].id.toUpperCase() : "CODEX";
  return setting(prefix + "_TEAM_PORT");
}

export function childEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith("EASYTELL_") && !key.startsWith("BATON_") && !key.startsWith("CODEX_WEBUI_") && key !== "PI_PASSWORD"));
}
