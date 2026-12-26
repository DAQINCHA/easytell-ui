import { checkCliUpdate, renderAgentUsage } from "../connection/agent.js";
import { features } from "../connection/features.js";
import { icon, iconSvg } from "./icons.js";
import { themeButtonState, themes } from "./i18n.js";
import { createLatestRequestGate } from "./core.js";
import { rpc } from "../connection/bridge.js";
import { $, state } from "./context.js";

let accountUsageRefreshTimer;

export function resetAgentSettings() {
  closeToolsMenu();
  clearTimeout(accountUsageRefreshTimer);
  invalidateArchiveCount();
  $('#sidebarUsageDetails').replaceChildren();
  $('#usageDetails').replaceChildren();
}

export function visibleUsageDetails() {
  if ($('#usageDialog').open) return $('#usageDetails');
  return $('#toolsMenu').hidden ? null : $('#sidebarUsageDetails');
}

export async function loadAccount(refresh = false) {
  invalidateArchiveCount();
  clearTimeout(accountUsageRefreshTimer);
  return features.account?.loadAccount(refresh);
}

export async function loadAccountUsage() {
  const root = visibleUsageDetails();
  if (!root || document.hidden) return;
  clearTimeout(accountUsageRefreshTimer);
  renderAgentUsage(root);
  return features.account?.loadUsage(root);
}

export function toggleAccountMenu(force) {
  features.account?.toggleAccountMenu(force);
}

export function renderAccount(account) {
  features.account?.renderAccount(account);
}

function scheduleAccountUsageRefresh() {
  if (!visibleUsageDetails() || document.hidden) return;
  clearTimeout(accountUsageRefreshTimer);
  accountUsageRefreshTimer = setTimeout(loadAccountUsage, 500);
}

const archiveRequests = createLatestRequestGate();
let archiveCountExpires = 0;

export function invalidateArchiveCount() {
  archiveRequests.next();
  archiveCountExpires = 0;
  $('#archiveCount').textContent = '—';
  if (!$('#toolsMenu').hidden) loadArchiveCount();
}

async function loadArchiveCount() {
  if (!state.config.capabilities.archive || !state.connected || Date.now() < archiveCountExpires) return;
  const request = archiveRequests.next();
  const ids = new Set(), cursors = new Set();
  let cursor = null;
  try {
    do {
      const page = await rpc('thread/list', {archived:true, cursor, limit:100, sortKey:'updated_at', sortDirection:'desc'});
      if (!archiveRequests.isCurrent(request) || $('#toolsMenu').hidden) return;
      for (const thread of page.data) ids.add(thread.id);
      cursor = page.nextCursor;
      if (cursor && cursors.has(cursor)) throw new Error('归档页无效');
      cursors.add(cursor);
    } while (cursor);
    $('#archiveCount').textContent = ids.size;
    archiveCountExpires = Date.now() + 30000;
  } catch {
    if (archiveRequests.isCurrent(request)) $('#archiveCount').textContent = '—';
  }
}

let openPicker, pickerTimer;

function setOpenPicker(next) {
  clearTimeout(pickerTimer);
  if (openPicker === next) return;
  const previous = openPicker;
  openPicker = next;
  for (const picker of [previous, next]) {
    if (!picker) continue;
    const options = picker.querySelector('.tool-options');
    options.hidden = picker !== next;
    picker.querySelector('button').setAttribute('aria-expanded', String(!options.hidden));
    options.dispatchEvent(new Event('toggle'));
  }
}

function initToolPicker(picker) {
  const trigger = picker.querySelector('button'), options = picker.querySelector('.tool-options');
  const inline = () => getComputedStyle(options).position !== 'absolute';
  picker.onpointerenter = event => {
    if (event.pointerType !== 'mouse' || inline()) return;
    clearTimeout(pickerTimer);
    // 斜着移向子菜单时，短暂经过相邻一行也能继续操作。
    if (openPicker && openPicker !== picker) pickerTimer = setTimeout(() => setOpenPicker(picker), 150);
    else setOpenPicker(picker);
  };
  picker.onpointerleave = event => {
    if (event.pointerType !== 'mouse' || inline()) return;
    clearTimeout(pickerTimer);
    if (!options.querySelector(':focus-visible')) pickerTimer = setTimeout(() => setOpenPicker(null), 180);
  };
  picker.onfocusout = event => {
    if (openPicker === picker && event.relatedTarget && !picker.contains(event.relatedTarget) && !inline()) {
      setOpenPicker(null);
    }
  };
  trigger.onclick = event => {
    setOpenPicker(event.detail && inline() && openPicker === picker ? null : picker);
    if (!event.detail) {
      const selected = options.querySelector('[aria-pressed=true]');
      (selected || options.querySelector('input:enabled, button:enabled'))?.focus();
    }
  };
}

