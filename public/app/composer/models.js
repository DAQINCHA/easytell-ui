import { agentStorage } from "../connection/access.js";
import { features } from "../connection/features.js";
import { icon } from "../ui/icons.js";
import { createModelPreferences } from "../ui/core.js";
import { $, escapeHtml, state, toast } from "../ui/context.js";
import { renderAgentUsage } from "../connection/agent.js";
import { rpc } from "../connection/bridge.js";
import { rememberedThreadId } from "../threads/list.js";

const preferences = new Map();
function modelPreferences() {
  const {id} = state.config.agent;
  if (!preferences.has(id)) {
    preferences.set(id, createModelPreferences(agentStorage, () => toast('浏览器无法保存模型设置，刷新后可能丢失。', 5200)));
  }
  return preferences.get(id);
}
// 启动时模型列表可能先于上次会话的历史记录返回。
const modelThreadId = () => state.active?.id ?? rememberedThreadId;
export function resetAgentModels() {
  closeModelMenu();
  $('#effortSelect').replaceChildren();
  $('#modelMenu').replaceChildren();
}
const reasoningLabels = {off:'关', auto:'自动', none: '无', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: '协作', persistent: '持续'};
const reasoningDetails = {ultra: '自动调度子代理', persistent: '长时间自主执行'};

function reasoningLabel(value, compact = false) {
  const label = reasoningLabels[value] || String(value || '中');
  const detail = reasoningDetails[value];
  return !compact && detail ? `${label}（${detail}）` : label
}

function modelDisplay(model, stripPrefix = false) {
  const value = String(model?.displayName || model?.model || state.selectedModel || '选择模型').trim();
  if (!stripPrefix) return value;
  return value.replace(/^GPT-/i, '').trim() || value
}

function selectedModel() {
  return state.models.find(x => x.model === state.selectedModel)
}

function needsModelOptions(model) {
  return Boolean(state.config.capabilities.modelOptions && model?.needsOptions);
}

export function turnSettingsBlockReason() {
  const model = selectedModel();
  if (!model) return '请等待模型加载完成';
  if (needsModelOptions(model)) return model.loading ? '正在读取思考强度，请稍后发送' : '思考强度加载失败，请重新选择模型';
  const threadId = modelThreadId(), pending = state.modelWrites.get(threadId);
  if (pending && !pending.ifMissing) return '正在同步模型设置，请稍后发送';
  const shared = state.threadModels.get(threadId);
  if (shared && (shared.model !== model.model || shared.effortByModel[model.model] !== $('#effortSelect').value)) {
    return '会话保存的模型或思考强度当前不可用，请重新选择';
  }
  if (state.config.capabilities.permissions && !features.permissions) return '权限设置尚未就绪，请稍后重试';
  if (!state.planMode && features.permissions?.waitingForProfile()) return '尚未读取已选权限，请打开权限菜单重试或重新选择';
  return '';
}

function renderModels(options) {
  const threadId = modelThreadId();
  const shared = state.modelWrites.get(threadId)?.preference ?? state.threadModels.get(threadId);
  const {model, effort, efforts, migrate} = modelPreferences().load(state.models, threadId, {...options, shared});
  state.selectedModel = model;
  const select = $('#effortSelect');
  select.replaceChildren();
  for (const value of efforts) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = reasoningLabel(value);
    option.selected = value === effort;
    select.append(option);
  }
  const selected = selectedModel();
  if (needsModelOptions(selected) && !selected.loading) {
    selected.loading = rpc('model/list', {model, cwd:state.config.defaultCwd}).then(({data}) => {
      if (data?.[0]?.model !== model || data[0].needsOptions) throw new Error('无法读取该模型的思考强度');
      Object.assign(selected, data[0], {isDefault:false});
      if (selected === selectedModel()) renderModels(threadId === modelThreadId() ? options : undefined);
    }).catch(error => {
      if (selected === selectedModel()) toast(error.message);
    }).finally(() => {
      selected.loading = null;
      if (selected === selectedModel()) syncModelLabel();
    });
  } else if (migrate && !needsModelOptions(selected) && state.connected && state.active?.id === threadId) {
    syncThreadModel(threadId, {model, effort}, true);
  }
  syncModelLabel();
  if (state.config.capabilities.cacheUsage) renderContextUsage();
  if (!$('#modelMenu').hidden) renderModelMenuMain();
}

// 保存结果与推送可能先后到达。只接受更新的版本，不让旧请求覆盖另一端的新选择。
export function receiveThreadModel(threadId, preference) {
  if (!preference) {
    state.threadModels.delete(threadId);
    modelPreferences().remove(threadId);
    return;
  }
  if (state.threadModels.get(threadId)?.revision >= preference.revision) return;
  state.threadModels.set(threadId, preference);
  if (threadId === modelThreadId() && state.models.length && !state.modelWrites.has(threadId)) renderModels();
}

