import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { legacyAgentIds } from "../config/agent-compatibility.js";
import { inside, isDirectory, privatePath } from "../workspace/folder-service.js";
import { createStoredPassword, isStoredPassword, storedPasswordSessionSecret, verifyStoredPassword } from "../security/server-security.js";

function readSettings(file) {
  const info = lstatSync(file, {throwIfNoEntry:false});
  if (!info) return null;
  if (!info.isFile()) throw new Error();
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
  return data;
}

const validAgent = id => typeof id === "string" && /^[a-z][a-z0-9_-]*$/.test(id);
const validAgents = ids => Array.isArray(ids) && ids.every(validAgent) && new Set(ids).size === ids.length;
const validSession = session => typeof session === "string" && session.length > 0;
const emptySpace = () => ({workspaces:[], defaultId:""});

function validateSpaces({workspaces, defaultId}) {
  if (!Array.isArray(workspaces) || workspaces.some(entry =>
    typeof entry.name !== "string" || !entry.name || typeof entry.path !== "string" || !entry.path ||
    entry.id !== directoryId(entry.path)) ||
    new Set(workspaces.map(entry => entry.id)).size !== workspaces.length ||
    (defaultId !== undefined && defaultId !== "" && !workspaces.some(entry => entry.id === defaultId))) throw new Error();
}

// Older shared logins stored one list per Agent. Only merge the directories
// already shared with this team, keeping the original IDs and default.
function mergeSpaces(settings, original) {
  const names = new Set(), rows = new Map();
  let defaultId;
  for (const id of settings.allowed) {
    const group = Object.hasOwn(settings.spaces, id) ? settings.spaces[id] : original(id);
    validateSpaces(group);
    if (!defaultId && group.workspaces.some(w => w.id === group.defaultId)) defaultId = group.defaultId;
    for (const entry of group.workspaces) {
      if (rows.has(entry.id)) continue;
      let name = entry.name;
      for (let n = 2; names.has(name); n++) {
        const suffix = ' (' + n + ')';
        name = entry.name.slice(0, 80 - suffix.length) + suffix;
      }
      names.add(name);
      rows.set(entry.id, {...entry, name});
    }
  }
  settings.workspaces = [...rows.values()];
  settings.defaultId = defaultId || settings.workspaces[0]?.id || "";
  delete settings.spaces;
}

// 共享设置只认显式保存的登录来源。没有共享设置时才查旧安装，
// 有多套团队资料时不能按当前启用项或登记顺序猜测归属。
function readTeam(root, initialAgent) {
  const saved = readSettings(join(root, "team-access.json"));
  const legacy = new Map();
  function original(id) {
    if (!legacy.has(id)) {
      if (!legacyAgentIds.includes(id)) throw new Error();
      const dir = join(root, id);
      if (lstatSync(dir, {throwIfNoEntry:false})?.isSymbolicLink()) throw new Error();
      const old = readSettings(join(dir, "team-access.json")) ?? {...emptySpace(), enabled:false};
      validateSpaces(old);
      if (typeof old.enabled !== "boolean" || old.loginSource !== undefined ||
          ((old.enabled || old.password !== undefined) && (!isStoredPassword(old.password) || !validSession(old.session)))) {
        throw new Error();
      }
      legacy.set(id, old);
    }
    return legacy.get(id);
  }
  if (!saved) {
    const sources = legacyAgentIds.filter(id => {
      const old = original(id);
      return old.password || old.workspaces.length;
    });
    if (sources.length > 1) throw new Error();
    const [source] = sources;
    const login = source ? original(source) : null;
    const selected = source ?? initialAgent;
    const settings = {
      revision:0, enabled:login?.enabled ?? false, allowed:selected ? [selected] : [],
      workspaces:login?.workspaces ?? [], defaultId:login?.defaultId ?? ""
    };
    if (login?.password) settings.loginSource = source;
    return {settings, login};
  }
  if (!Number.isSafeInteger(saved.revision) || typeof saved.enabled !== "boolean" ||
      !validAgents(saved.allowed) || (saved.enabled && !saved.allowed.length) ||
      (saved.session !== undefined && !validSession(saved.session))) throw new Error();
  if (!Object.hasOwn(saved, "workspaces") && saved.spaces && typeof saved.spaces === "object" &&
      !Array.isArray(saved.spaces)) mergeSpaces(saved, original);
  validateSpaces(saved);
  let login = null;
  if (saved.loginSource !== undefined) {
    if (saved.password !== undefined) throw new Error();
    login = original(saved.loginSource);
    if (!isStoredPassword(login.password)) throw new Error();
  } else if ((saved.enabled || saved.password !== undefined) && (!isStoredPassword(saved.password) || !validSession(saved.session))) {
    throw new Error();
  }
  return {settings:saved, login};
}