export function closeToolsMenu() {
  if ($('#toolsMenu').hidden) return;
  setOpenPicker(null);
  $('#toolsMenu').hidden = true;
  $('#toolsButton').setAttribute('aria-expanded', 'false');
}

export function dismissMenuOutside(button, menu, close) {
  function dismiss(event) {
    if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) close();
  }
  document.addEventListener('click', dismiss, true);
  document.addEventListener('focusin', dismiss);
}

export function initToolsMenu() {
  const button = $('#toolsButton'), menu = $('#toolsMenu');
  for (const picker of menu.querySelectorAll('.tool-picker')) initToolPicker(picker);
  button.onclick = () => {
    if (!menu.hidden) return closeToolsMenu();
    toggleAccountMenu(false);
    menu.hidden = false;
    menu.scrollTop = 0;
    button.setAttribute('aria-expanded', 'true');
    $('#sidebarUsageDetails').replaceChildren();
    void checkCliUpdate();
    // 模型额度只由手动打开菜单触发，不接入账号通知和页面恢复时的刷新。
    void features.modelQuota?.refresh();
    loadAccountUsage();
    loadArchiveCount();
  };
  dismissMenuOutside(button, menu, closeToolsMenu);
  // 先把焦点交回工具按钮，弹窗关闭后就能回到可见的入口。
  menu.addEventListener('click', event => {
    if (event.target.closest('[aria-haspopup="dialog"]')) {
      closeToolsMenu();
      button.focus();
    }
  }, true);
  document.addEventListener('keydown', event => {
    if (menu.hidden || event.defaultPrevented) return;
    if (event.key === 'Escape' || (event.key === 'ArrowLeft' && openPicker)) {
      event.preventDefault();
      if (openPicker) {
        const trigger = openPicker.querySelector('button');
        setOpenPicker(null);
        trigger.focus();
      } else {
        closeToolsMenu();
        button.focus();
      }
    } else if (event.key === 'ArrowRight' && event.target.matches('.tool-picker > button')) {
      event.preventDefault();
      event.target.click();
    }
  });

  const skins = [
    ['gray','简约灰阶','#707070'], ['classic','单色反差','#ffe600'],
    ['paper','赭红纸本','#8b2e1f'], ['cyber','赛博终端','#15b7c3'],
    ['sea-salt','蓝调海盐','#146783'], ['aurora','极光玻璃','#7d90d9'],
    ['mint','薄荷陶瓷','#74b9a6'],
  ];
  const skinOptions = $('#skinOptions');
  for (const [id,label,color] of skins) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'tool-row';
    option.value = id;
    option.innerHTML = '<i class="swatch"></i>' + label + icon('check');
    option.firstElementChild.style.backgroundColor = color;
    option.onclick = () => {
      localStorage.setItem('baton-skin', id);
      render();
      setOpenPicker(null);
      $('#pickSkin').focus();
    };
    skinOptions.append(option);
  }

  const theme = $('#cycleTheme'), options = $('#themeOptions');
  const storageKey = 'webui-theme';
  for (const {id, label, icon:glyph} of themes) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'tool-row';
    option.value = id;
    option.innerHTML = icon(glyph) + label + icon('check');
    option.onclick = () => {
      localStorage.setItem(storageKey, id);
      render();
      setOpenPicker(null);
      theme.focus();
    };
    options.append(option);
  }
  function render() {
    const {id, label, icon} = themeButtonState(localStorage.getItem(storageKey));
    $('#themeIcon').innerHTML = iconSvg(icon);
    $('#themeLabel').textContent = label;
    for (const option of options.children) option.setAttribute('aria-pressed', String(option.value === id));
    window.applyAppearance();
    const skin = skins.find(([key]) => key === document.documentElement.dataset.skin) || skins[0];
    $('#skinLabel').textContent = skin[1];
    for (const option of skinOptions.children) option.setAttribute('aria-pressed', String(option.value === skin[0]));
  }
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === 'baton-skin' || event.key === null) render();
  });
  render();
}

export { accountUsageRefreshTimer, scheduleAccountUsageRefresh };
