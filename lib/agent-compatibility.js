import { join, resolve } from "node:path";
import { setting } from "./environment.js";

// 旧安装留下的数据和保护规则不随模块的启用、加载或撤销登记而改变。
export const legacyTemplateIds = ["codex", "pi"];
export const codexHome = (env = process.env) => resolve(env.CODEX_HOME || join(env.HOME || process.cwd(), ".codex"));
export const generatedDirectory = home => join(home, "generated_images");
export const reservedRoots = () => [generatedDirectory(codexHome())];

// 兼容旧版多入口共用的团队端口，以及早期独立网页的密码变量。
export function legacyTeamPort(enabled) {
  const prefix = enabled.length === 1 ? enabled[0].id.toUpperCase() : "CODEX";
  return setting(prefix + "_TEAM_PORT");
}

export function childEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith("EASYTELL_") && !key.startsWith("BATON_") && !key.startsWith("CODEX_WEBUI_") && key !== "PI_PASSWORD"));
}
