import { homedir } from "node:os";
import { join, resolve } from "node:path";

// 配置值只能选编号，不能拼接模块路径，也不能决定登录身份。
export const engines = [
  {id:"codex", name:"Codex", storagePrefix:"", load:async () => (await import("./codex/index.js")).codexEngine},
  {id:"pi", name:"Pi", load:async () => (await import("./pi/index.js")).piEngine},
  {id:"agy", name:"Antigravity", load:async () => (await import("./agy/index.js")).agyEngine},
];

// 下面是长期保留的数据声明。撤下入口只改 engines，不能连同这部分一起删。
// both 的顺序也用于旧登录、模板、团队设置和多入口的默认端口。
export const legacyAgentIds = Object.freeze(["codex", "pi"]);
export const legacyRetryField = "piRetry";

export function codexHome(env = process.env) {
  return resolve(env.CODEX_HOME || join(env.HOME || process.cwd(), ".codex"));
}

function piHome(env) {
  const home = env.HOME || homedir();
  return resolve((env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent")).replace(/^~(?=\/|$)/, () => home));
}

export function piSessionRoot(env = process.env) {
  const dir = env.PI_CODING_AGENT_SESSION_DIR;
  return dir ? resolve(dir.replace(/^~(?=\/|$)/, () => env.HOME || homedir())) : join(piHome(env), "sessions");
}

// 不导入运行模块。备份工具、其他入口和已停用的入口共用同一份保护范围。
export const agentData = {
  codex:{
    privateNames:[".codex"],
    privateEnv:/^CODEX_WEBUI_/,
    reservedRoots:env => [codexHome(env)],
    nativeSessions:env => [join(codexHome(env), "sessions"), join(codexHome(env), "archived_sessions")],
  },
  pi:{
    privateNames:[".pi", ".easy-pi"],
    privateEnv:/^PI_PASSWORD$/,
    reservedRoots:env => [piHome(env), piSessionRoot(env)],
    nativeSessions:env => [piSessionRoot(env)],
    webData:{
      index:file => /^.+\.json$/.test(file) && "sessionIndex",
      sessions:file => /^.+\.jsonl$/.test(file) && "localSession",
    },
  },
  agy:{
    privateNames:[".gemini"],
    webData:{"webui-sessions.json":"sessionIndex"},
  },
};

export function selectEngines(choice = "both") {
  const ids = new Set(), prefixes = new Set();
  for (const engine of engines) {
    const {id, name, load} = engine;
    if (typeof id !== "string" || !/^[a-z][a-z0-9_-]*$/.test(id) || ["both", "admin"].includes(id) || ids.has(id) ||
        typeof name !== "string" || !name.trim() || /[<>&"']/.test(name) || typeof load !== "function") {
      throw new Error("Agent 登记信息无效或重复");
    }
    const prefix = engine.storagePrefix ?? id + ":";
    if (typeof prefix !== "string" || prefixes.has(prefix)) throw new Error("Agent 的浏览器存储前缀无效或重复");
    prefixes.add(prefix);
    ids.add(id);
  }
  const selected = choice.trim() === "both" ? legacyAgentIds : choice.split(",").map(id => id.trim());
  if (new Set(selected).size !== selected.length || selected.some(id => !ids.has(id))) {
    throw new Error("EASYTELL_AGENT 含未知、空白或重复项。可选 both 或用逗号分隔以下编号：" + [...ids].join("、"));
  }
  return selected.map(id => {
    const agent = engines.find(row => row.id === id);
    return {...agent, storagePrefix:agent.storagePrefix ?? id + ":"};
  });
}

export async function loadEngine({id, name, storagePrefix, load}) {
  if (!Object.hasOwn(agentData, id)) throw new Error(name + " 缺少数据保护与备份声明");
  const implementation = await load();
  if (typeof implementation?.create !== "function") throw new Error(name + " 缺少创建方法");
  return {...implementation, id, name, storagePrefix};
}
