import { readdirSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { createLibrary } from "./library.js";
import { workspaceAvailable } from "./team-access.js";

const uploadPath = /^[a-z][a-z0-9_-]*\/(?:team\/workspaces\/[a-f0-9]{64}\/)?uploads\/attachment-[a-z0-9]{6}\/[^/]+$/i;
const filePrefix = "附件路径：";

function canonical(path) {
  try { return realpathSync(path); }
  catch { return path; }
}

// Never use a process-wide 'current workspace'. Each page subscribes to one
// workspace and every action carries that same ID, including after reconnects.
export function createTeamRuntime({dataDir, request, broadcast, revoke, settings, getSharedTemplates}) {
  const spaces = new Map();
  // Keep removed workspaces in the index too. Revoking a share must never
  // cause its old threads to appear in the admin's history.
  const libraries = new Map();
  const root = join(dataDir, "team", "workspaces");
  const storage = resolve(dataDir, "..");
  let directories = [];
  try { directories = readdirSync(root); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  for (const id of directories) if (/^[a-f0-9]{64}$/.test(id)) loadLibrary(id);

  function loadLibrary(id) {
    if (!libraries.has(id)) {
      libraries.set(id, createLibrary({
        dataDir:join(root, id), request, team:true, getSharedTemplates,
        workspace:path => checkPath(spaces.get(id), path),
        broadcast:data => broadcast(data, id)
      }));
    }
    return libraries.get(id);
  }

  function configure(next) {
    settings = next;
    for (const [id, space] of spaces) {
      if (next.enabled && next.workspaces.some(row => row.id === id)) continue;
      spaces.delete(id);
      revoke(space.library);
    }
    if (!next.enabled) return;
    for (const entry of next.workspaces) {
      if (spaces.has(entry.id)) continue;
      const dir = join(root, entry.id);
      const space = {id:entry.id, path:entry.path, uploads:join(dir, "uploads")};
      space.library = loadLibrary(entry.id);
      spaces.set(space.id, space);
    }
  }

  function checkPath(space, path) {
    if (!space || spaces.get(space.id) !== space || (path && path !== space.path) || !workspaceAvailable(space)) {
      throw new Error("该工作区已不可用，请重新选择");
    }
    return space.path;
  }

  // 工作区编号由路径生成，两个 Agent 可以相同。只检查本服务的上传附件，
  // 不改写原路径，工作区自己的本地图仍由对应 Agent 按原规则处理。
  function checkedTurn(space, turn) {
    const cwd = checkPath(space, turn.cwd);
    const own = relative(storage, space.uploads) + sep;
    function checkUpload(value) {
      if (typeof value !== "string" || !value) return;
      const path = resolve(cwd, value);
      for (const rel of [relative(storage, path), relative(canonical(storage), canonical(path))]) {
        if (!rel.startsWith(own) && uploadPath.test(rel.split(sep).join("/"))) {
          throw new Error("附件不属于当前 Agent 或团队工作区，请重新上传");
        }
      }
    }
    for (const part of Array.isArray(turn.input) ? turn.input : []) {
      if (part?.type === "localImage" || part?.type === "local_image") checkUpload(part.path);
      if (part?.type !== "text" || typeof part.text !== "string" || !part.text.includes(filePrefix)) continue;
      // 普通附件由网页按行追加在正文末尾，路径是 JSON 字符串。
      const lines = part.text.trimEnd().split(/\r?\n/);
      while (lines.at(-1)?.startsWith(filePrefix)) {
        let path;
        try { path = JSON.parse(lines.pop().slice(filePrefix.length)); }
        catch { break; }
        checkUpload(path);
      }
    }
    return {...turn, cwd};
  }

  function listing() {
    const workspaces = settings.workspaces.filter(workspaceAvailable).map(({id, name}) => ({id, name}));
    const defaultId = workspaces.find(item => item.id === settings.defaultId)?.id || workspaces[0]?.id || "";
    return {type:"host/workspaces", workspaces, defaultId};
  }

  function clientConfig(id) {
    const {workspaces, defaultId} = listing();
    const workspaceId = workspaces.find(item => item.id === id)?.id || defaultId;
    const space = spaces.get(workspaceId);
    const defaultCwd = space?.path || "";
    return {team:true, workspaces, workspaceId, uploadsDir:space?.uploads, defaultCwd, home:"", projectless:false,
      browseRoots:defaultCwd ? [defaultCwd] : []};
  }

  function byThread(threadId) {
    if (threadId) for (const [id, library] of libraries) if (library.owns(threadId)) return id;
    return "";
  }

  function assertThread(space, threadId) {
    if (space ? !space.library.owns(threadId) : byThread(threadId)) throw new Error("当前工作区找不到这条对话");
  }

  function rpc(space, method, params) {
    const {threadId, cwd} = params;
    if (method === "account/logout") throw new Error("团队成员不能管理账号登录");
    if (method === "model/list") return {cwd:space.path, limit:200, model:params.model};
    if (["account/rateLimits/read","host/library"].includes(method)) return params;
    if (method === "thread/list") {
      const {cursor, archived, limit, sortKey, sortDirection} = params;
      return {cursor, archived, limit, sortKey, sortDirection, cwd:space.path};
    }
    if (method === "thread/start") {
      const {model, approvalPolicy, approvalsReviewer, sandbox, sessionStartSource, groupId} = params;
      if (groupId && !space.library.snapshot().groups.some(row => row.id === groupId)) throw new Error("文件夹已移除");
      return {cwd:checkPath(space, cwd), model, approvalPolicy, approvalsReviewer, sandbox, sessionStartSource};
    }
    if (method === "host/skills" || method === "permissionProfile/list") return {...params, cwd:checkPath(space, cwd)};
    assertThread(space, threadId);
    if (method === "thread/resume") return {threadId, excludeTurns:true, cwd:space.path};
    if (method === "thread/read") return {threadId, includeTurns:params.includeTurns === true};
    if (method === "thread/delete") return {threadId};
    if (method === "turn/start" || method === "turn/steer") return checkedTurn(space, params);
    if (method === "host/queue" && params.turn) {
      return {...params, turn:checkedTurn(space, params.turn)};
    }
    return params;
  }

  configure(settings);
  return {configure, listing, clientConfig, byThread, assertThread, rpc,
    refreshTemplates() {
      // Each workspace keeps its own pins, folders and thread membership.
      for (const space of spaces.values()) broadcast(space.library.snapshot(), space.id);
    },
    get(id) {
      const space = spaces.get(id);
      return space && workspaceAvailable(space) ? space : null;
    },
    active:space => spaces.get(space.id) === space,
    visible:(space, thread) => !thread.ephemeral && (space
      ? thread.cwd === space.path && space.library.owns(thread.id)
      : !byThread(thread.id))
  };
}
