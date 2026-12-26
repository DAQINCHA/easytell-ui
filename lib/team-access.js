import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { inside, isDirectory, privatePath } from "./folder-service.js";
import { createStoredPassword, isStoredPassword, storedPasswordSessionSecret, verifyStoredPassword } from "./server-security.js";

function readSettings(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`团队设置读取失败，已保留原文件，请检查 ${basename(file)}`);
  }
}

const validAgent = id => typeof id === "string" && /^[a-z][a-z0-9_-]*$/.test(id);
const validAgents = ids => Array.isArray(ids) && ids.length > 0 && ids.every(validAgent) && new Set(ids).size === ids.length;
const emptySpace = () => ({workspaces:[], defaultId:""});

function validateSpaces({workspaces}) {
  if (!Array.isArray(workspaces) || workspaces.some(entry =>
    typeof entry.name !== "string" || !entry.name || entry.id !== directoryId(entry.path))) throw new Error();
}

// Keep old files in place. Only one original team can lend its login to
// the shared endpoint. Never combine grants made under different passwords.
function load(root, file, enabled) {
  const saved = readSettings(file);
  const legacy = new Map();
  function original(id) {
    if (!legacy.has(id)) {
      const old = readSettings(join(root, id, "team-access.json")) || {...emptySpace(), enabled:false};
      validateSpaces(old);
      if (typeof old.enabled !== "boolean" || (old.enabled && (!isStoredPassword(old.password) || !old.session))) throw new Error();
      legacy.set(id, old);
    }
    return legacy.get(id);
  }
  const ids = enabled.map(engine => engine.id);
  const primary = !saved && (ids.find(id => original(id).enabled) || ids.find(id => isStoredPassword(original(id).password)) || ids[0]);
  const settings = saved ?? {revision:0, enabled:original(primary).enabled, allowed:[primary], spaces:{}};
  if (!saved && original(primary).password) settings.loginSource = primary;
  if (!Number.isSafeInteger(settings.revision) || typeof settings.enabled !== "boolean" ||
      !validAgents(settings.allowed) || !settings.spaces || typeof settings.spaces !== "object" ||
      Array.isArray(settings.spaces) || (settings.loginSource && !validAgent(settings.loginSource))) throw new Error();
  for (const id of ids) {
    if (!Object.hasOwn(settings.spaces, id)) {
      const {workspaces, defaultId} = original(id);
      settings.spaces[id] = {workspaces, defaultId};
    }
    validateSpaces(settings.spaces[id]);
  }
  const login = settings.loginSource ? original(settings.loginSource) : null;
  if (settings.enabled && (!isStoredPassword(login?.password ?? settings.password) || !(settings.session || login?.session))) {
    throw new Error();
  }
  return {settings, login};
}

function directoryId(path) {
  return createHash("sha256").update(path).digest("hex");
}

export function workspaceAvailable(entry) {
  try { return realpathSync(entry.path) === entry.path && !privatePath(entry.path) && isDirectory(entry.path); }
  catch { return false; }
}

function label(name) {
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80 || /[\r\n]/.test(name)) {
    throw new Error("工作区名称需为 1 至 80 个字符");
  }
  return name.trim();
}

