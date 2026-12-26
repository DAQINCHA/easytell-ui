import { agentKey, agentStorage, config } from "../connection/access.js";
import { activityThread } from "../connection/agent-activity.js";
import { icon as uiIcon } from "./icons.js";
import { notificationThread, taskNotificationThread, waitingStates } from "../messages/surfaces.js";
import { rpc } from "../connection/bridge.js";
import { $, scrollBottom, state } from "./context.js";
import { openThread } from "../threads/history.js";
import { setMobileSidebarOpen, setSidePanelOpen } from "./panels.js";
import { threadWorkspaceName, titleOf } from "../threads/list.js";

const preferenceKeys = {
  notifyBanner: 'easy-baton-task-banner',
  notifySound: 'easy-baton-task-sound',
  notifySystem: 'easy-baton-task-notify'
};
const AudioEngine = window.AudioContext || window.webkitAudioContext;
const nativeNotifications = window.Notification?.codexShell === true;
let audio, openActivityThread;

function sources() {
  return config.activityFeed && !config.team ? config.entrances : [];
}

function enabled(source, key) {
  return localStorage.getItem((source.storagePrefix ?? '') + key) !== 'false';
}

function needsAudio() {
  return AudioEngine && ($('#notifySound').checked || sources().some(source => enabled(source, preferenceKeys.notifySound)));
}

// 浏览器刷新后需要先有一次用户操作，才能在任务完成时直接播放。
async function unlockSound() {
  if (!audio || audio.state === 'closed') audio = new AudioEngine();
  if (audio.state !== 'running') await audio.resume();
}

function playSound(failed) {
  if (audio?.state !== 'running') return;
  const start = audio.currentTime;
  const notes = failed ? [523, 392] : [659, 880];
  notes.forEach((frequency, index) => {
    const time = start + index * 0.13;
    const oscillator = audio.createOscillator(), gain = audio.createGain();
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(0.085, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.38);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(time);
    oscillator.stop(time + 0.4);
  });
}

export function syncTaskNotifySettings() {
  const banner = $('#notifyBanner'), sound = $('#notifySound'), system = $('#notifySystem');
  const supported = (nativeNotifications || window.isSecureContext) && typeof window.Notification?.requestPermission === 'function';
  banner.checked = agentStorage.getItem(preferenceKeys.notifyBanner) !== 'false';
  sound.disabled = $('#previewSound').disabled = !AudioEngine;
  sound.checked = !sound.disabled && agentStorage.getItem(preferenceKeys.notifySound) !== 'false';
  if (audio && !needsAudio() && $('#notificationOptions').hidden) {
    void audio.close().catch(() => {});
    audio = null;
  }
  if (!AudioEngine) $('#notifySoundHint').textContent = '此浏览器不支持提示音';
  system.disabled = !supported || Notification.permission === 'denied';
  system.checked = supported && Notification.permission === 'granted' && agentStorage.getItem(preferenceKeys.notifySystem) !== 'false';
  $('#notifySystemHint').textContent = !nativeNotifications && !window.isSecureContext ? '需要通过 HTTPS 或本机地址访问'
    : !supported ? '此浏览器不支持系统通知'
    : system.disabled && nativeNotifications ? '请在 Mac 系统设置的「通知」中允许 EasyTell UI 发送通知'
    : system.disabled ? '请在浏览器的网站设置中允许通知'
    : nativeNotifications ? '切换到其他窗口时在 Mac 上提醒'
    : '切换到其他窗口或标签页时提醒';
  const anyEnabled = banner.checked || sound.checked || system.checked;
  $('#taskNotifications').dataset.enabled = String(anyEnabled);
  $('#notifyState').textContent = anyEnabled ? '已开启' : '已关闭';
  if (sources().length) {
    for (const row of [...$('#taskBanners').children]) {
      const source = sources().find(entry => entry.id === row.dataset.agent);
      if (!source || !enabled(source, preferenceKeys.notifyBanner)) row.remove();
    }
  } else if (!banner.checked) $('#taskBanners').replaceChildren();
}

