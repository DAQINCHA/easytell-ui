const encoded = globalThis.document?.querySelector?.('meta[name="webui-config"]')?.content;
export let config = encoded ? JSON.parse(decodeURIComponent(encoded)) : {};
let controller = new AbortController();

export function selectAgent(entry) {
  const {entrances} = config;
  if (config.team || !entrances.includes(entry)) throw new Error('无效的 Agent');
  controller.abort();
  controller = new AbortController();
  const {id, name, capabilities, ...settings} = entry;
  config = {...settings, agent:{id, name}, capabilities, regenerateTitle:capabilities.regenerateTitle, entrances};
  history.replaceState(null, '', '/?agent=' + encodeURIComponent(id));
}

// Keep streams, downloads and RPCs tied to this tab, including URLs already
// rendered in previous messages. Team listeners have a fixed agent.
export function apiPath(path) {
  if (!config.agent) return path;
  const scope = config.team ? 'workspace=' + encodeURIComponent(config.workspaceId) : 'agent=' + encodeURIComponent(config.agent.id);
  return path + (path.includes('?') ? '&' : '?') + scope;
}

export function agentFetch(path, options = {}) {
  const {signal} = controller;
  return fetch(apiPath(path), {...options, signal:options.signal ? AbortSignal.any([signal, options.signal]) : signal});
}

// Preserve the old primary origin's keys. Theme and skin use localStorage
// directly so they are shared by all agents on the same origin.
export function agentKey(name) {
  return !config.agent || config.team || config.agent.id === 'codex' ? name : config.agent.id + ':' + name;
}
export const agentStorage = {
  getItem:key => localStorage.getItem(agentKey(key)),
  setItem:(key, value) => localStorage.setItem(agentKey(key), value),
  removeItem:key => localStorage.removeItem(agentKey(key)),
};

// 新标签页沿用上次打开的位置。此后只用当前标签页的选择，
// 包括明确选了“新对话”的空值。刷新及切换 Agent 时也不会跟着其它页面跳转。
export const tabSelection = {
  getItem(key) {
    const scoped = agentKey(key);
    const saved = sessionStorage.getItem(scoped);
    if (saved !== null) return saved || null;
    const initial = localStorage.getItem(scoped);
    sessionStorage.setItem(scoped, initial || '');
    return initial;
  },
  setItem(key, value, remember = true) {
    sessionStorage.setItem(agentKey(key), value ?? '');
    if (!remember) return;
    if (value == null) agentStorage.removeItem(key);
    else agentStorage.setItem(key, value);
  },
};

export function workspaceKey(name) {
  return config.team ? name + ':' + config.workspaceId : name;
}

// Messages and drafts keep absolute paths. Resolve this workspace's uploads
// by attachment ID and filename so moving the data directory preserves links.
export function workspaceUploadPath(path) {
  if (!config.team || !config.uploadsDir || typeof path !== 'string') return path;
  const match = path.match(/[\\/]workspaces[\\/]([a-f0-9]{64})[\\/]uploads[\\/](attachment-[a-z0-9]{6})[\\/]([^\\/\r\n]+)$/i);
  if (!match || match[1] !== config.workspaceId) return path;
  return [config.uploadsDir, match[2], match[3]].join(config.uploadsDir.includes('\\') ? '\\' : '/');
}
