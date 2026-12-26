import { legacyAgentIds } from "../config/agent-compatibility.js";

// 配置值只能选编号，不能拼接模块路径，也不能决定登录身份。
export const engines = [
  {id:"codex", name:"Codex", storagePrefix:"", load:async () => (await import("./codex/index.js")).codexEngine},
  {id:"pi", name:"Pi", load:async () => (await import("./pi/index.js")).piEngine},
  {id:"agy", name:"Antigravity", load:async () => (await import("./agy/index.js")).agyEngine},
];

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
  const implementation = await load();
  if (typeof implementation?.create !== "function") throw new Error(name + " 缺少创建方法");
  return {...implementation, id, name, storagePrefix};
}