export function initTaskNotifications(open) {
  openActivityThread = open;
  if (nativeNotifications) window.addEventListener('codex-shell-permission', syncTaskNotifySettings);
  const status = $('#notifyStatus');
  $('#notificationOptions').addEventListener('toggle', event => {
    if (!event.currentTarget.hidden) status.textContent = '';
    syncTaskNotifySettings();
  });
  const audioError = () => { status.textContent = '无法播放提示音，请检查浏览器的声音权限。' };
  $('#previewSound').onclick = async () => {
    status.textContent = '';
    try {
      await unlockSound();
      playSound(false);
    } catch { audioError() }
  };
  for (const [id, key] of Object.entries(preferenceKeys)) {
    const input = $('#' + id);
    input.onchange = async () => {
      status.textContent = '';
      if (id === 'notifySystem' && input.checked && Notification.permission === 'default') {
        const origin = state;
        input.disabled = true;
        try { await Notification.requestPermission() } catch {}
        if (origin !== state) return syncTaskNotifySettings();
        input.checked = Notification.permission === 'granted';
        if (!input.checked) status.textContent = nativeNotifications ? '未获得 Mac 通知权限。' : '未获得浏览器通知权限。';
      }
      if (id === 'notifySound' && input.checked) void unlockSound().catch(audioError);
      try { agentStorage.setItem(key, String(input.checked)) }
      catch { status.textContent = '无法保存设置，请检查浏览器存储权限。' }
      syncTaskNotifySettings();
    };
  }
  function enableAudioOnGesture() {
    if (needsAudio() && audio?.state !== 'running') void unlockSound().catch(audioError);
  }
  document.addEventListener('pointerup', enableAudioOnGesture, true);
  document.addEventListener('keydown', enableAudioOnGesture, true);
  window.addEventListener('storage', event => {
    const keys = Object.values(preferenceKeys);
    if (!event.key || keys.map(agentKey).includes(event.key) ||
        sources().some(source => keys.some(key => event.key === (source.storagePrefix ?? '') + key))) syncTaskNotifySettings();
  });
  syncTaskNotifySettings();
}

function visitThread(id) {
  setMobileSidebarOpen(false);
  if ($('#sidePanel').getAttribute('aria-modal') === 'true') setSidePanelOpen(false);
  if (state.active?.id !== id) return openThread(id, {id});
  state.readingHistory = false;
  scrollBottom();
}

function showBanner(thread, label, kind, pendingId, source, keep = false) {
  const title = thread.name || thread.preview ? titleOf(thread) : '新对话';
  const icon = waitingStates[kind]?.icon || (kind === 'failed' ? 'triangleAlert' : 'check');
  const list = $('#taskBanners'), row = document.createElement('div');
  row.className = 'task-banner';
  row.dataset.state = kind;
  if (source) row.dataset.agent = source.id;
  if (pendingId) row.dataset.pendingId = pendingId;
  row.innerHTML = `<button type="button" class="task-banner-open">
    ${uiIcon(icon)}<span><strong></strong><small></small></span>
  </button><button type="button" class="icon-button" aria-label="关闭通知">${uiIcon('x')}</button>`;
  row.querySelector('strong').textContent = label;
  row.querySelector('small').textContent = title;
  row.querySelector('.task-banner-open').title = label + '\n' + title;
  let timer;
  const pause = () => clearTimeout(timer);
  row.querySelector('.task-banner-open').onclick = async () => {
    if (source) {
      // 上传中可能暂时无法切换，保留入口供用户再次点击。
      keep = true;
      pause();
      if (await openActivityThread(source.id, thread.id) !== false) row.remove();
      return;
    }
    row.remove();
    visitThread(thread.id);
  };
  row.querySelector('.icon-button').onclick = () => row.remove();
  list.prepend(row);
  if (list.children.length > 3) list.lastElementChild.remove();
  if (keep || (source && pendingId)) return;
  const dismiss = () => {
    pause();
    if (!keep) timer = setTimeout(() => row.remove(), 7000);
  };
  row.onpointerenter = pause;
  row.onpointerleave = dismiss;
  row.addEventListener('focusin', pause);
  row.addEventListener('focusout', dismiss);
  // 局域网 HTTP 无系统通知时，保留横幅直到用户切回页面。
  if (document.hidden) document.addEventListener('visibilitychange', dismiss, {once:true});
  else dismiss();
}