function syncThreadModel(threadId, {model, effort}, ifMissing = false) {
  const origin = state, writes = state.modelWrites;
  const previous = writes.get(threadId);
  const saved = previous?.preference ?? state.threadModels.get(threadId);
  const preference = {model, effortByModel:{...saved?.effortByModel, [model]:effort}};
  const write = {preference, ifMissing};
  writes.set(threadId, write);
  // 同一页面连续点选时按点击顺序写入，切换会话不影响已发出的保存。
  write.done = (async () => {
    if (previous) await previous.done;
    if (state !== origin || writes.get(threadId) !== write) return;
    try {
      const result = await rpc('host/library', {action:'model', threadId, model, effort, ifMissing});
      if (state === origin) receiveThreadModel(threadId, result);
    } catch (error) {
      if (state === origin && writes.get(threadId) === write) toast('模型设置未能同步：' + error.message, 5200);
    } finally {
      if (writes.get(threadId) === write) {
        writes.delete(threadId);
        if (state === origin && threadId === modelThreadId() && state.threadModels.has(threadId)) renderModels();
      }
    }
  })();
}

export function saveThreadModel(threadId, options) {
  // 按需读取的模型选项还未返回时，不能用临时的 auto 覆盖已保存的强度。
  if (needsModelOptions(selectedModel())) return;
  const choice = {model:state.selectedModel, effort:$('#effortSelect').value};
  modelPreferences().save(threadId, choice, options);
  if (threadId && choice.model) syncThreadModel(threadId, choice, !options?.manual);
}

export function deleteThreadModel(threadId) {
  modelPreferences().remove(threadId);
}

async function chooseModel(model) {
  closeModelMenu();
  renderModels({model, previousEffort: $('#effortSelect').value});
  const selected = selectedModel(), threadId = modelThreadId();
  toast(`模型：${modelDisplay(selected)}`);
  if (selected?.loading) await selected.loading;
  if (selected === selectedModel() && threadId === modelThreadId()) saveThreadModel(threadId, {manual: true});
}

function syncModelLabel() {
  const model = selectedModel();
  const compact = document.documentElement.classList.contains('mobile-device');
  $('#modelLabel').textContent = modelDisplay(model, compact);
  $('#effortLabel').textContent = needsModelOptions(model)
    ? (model.loading ? '加载中' : '请重选模型')
    : reasoningLabel($('#effortSelect').value, true)
}

window.addEventListener('easy-baton:layout-change', () => {
  if (state.models.length) syncModelLabel();
});

export function updateContextUsage(threadId, tokenUsage) {
  if (!threadId) return;
  if (tokenUsage === null) {
    state.tokenUsage.delete(threadId);
  } else {
    const contextWindow = tokenUsage?.modelContextWindow, usedTokens = tokenUsage?.last?.totalTokens;
    const tokens = state.config.capabilities.cacheUsage && tokenUsage?.tokens;
    if (!tokens && (!Number.isFinite(contextWindow) || contextWindow <= 0 || !Number.isFinite(usedTokens) || usedTokens < 0)) return;
    state.tokenUsage.set(threadId, {contextWindow, usedTokens, tokens, model:tokenUsage.model});
  }
  if (threadId === state.active?.id) renderContextUsage();
}

function renderContextUsage() {
  const indicator = $('#contextUsage');
  const threadId = state.active?.id;
  const usage = state.tokenUsage.get(threadId);
  // 原生历史记录只有模型名和用量。模型列表可能比会话更晚返回。
  const contextWindow = usage?.contextWindow || (usage?.model && state.models.find(m => m.model === usage.model)?.contextWindow);
  const used = usage?.usedTokens;
  const percent = Number.isFinite(contextWindow) && contextWindow > 0 && Number.isFinite(used)
    ? Math.min(100, used / contextWindow * 100) : null;
  const rounded = Math.round(percent);
  const summary = percent != null
    ? `已用 ${rounded}%，剩余 ${100 - rounded}%\n${used.toLocaleString('zh-CN')} / ${contextWindow.toLocaleString('zh-CN')} tokens`
    : Number.isFinite(used) ? `已用 ${used.toLocaleString('zh-CN')} tokens，模型上限未知`
    : usage?.tokens ? '上下文已压缩，下一次回复后更新' : '暂未收到当前会话的上下文用量';
  indicator.hidden = !threadId;
  $('#contextUsageLabel').textContent = percent != null ? rounded + '%' : '—';
  indicator.style.setProperty('--context-percent', String(percent ?? 0));
  indicator.classList.toggle('high', percent >= 80);
  indicator.setAttribute('aria-label', '上下文用量，' + summary);
  indicator.dataset.tooltip = '上下文用量\n' + summary;
  if ($('#usageDialog').open) {
    $('#usageThread').hidden = !threadId;
    $('#usageThreadId').textContent = threadId || '';
    $('#usageContext').textContent = summary;
    if (state.config.capabilities.cacheUsage) renderAgentUsage($('#usageDetails'));
  }
  if (state.config.capabilities.cacheUsage && !$('#toolsMenu').hidden) renderAgentUsage($('#sidebarUsageDetails'));
}