export function createTeamAccess({root, enabled, admin, teamPort, listeners, listen}) {
  const file = join(root, "team-access.json");
  const adapters = new Map();
  const addresses = listeners.map(row => row.address).filter(host => !["::1","127.0.0.1","localhost"].includes(host));
  let settings, login, failure = "", changing = false, servers = [], closed = false;
  try { ({settings, login} = load(root, file, enabled)); }
  catch { failure = "无法读取团队设置，已保留原文件，团队访问未开启"; }

  const credential = data => data?.loginSource ? login?.password : data?.password;
  const matchesPassword = password => verifyStoredPassword(password, credential(settings));
  const allows = id => !!settings?.enabled && adapters.has(id) && settings.allowed.includes(id);
  const entrances = () => enabled.filter(engine => allows(engine.id))
    .map(({id, name, storagePrefix}) => ({id, name, storagePrefix}));
  const view = (data, id) => ({
    ...data?.spaces[id], enabled:!!data?.enabled && data.allowed.includes(id), session:data?.session
  });

  function status() {
    if (!settings) throw new Error(failure);
    return {
      revision:settings.revision, enabled:settings.enabled, online:servers.length > 0, error:failure,
      hasPassword:isStoredPassword(credential(settings)), port:teamPort, addresses,
      agents:enabled.map(({id, name, teamWarning}) => ({
        id, name, warning:teamWarning, allowed:settings.allowed.includes(id), defaultId:settings.spaces[id].defaultId,
        workspaces:settings.spaces[id].workspaces.map(entry => ({...entry, available:workspaceAvailable(entry)}))
      }))
    };
  }

  async function start() {
    if (closed) throw new Error("服务正在关闭");
    try {
      servers = await listen();
      if (closed) stop();
      failure = "";
    } catch {
      throw new Error("团队入口启动失败，请检查端口和监听地址");
    }
  }

  function stop() {
    for (const server of servers) {
      server.close();
      server.closeAllConnections?.();
    }
    servers = [];
  }

  function editSpace(next, {action, agentId, id, name, path}) {
    const adapter = adapters.get(agentId);
    if (!adapter) throw new Error("请选择工作区所属的 Agent");
    const space = next.spaces[agentId];
    const entry = space.workspaces.find(item => item.id === id);
    if (action === "add") {
      if (typeof path !== "string" || !path.trim()) throw new Error("请选择工作区");
      const canonical = realpathSync(adapter.workspace(path));
      if (privatePath(canonical) || inside(canonical, resolve(root))) throw new Error("不能分享此目录");
      const key = directoryId(canonical);
      if (space.workspaces.some(item => item.id === key)) throw new Error("此工作区已经添加");
      space.workspaces.push({path:canonical, id:key, name:label(name || basename(canonical) || canonical)});
      if (!space.defaultId) space.defaultId = key;
    } else if (!entry) throw new Error("工作区已移除");
    else if (action === "rename") entry.name = label(name);
    else if (action === "default") space.defaultId = id;
    else if (action === "remove") {
      space.workspaces = space.workspaces.filter(item => item !== entry);
      if (id === space.defaultId) space.defaultId = space.workspaces[0]?.id || "";
    } else throw new Error("未知团队设置");
    if (new Set(space.workspaces.map(row => row.name)).size !== space.workspaces.length) {
      throw new Error("工作区名称已被使用，请换一个名称");
    }
  }

  async function update(change) {
    const {action, password, revision, agents} = change;
    if (!settings) throw new Error(failure);
    if (changing || revision !== settings.revision) throw new Error("设置已更新，请重新打开团队管理");
    changing = true;
    const next = structuredClone(settings);
    try {
      if (action === "password" || action === "enable") {
        if (password || action === "password") {
          if (typeof password !== "string" || !password.trim() || password.length < 12 || password.length > 256) {
            throw new Error("团队密码需为 12 至 256 个字符");
          }
          if (password === admin.environmentPassword || password === admin.accessToken ||
              verifyStoredPassword(password, admin.managedPassword)) throw new Error("团队密码不能与管理员密码相同");
          delete next.loginSource;
          next.password = createStoredPassword(password);
          next.session = randomUUID();
        }
        if (action === "enable") {
          if (!isStoredPassword(credential(next))) throw new Error("请先设置团队密码");
          if (!next.allowed.some(id => adapters.has(id) && next.spaces[id].workspaces.some(workspaceAvailable))) {
            throw new Error("请先为允许访问的 Agent 添加可用工作区");
          }
          next.enabled = true;
          next.session = randomUUID();
        }
      } else if (action === "disable") {
        next.enabled = false;
        next.session = randomUUID();
      } else if (action === "agents") {
        if (!validAgents(agents) || agents.some(id => !adapters.has(id))) throw new Error("请至少选择一个可用的 Agent");
        next.allowed = agents;
      } else editSpace(next, change);
      next.revision++;
      const launch = next.enabled && next.allowed.some(id => adapters.has(id)) && !servers.length;
      if (launch) await start();
      try {
        mkdirSync(root, {recursive:true, mode:0o700});
        const tmp = file + "." + randomUUID();
        writeFileSync(tmp, JSON.stringify(next) + "\n", {mode:0o600, flag:"wx"});
        renameSync(tmp, file);
      } catch {
        if (launch) stop();
        throw new Error("无法保存团队设置");
      }
      const previous = settings;
      settings = next;
      for (const [id, adapter] of adapters) adapter.onChange(view(next, id), view(previous, id));
      if (!next.enabled) { stop(); failure = ""; }
      return status();
    } finally { changing = false; }
  }

  return {
    status, update, matchesPassword, allows, entrances,
    register(id, workspace, onChange) {
      adapters.set(id, {workspace, onChange});
      return view(settings, id);
    },
    // Preserve valid sessions at the original team address, without
    // accepting cookies signed for a second, unrelated team.
    cookieKey:() => settings?.loginSource || "shared",
    secret() {
      return settings?.enabled ? storedPasswordSessionSecret(credential(settings)) + "." + (settings.session || login?.session) : null;
    },
    resume() {
      if (entrances().length) {
        changing = true;
        start().catch(error => { failure = error.message; }).finally(() => { changing = false; });
      }
    },
    close() { closed = true; stop(); }
  };
}