// 同一个事件会广播到每个标签页。仅记最近的编号，让前台页面优先处理。
const recentNotices = new Set();
function claimNotice(id, source) {
  const name = 'easy-baton-notified-turns';
  const key = source ? (source.storagePrefix ?? '') + name : agentKey(name);
  const scopedId = key + ':' + id;
  if (recentNotices.has(scopedId)) return false;
  recentNotices.add(scopedId);
  if (recentNotices.size > 32) recentNotices.delete(recentNotices.values().next().value);
  try {
    const recent = JSON.parse(localStorage.getItem(key) || '[]');
    if (recent.includes(id)) return false;
    localStorage.setItem(key, JSON.stringify([...recent.slice(-31), id]));
  } catch {}
  return true;
}

function scheduleNotice(deliver) {
  const delay = document.hidden ? 300 : document.hasFocus() ? 0 : 100;
  setTimeout(() => {
    if (navigator.locks) void navigator.locks.request('easy-baton-notifications', deliver).catch(deliver);
    else deliver();
  }, delay);
}

function cachedThread(threadId) {
  return state.active?.id === threadId ? state.active : state.threads.find(t => t.id === threadId);
}

export async function notifyPending(threadId, kind, id, stillPending) {
  if (sources().length) return;
  const origin = state;
  if (!$('#notifyBanner').checked) return;
  const thread = await notificationThread(threadId, rpc, cachedThread(threadId));
  if (origin !== state || !thread) return;
  scheduleNotice(() => {
    if (origin !== state || !$('#notifyBanner').checked || !stillPending() || !claimNotice(id)) return;
    showBanner(thread, waitingStates[kind].label + ' · ' + threadWorkspaceName(thread), kind, id);
  });
}

export function clearPendingBanner(id, agentId = config.agent.id) {
  if (sources().length) id = id.replace(/^(request:[^:]+:)(?:null)?:/, '$1undefined:');
  const entry = activity.get(agentId)?.waiting.get(id);
  if (entry) {
    entry.resolved = true;
    entry.system?.close();
  }
  for (const row of [...$('#taskBanners').children]) {
    if (row.dataset.pendingId === id && (!row.dataset.agent || row.dataset.agent === agentId)) row.remove();
  }
}

export async function notifyTaskCompleted(params) {
  if (sources().length) return;
  const origin = state;
  const {threadId, turn} = params;
  if ($('#taskNotifications').dataset.enabled !== 'true') return;
  const thread = await taskNotificationThread(params, rpc, cachedThread(threadId));
  if (origin !== state || !thread) return;
  const id = thread.id + ':' + turn.id;
  const failed = turn.status === 'failed';
  const workspace = threadWorkspaceName(thread);
  const label = (failed ? '任务失败' : '任务完成') + ' · ' + workspace;
  const title = thread.name?.trim() || '新对话';
  scheduleNotice(() => {
    if (origin !== state || $('#taskNotifications').dataset.enabled !== 'true' || !claimNotice(id)) return;
    if ($('#notifySound').checked) {
      try { playSound(failed) } catch {}
    }
    if ($('#notifySystem').checked && (!document.hasFocus() || document.hidden)) {
      try {
        // 锁屏通知只展示标题，不拿首条消息正文当作替代。
        const notice = new Notification(label, {body: title, tag: 'baton-' + state.config.agent.id + '-' + id, silent: true});
        notice.onclick = () => {
          notice.close();
          window.focus();
          if (origin.config.agent.id === state.config.agent.id) visitThread(threadId);
        };
        return;
      } catch {}
    }
    if ($('#notifyBanner').checked) showBanner(thread, label, turn.status);
  });
}

// 摘要覆盖本页所有 Agent。保留每个来源的上一份记录，切换和重连时都不重置。
const activity = new Map();

