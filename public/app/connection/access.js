import { uploadReference } from "../../shared/upload-path.js";

const encoded = globalThis.document?.querySelector?.('meta[name="webui-config"]')?.content;
export let config = encoded ? JSON.parse(decodeURIComponent(encoded)) : {};
let controller = new AbortController();

export function selectAgent(entry) {
  const {entrances} = config;
  if (config.team || !entrances.includes(entry)) throw new Error('无效的 Agent');
  controller.abort();
  controller = new AbortController();
  const {id, name, capabilities, ...settings} = entry;
  config = {...settings, agent:{id, name}, capabilities, entrances};
  history.replaceState(null, '', '/?agent=' + encodeURIComponent(id));
}

// Keep streams, downloads and RPCs tied to this tab, including URLs already
// rendered in previous messages. Team requests also carry their workspace.
export function apiPath(path) {
  if (!config.agent) return path;
  const scope = new URLSearchParams({agent:config.agent.id});
  if (config.team) scope.set('workspace', config.workspaceId || '');
  return path + (path.includes('?') ? '&' : '?') + scope;
}

export function agentFetch(path, {json, ...options} = {}) {
  const {signal} = controller;
  options.signal = options.signal ? AbortSignal.any([signal, options.signal]) : signal;
  if (json !== undefined) {
    options.method = 'POST';
    options.headers = {'content-type':'application/json'};
    options.body = JSON.stringify(json);
  }
  return fetch(apiPath(path), options);
}

// Preserve the old primary origin's keys. Theme and skin use localStorage
// directly so they are shared by all agents on the same origin.
export const agentKey = name => (config.storagePrefix ?? '') + name;
export const agentStorage = {
  getItem:key => localStorage.getItem(agentKey(key)),
  setItem:(key, value) => localStorage.setItem(agentKey(key), value),
  removeItem:key => localStorage.removeItem(agentKey(key)),
  getJSON(key, fallback) {
    try {
      const value = JSON.parse(agentStorage.getItem(key));
      if (value && typeof value === 'object' && Array.isArray(value) === Array.isArray(fallback)) return value;
    } catch {}
    return fallback;
  },
  setJSON:(key, value) => agentStorage.setItem(key, JSON.stringify(value)),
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

// 草稿只在编辑后归本标签页所有。清空时保留其它标签页随后写入的内容。
export const draftStorage = {
  getItem(key) {
    const own = sessionStorage.getItem(key);
    return own === null ? localStorage.getItem(key) : own || null;
  },
  setItem(key, value) {
    sessionStorage.setItem(key, value);
    localStorage.setItem(key, value);
  },
  removeItem(key, previous) {
    if (localStorage.getItem(key) === previous) localStorage.removeItem(key);
    sessionStorage.setItem(key, '');
  },
};

export function workspaceKey(name) {
  return config.team ? name + ':' + config.workspaceId : name;
}

export function workspaceUploadPath(path) {
  return uploadReference(path, config.agent?.id, config.team ? config.workspaceId : "", config.uploadsDir) ?? path;
}