function menuTitle(text, back = false) {
  return `<div class="model-menu-title-row">${back ? `<button type="button" class="model-menu-back" id="modelMenuBack" aria-label="返回">${icon('chevronLeft')}</button>`: ''}<div class="model-menu-title">${escapeHtml(text)}</div></div>`
}

function renderModelMenuMain() {
  const menu = $('#modelMenu'), model = selectedModel(), effort = $('#effortSelect');
  menu.innerHTML = `<div class="model-menu-view model-menu-view-main">${menuTitle('思考强度')}<div class="model-menu-list" data-model-menu-efforts></div><div class="model-menu-separator"></div><button type="button" class="model-submenu-button" id="modelSubmenuButton"><span>模型</span><span class="model-submenu-value">${escapeHtml(modelDisplay(model))}</span>${icon('chevronRight')}</button></div>`;
  const list = menu.querySelector('[data-model-menu-efforts]');
  for (const option of effort.options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'model-effort-row';
    button.disabled = needsModelOptions(model);
    button.dataset.value = option.value;
    button.setAttribute('aria-checked', String(option.selected));
    button.innerHTML = `<span>${escapeHtml(option.textContent)}</span><span class="model-check">${option.selected ? icon('check') : ''}</span>`;
    button.onclick = () => chooseEffort(option.value);
    list.append(button)
  }
  menu.querySelector('#modelSubmenuButton').onclick = renderModelSubmenu
}

function renderModelSubmenu() {
  const menu = $('#modelMenu');
  menu.innerHTML = `<div class="model-menu-view model-menu-view-models">${menuTitle('模型', true)}<div class="model-menu-list model-list"></div></div>`;
  menu.querySelector('#modelMenuBack').onclick = renderModelMenuMain;
  const list = menu.querySelector('.model-list');
  for (const model of state.models) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'model-option';
    button.role = 'menuitemradio';
    button.dataset.model = model.model;
    button.setAttribute('aria-checked', String(model.model === state.selectedModel));
    button.innerHTML = `<span class="model-option-copy"><strong>${escapeHtml(modelDisplay(model))}</strong>${model.description ? `<small>${escapeHtml(model.description)}</small>`: ''}</span><span class="model-check">${model.model === state.selectedModel ? icon('check') : ''}</span>`;
    button.onclick = () => chooseModel(model.model);
    list.append(button)
  }
}

function chooseEffort(value) {
  const effort = $('#effortSelect');
  if (![...effort.options].some(option => option.value === value)) return;
  effort.value = value;
  syncModelLabel();
  closeModelMenu();
  toast(`思考强度：${reasoningLabel(value)}`);
  saveThreadModel(modelThreadId(), {manual: true});
}

$('#effortSelect').onchange = event => chooseEffort(event.target.value);

function openModelMenu(view = 'main') {
  if (view === 'models') renderModelSubmenu(); else renderModelMenuMain();
  $('#modelMenu').hidden = false;
  $('#modelButton').setAttribute('aria-expanded', 'true')
}

function toggleModelMenu() {
  const menu = $('#modelMenu');
  if (menu.hidden) openModelMenu(); else closeModelMenu()
}

function closeModelMenu() {
  const menu = $('#modelMenu');
  menu.hidden = true;
  $('#modelButton').setAttribute('aria-expanded', 'false')
}

// 已声明权限的入口必须使用它自己的策略。未完成加载时不能按默认权限发起请求。
function permissionPolicy() {
  if (!state.config.capabilities.permissions) return null;
  if (!features.permissions) throw new Error('权限设置尚未就绪，请稍后重试');
  return features.permissions;
}

export const permissionThreadPolicy = () => permissionPolicy()?.permissionThreadPolicy() ?? {};
export const permissionTurnPolicy = cwd => permissionPolicy()?.permissionTurnPolicy(cwd) ?? {};
export const loadPermissionProfiles = options => features.permissions?.loadPermissionProfiles(options);
export const syncPermissionControl = () => features.permissions?.syncPermissionControl();
export const closePermissionMenu = () => features.permissions?.closePermissionMenu();
export const togglePermissionMenu = () => features.permissions?.togglePermissionMenu();
export const setPermissionMode = mode => features.permissions?.setPermissionMode(mode);
export const setPermissionProfiles = profiles => features.permissions?.setPermissionProfiles(profiles);
export const selectedPermission = () => features.permissions?.selectedPermission();
export const renderPermissionMenu = () => features.permissions?.renderPermissionMenu();

export {
  closeModelMenu,
  openModelMenu,
  renderContextUsage,
  renderModelMenuMain,
  renderModels,
  syncModelLabel,
  toggleModelMenu
};