function activitySettings(source) {
  return {
    banner:enabled(source, preferenceKeys.notifyBanner),
    sound:AudioEngine && enabled(source, preferenceKeys.notifySound),
    system:(nativeNotifications || window.isSecureContext) && window.Notification?.permission === 'granted'
      && enabled(source, preferenceKeys.notifySystem)
  };
}

function deliverActivity(source, entry, thread) {
  if (entry.resolved || !claimNotice(entry.id, source)) return;
  const {banner, sound, system} = activitySettings(source);
  const {kind, pendingId} = entry;
  const failed = kind === 'failed';
  const action = waitingStates[kind]?.label || (failed ? '任务失败' : '任务完成');
  const label = [source.name, action, threadWorkspaceName(thread)].join(' · ');
  if (sound) {
    try { playSound(failed) } catch {}
  }
  if (system && (document.hidden || !document.hasFocus())) {
    try {
      const notice = new Notification(label, {
        body:thread.name?.trim() || '新对话', tag:'baton-' + source.id + '-' + entry.id, silent:true
      });
      if (pendingId) entry.system = notice;
      notice.onclick = async () => {
        notice.close();
        if (entry.resolved) return;
        window.focus();
        if (await openActivityThread(source.id, thread.id) === false && !entry.resolved &&
            enabled(source, preferenceKeys.notifyBanner)) showBanner(thread, label, kind, pendingId, source, true);
      };
      return;
    } catch {}
  }
  if (banner) showBanner(thread, label, kind, pendingId, source);
}

async function prepareActivity(source, entry) {
  if (entry.started || entry.resolved || activity.get(source.id).status !== 'connected') return;
  entry.started = true;
  const {banner, sound, system} = activitySettings(source);
  if (!banner && !sound && !system) return;
  // 标题来自通知所属的入口，不能按切换后的当前会话或同名 ID 猜测。
  const thread = await activityThread(source.id, entry.threadId).catch(() => null);
  if (entry.resolved) return;
  if (!thread) {
    // 断网时摘要可能先于标题到达。短暂重试，仍然读不到主会话则不提醒。
    const delay = [1500, 5000][entry.retries || 0];
    if (delay) setTimeout(() => {
      entry.started = false;
      entry.retries = (entry.retries || 0) + 1;
      void prepareActivity(source, entry);
    }, delay);
    return;
  }
  scheduleNotice(() => deliverActivity(source, entry, thread));
}

export function receiveActivityNotices(message) {
  const source = sources().find(entry => entry.id === message.agent);
  if (!source) return;
  const initial = !activity.has(source.id);
  if (initial) activity.set(source.id, {waiting:new Map(), recent:new Map()});
  const feed = activity.get(source.id);
  feed.status = message.status;
  const pending = new Set();
  for (const item of message.waiting) {
    // 与 events.js 的 requestNoticeId 和 questions.js 的 questionKey 保持一致。
    const id = item.itemQuestion ? item.id : `request:${item.threadId}:${item.turnId || 'undefined'}:${item.id}`;
    pending.add(id);
    if (!feed.waiting.has(id)) feed.waiting.set(id, {id, pendingId:id, threadId:item.threadId, kind:item.kind});
  }
  for (const id of feed.waiting.keys()) {
    if (pending.has(id)) continue;
    clearPendingBanner(id, source.id);
    feed.waiting.delete(id);
  }
  for (const entry of feed.waiting.values()) if (!entry.started) void prepareActivity(source, entry);

  // 第一次只记住已有完成记录，仍在等待的问题和审批则立即提醒。
  for (const item of [...message.recent].sort((a, b) => a.at - b.at)) {
    if (!feed.recent.has(item.id)) {
      feed.recent.set(item.id, {id:'activity:' + item.id, threadId:item.threadId, kind:item.status, started:initial});
    }
    const entry = feed.recent.get(item.id);
    if (!entry.started) void prepareActivity(source, entry);
  }
  while (feed.recent.size > Math.max(64, message.recent.length)) feed.recent.delete(feed.recent.keys().next().value);
}
