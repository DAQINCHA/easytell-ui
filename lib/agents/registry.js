// 顺序决定默认入口及旧版管理员凭据的查找顺序。配置值只能选编号，不能拼接模块路径。
export const engines = [
  {id:"codex", name:"Codex", storagePrefix:"", load:async () => (await import("./codex.js")).codexEngine},
  {id:"pi", name:"Pi", load:async () => (await import("./pi.js")).piEngine},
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
  const enabled = engines.filter(agent => choice === "both" || agent.id === choice);
  if (!enabled.length) throw new Error("EASYTELL_AGENT 可选 " + ["both", ...ids].join("、"));
  return enabled.map(agent => ({...agent, storagePrefix:agent.storagePrefix ?? agent.id + ":"}));
}

export async function loadEngine({id, name, storagePrefix, load}) {
  const implementation = await load();
  if (typeof implementation?.create !== "function") throw new Error(name + " 缺少创建方法");
  return {...implementation, id, name, storagePrefix};
}
