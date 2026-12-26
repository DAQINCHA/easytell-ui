export const DEFAULT_TURN_PAGE_SIZE = 5;
const RECENT_FOLDER_THREADS = 4;

// Resize the current view without writing its temporary limits back as preferences.
export function sizePanels(left, right, width, drawer, collapsed, overlay) {
  const room = width - 440;
  const leftRoom = drawer ? width * .85 : room - (overlay ? 0 : right.min);
  left.max = Math.max(left.min, Math.min(480, Math.floor(leftRoom)));
  left.width = Math.min(left.preferred, left.max);
  const rightRoom = overlay ? width - 48 : room - (drawer || collapsed ? 0 : left.width);
  right.max = Math.max(right.min, rightRoom);
  right.width = Math.min(right.preferred, right.max);
}

// Pinned rows may also occur on older pages. First occurrence wins. Keep
// local starts at the front only until listed or their idle grace expires.
export function threadIndex(previous, latest, older = [], now = Date.now()) {
  const listed = new Map();
  for (const page of [latest, older]) {
    for (const row of page) if (!listed.has(row.id)) listed.set(row.id, row);
  }
  const pending = [];
  for (const [id, row] of previous) {
    if (row.pendingListUntil && !listed.has(id) && (row.pendingListUntil > now || row.status?.type === "active")) {
      pending.push([id, row]);
    }
  }
  return pending.length ? new Map([...pending, ...listed]) : listed;
}

// 版本按创建顺序保存。反向沿祖先找到根，正向收集整棵树，保留同级的原顺序。
export function branchFamily(branches, root) {
  for (let i = branches.length - 1; i >= 0; i--) {
    if (branches[i].id === root) root = branches[i].parent;
  }
  const ids = new Set([root]);
  const list = [{id:root}];
  for (const row of branches) {
    if (!ids.has(row.parent) || ids.has(row.id)) continue;
    ids.add(row.id);
    list.push(row);
  }
  return list;
}

// 分组内的会话已按最近更新时间排序。置顶和无项目任务保留原列表。
export function sidebarThreadView({ key, threads }, showAll = false) {
  const folder = key !== "__pinned__" && key !== "__tasks__";
  const canExpand = folder && threads.length > RECENT_FOLDER_THREADS;
  const rows = canExpand && !showAll ? threads.slice(0, RECENT_FOLDER_THREADS) : threads;
  return { folder, canExpand, rows };
}

// 占用目标分组的位置。向下移到它后面，向上移到它前面，与展开高度无关。
export function teamGroupReorder(groups, id, targetId) {
  if (!id || !targetId || id === targetId) return null;
  const from = groups.findIndex(group => group.id === id);
  const to = groups.findIndex(group => group.id === targetId);
  if (from < 0 || to < 0) return null;
  return { action: "group/reorder", id, targetId, after: from < to };
}

export function createLatestRequestGate() {
  let generation = 0;
  return {
    next() { generation += 1; return generation; },
    isCurrent(value) { return value === generation; },
  };
}

export function selectModelState(models, requestedModel) {
  const catalog = Array.isArray(models) ? models : [];
  // 旧版可能把模型和强度作为一个编号保存，按目录还原原来的两个选项。
  const matchesVariant = item => requestedModel && item.modelId === requestedModel;
  const selected = catalog.find((item) => item.model === requestedModel)
    || catalog.find(item => item.supportedReasoningEfforts?.some(matchesVariant))
    || catalog.find((item) => item.isDefault)
    || catalog[0]
    || { model: "", defaultReasoningEffort: "medium", supportedReasoningEfforts: [] };
  const efforts = (selected.supportedReasoningEfforts || []).map((item) => item.reasoningEffort).filter(Boolean);
  const preferred = selected.supportedReasoningEfforts?.find(matchesVariant)?.reasoningEffort ?? selected.defaultReasoningEffort;
  const effort = efforts.includes(preferred) ? preferred : (efforts[0] || preferred || "medium");
  return { model: selected.model, effort, efforts: efforts.length ? efforts : [effort] };
}

