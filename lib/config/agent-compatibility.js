import { agentData, legacyAgentIds } from "../agents/registry.js";
import { setting } from "./environment.js";

const policies = Object.values(agentData);
const privateNames = new Set(policies.flatMap(rule => rule.privateNames ?? []));
export const privateAgentDirectory = name => privateNames.has(name.toLowerCase());
export const reservedRoots = () => policies.flatMap(rule => rule.reservedRoots?.(process.env) ?? []);

// 兼容旧版多入口共用的团队端口，以及早期独立网页的密码变量。
export function legacyTeamPort(enabled) {
  const id = enabled.length === 1 ? enabled[0].id : legacyAgentIds[0];
  return setting(id.toUpperCase() + "_TEAM_PORT");
}

export function childEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith("EASYTELL_") && !key.startsWith("BATON_") && !policies.some(rule => rule.privateEnv?.test(key))));
}