function load(root, initialAgent) {
  try { return readTeam(root, initialAgent); }
  catch {
    throw new Error("团队设置损坏或旧授权来源不明确，团队访问未开启。请核对共享及旧目录的 team-access.json");
  }
}

// 不依赖当前安装或启用的模块，也不把运行时的默认勾选当成管理员授权。
export function backupTeamSettings(root) {
  const {settings} = load(root);
  const workspaces = settings.workspaces.map(({id, name, path}) => ({id, name, path}));
  return {revision:0, enabled:false, allowed:settings.allowed, workspaces, defaultId:settings.defaultId ?? ""};
}

function directoryId(path) {
  return createHash("sha256").update(path).digest("hex");
}

function directoryAvailable(entry) {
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
  try { ({settings, login} = load(root, enabled[0]?.id)); }
  catch (error) {
    failure = error.message;
    console.warn("[easytell-ui]", failure);
  }

  const credential = data => data?.loginSource ? login?.password : data?.password;
  const matchesPassword = password => verifyStoredPassword(password, credential(settings));
  const granted = id => !!settings?.enabled && settings.allowed.includes(id);
  const allows = id => granted(id) && adapters.has(id);
  const entrances = () => enabled.filter(engine => allows(engine.id))
    .map(({id, name, storagePrefix}) => ({id, name, storagePrefix}));
  const view = (data, id) => ({
    workspaces:data?.workspaces ?? [], defaultId:data?.defaultId || "",
    enabled:!!data?.enabled && data.allowed.includes(id), session:data?.session
  });

  function sharedRoots() {
    if (!settings) throw new Error(failure);
    const lists = settings.allowed.filter(id => adapters.has(id)).map(id => adapters.get(id).browseRoots);
    return [...new Set(lists.flat())].filter(path => lists.every(roots => roots.some(root => inside(path, root))));
  }

  function checkShared(path, allowed) {
    // 故障入口不参与当前可用性判断。它恢复后仍须按原授权重新校验路径。
    const targets = enabled.filter(engine => allowed.includes(engine.id) && adapters.has(engine.id));
    if (!targets.length) throw new Error("请先选择允许使用的 Agent");
    for (const {id, name} of targets) {
      try { adapters.get(id).workspace(path); }
      catch { throw new Error(name + " 无法访问该目录，请选择所有已授权 Agent 都能访问的工作区"); }
    }
  }

  function workspaceAvailable(entry) {
    if (!directoryAvailable(entry)) return false;
    try { checkShared(entry.path, settings.allowed); return true; }
    catch { return false; }
  }

  function status() {
    if (!settings) throw new Error(failure);
    return {
      revision:settings.revision, enabled:settings.enabled, online:servers.length > 0, error:failure,
      hasPassword:isStoredPassword(credential(settings)), port:teamPort, addresses,
      defaultId:settings.defaultId,
      workspaces:settings.workspaces.map(entry => ({...entry, available:workspaceAvailable(entry)})),
      agents:enabled.filter(({id}) => adapters.has(id)).map(({id, name}) => ({
        id, name, warning:adapters.get(id)?.warning, allowed:settings.allowed.includes(id)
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

  function editSpace(space, {action, agentId, id, name, path}) {
    if (agentId !== undefined) throw new Error("团队工作区已合并，请刷新页面后重试");
    const entry = space.workspaces.find(item => item.id === id);
    if (action === "add") {
      if (typeof path !== "string" || !path.trim()) throw new Error("请选择工作区");
      checkShared(path, space.allowed);
      const canonical = realpathSync(path);
      if (canonical !== path) checkShared(canonical, space.allowed);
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
          if (!next.workspaces.some(workspaceAvailable)) throw new Error("请先添加可用的团队工作区");
          next.enabled = true;
          next.session = randomUUID();
        }
      } else if (action === "disable") {
        next.enabled = false;
        next.session = randomUUID();
      } else if (action === "agents") {
        if (!validAgents(agents) || !agents.length || agents.some(id => !adapters.has(id))) throw new Error("请至少选择一个可用的 Agent");
        const added = agents.filter(id => !next.allowed.includes(id));
        if (added.length) {
          for (const entry of next.workspaces) if (directoryAvailable(entry)) checkShared(entry.path, added);
        }
        // 管理页只提交当前可选项。保留停用或加载失败的入口原有的授权决定。
        next.allowed = [...agents, ...next.allowed.filter(id => !adapters.has(id))];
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
    status, update, matchesPassword, granted, allows, entrances, sharedRoots, workspaceAvailable,
    initial:id => view(settings, id),
    register({id, teamWarning}, workspace, browseRoots, onChange) {
      adapters.set(id, {workspace, browseRoots, onChange, warning:teamWarning});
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