// 浏览器空间不足时保留本页的最新改动，包括显式清空的 null。
export function createBufferedStorage(storage, onSaveError) {
  const unsaved = new Map();

  function read(key) {
    if (unsaved.has(key)) return unsaved.get(key);
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }

  function write(key, value, previous) {
    try {
      if (value === null) storage.removeItem(key, previous === undefined ? read(key) : previous);
      else storage.setItem(key, value);
      unsaved.delete(key);
      return true;
    } catch {
      if (!unsaved.size) onSaveError?.();
      unsaved.set(key, value);
      return false;
    }
  }

  return {read, write, hasPending:() => [...unsaved.values()].some(Boolean)};
}

export function createModelPreferences(storage, onSaveError) {
  const threadKey = id => `easy-baton-model:thread:${id}`;
  const lastKey = "easy-baton-model:last";
  const {read, write} = createBufferedStorage(storage, onSaveError);

  function preference(key) {
    try { return JSON.parse(read(key)); } catch { return null; }
  }

  function load(models, threadId, {model, previousEffort, shared} = {}) {
    const local = preference(threadId ? threadKey(threadId) : lastKey);
    const saved = shared ?? local;
    // 旧版全局设置只读，未单独设置过的历史会话不会跟着新选择改变。
    const selection = selectModelState(models, model || saved?.model || read("easy-baton-model"));
    const effort = saved?.effortByModel?.[selection.model] ?? local?.effortByModel?.[selection.model] ?? read(`easy-baton-effort:${selection.model}`);
    selection.effort = [effort, previousEffort].find(value => selection.efforts.includes(value)) || selection.effort;
    // 只迁移旧版确实为该会话保存过、且当前仍支持的组合，不上传新设备上的默认档位。
    selection.migrate = !shared && !model && !!threadId && local?.model === selection.model &&
      local.effortByModel?.[selection.model] === selection.effort;
    return selection;
  }

  function save(threadId, {model, effort}, {manual = false} = {}) {
    if (!model) return;
    function remember(key) {
      const effortByModel = {...preference(key)?.effortByModel, [model]: effort};
      write(key, JSON.stringify({model, effortByModel}));
    }
    if (threadId) remember(threadKey(threadId));
    if (manual) remember(lastKey);
  }

  return {load, save, remove: id => write(threadKey(id), null)};
}

export function filterAppModels(models) {
  return Array.isArray(models) ? [...models] : [];
}

export function resolveComposerPlaceholder({ agentName = "Agent", followUpType, isPlanModeActive } = {}) {
  if (isPlanModeActive) return "描述任务，让 " + agentName + " 制定计划…";
  if (followUpType === "cloud") return "创建本地任务并引用此云端任务";
  return followUpType === "local" ? "补充修改要求" : "交给 " + agentName + " 处理";
}

export function getComposerAutocomplete(text, cursor = text.length) {
  const value = String(text || "");
  const end = Math.max(0, Math.min(Number.isFinite(cursor) ? cursor : value.length, value.length));
  const before = value.slice(0, end);
  const slash = before.match(/^\s*\/([^\s/]*)$/);
  if (slash) {
    const start = before.indexOf("/");
    return { type: "slash", query: slash[1], start, end };
  }
  const mention = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (!mention) return null;
  const start = before.lastIndexOf("@");
  return { type: "mention", query: mention[1], start, end };
}

export function applyComposerSuggestion(text, match, replacement) {
  const value = String(text || "");
  if (!match || match.start < 0 || match.end < match.start) return { text: value, cursor: value.length };
  const before = value.slice(0, match.start);
  const after = value.slice(match.end);
  const needsSpace = after.length === 0 || !/^\s/.test(after);
  const inserted = String(replacement || "") + (needsSpace ? " " : "");
  return { text: before + inserted + after, cursor: before.length + inserted.length };
}
