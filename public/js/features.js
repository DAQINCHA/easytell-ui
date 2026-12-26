import { loaders } from "../agents/index.js";

export let features = {};
let bindings;

// 先加载再切换。下载失败或用户改变选择时，当前入口仍可继续使用。
export async function loadFeatures(capabilities) {
  const enabled = Object.entries(loaders).filter(([key]) => capabilities[key]);
  return Object.fromEntries(await Promise.all(enabled.map(async ([key, load]) => [key, await load()])));
}

export function mountFeatures(next) {
  features = next;
  bindings = new AbortController();
  const {signal} = bindings;
  for (const feature of Object.values(features)) {
    if (feature.stylesheet) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = feature.stylesheet;
      document.querySelector('link[href^="/skins.css"]').before(link);
      signal.addEventListener('abort', () => link.remove(), {once:true});
    }
    feature.mount?.(signal);
  }
}

export function disposeFeatures() {
  bindings?.abort();
  for (const feature of Object.values(features)) feature.dispose?.();
  features = {};
}
