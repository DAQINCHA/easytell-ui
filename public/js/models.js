import { agentStorage, tabSelection } from "./access.js";
import { codexIcon, codexIconSvg } from "../codex-icons.js";
import { createLatestRequestGate, createModelPreferences } from "../ui-core.js";
import { $, escapeHtml, state, toast } from "./context.js";
import { renderAgentUsage } from "./agent.js";
import { rpc } from "./bridge.js";
import { rememberedThreadId } from "./threads.js";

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
const permissionProfileRequestGate = createLatestRequestGate();
let permissionProfilesCwd, permissionProfilesReady = false;
export function resetAgentModels() {
  closeModelMenu();
  closePermissionMenu();
  permissionProfileRequestGate.next();
  permissionProfilesCwd = undefined;
  permissionProfilesReady = false;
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
  if (!state.planMode && waitingForProfile()) return '尚未读取已选权限，请打开权限菜单重试或重新选择';
  return '';
}

function renderModels(options) {
  const {model, effort, efforts} = modelPreferences().load(state.models, modelThreadId(), options);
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
      if (selected === selectedModel()) renderModels({model});
    }).catch(error => {
      if (selected === selectedModel()) toast(error.message);
    }).finally(() => {
      selected.loading = null;
      if (selected === selectedModel()) syncModelLabel();
    });
  }
  syncModelLabel();
  if (state.config.capabilities.cacheUsage) renderContextUsage();
  if (!$('#modelMenu').hidden) renderModelMenuMain();
}

export function saveThreadModel(threadId, options) {
  // 按需读取的模型选项还未返回时，不能用临时的 auto 覆盖已保存的强度。
  if (needsModelOptions(selectedModel())) return;
  modelPreferences().save(threadId, {model: state.selectedModel, effort: $('#effortSelect').value}, options);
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
  return `<div class="model-menu-title-row">${back ? `<button type="button" class="model-menu-back" id="modelMenuBack" aria-label="返回">${codexIcon('chevronLeft')}</button>`: ''}<div class="model-menu-title">${escapeHtml(text)}</div></div>`
}

function renderModelMenuMain() {
  const menu = $('#modelMenu'), model = selectedModel(), effort = $('#effortSelect');
  menu.innerHTML = `<div class="model-menu-view model-menu-view-main">${menuTitle('思考强度')}<div class="model-menu-list" data-model-menu-efforts></div><div class="model-menu-separator"></div><button type="button" class="model-submenu-button" id="modelSubmenuButton"><span>模型</span><span class="model-submenu-value">${escapeHtml(modelDisplay(model))}</span>${codexIcon('chevronRight')}</button></div>`;
  const list = menu.querySelector('[data-model-menu-efforts]');
  for (const option of effort.options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'model-effort-row';
    button.disabled = needsModelOptions(model);
    button.dataset.value = option.value;
    button.setAttribute('aria-checked', String(option.selected));
    button.innerHTML = `<span>${escapeHtml(option.textContent)}</span><span class="model-check">${option.selected ? codexIcon('check') : ''}</span>`;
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
    button.innerHTML = `<span class="model-option-copy"><strong>${escapeHtml(modelDisplay(model))}</strong>${model.description ? `<small>${escapeHtml(model.description)}</small>`: ''}</span><span class="model-check">${model.model === state.selectedModel ? codexIcon('check') : ''}</span>`;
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
const permissionModes = {
  default: {
    kind: 'legacy',
    label: '请求审批',
    description: '编辑工作区外的文件或使用互联网前始终请求许可',
    icon: 'shield',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandbox: 'workspace-write'
  },
  'guardian-approvals': {
    kind: 'legacy',
    label: '代我审批',
    description: '仅在检测到可能不安全的操作时请求许可',
    icon: 'shieldCheck',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'auto_review',
    sandbox: 'workspace-write'
  },
  'full-access': {
    kind: 'legacy',
    label: '完全访问权限',
    description: '不受限制地访问互联网和此电脑上的任意文件',
    icon: 'terminal',
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandbox: 'danger-full-access'
  },
};
const PERMISSION_PROFILE_PREFIX = 'profile:';
const RESERVED_PERMISSION_PROFILE_IDS = new Set(['default', 'guardian-approvals', 'full-access', 'custom']);

function permissionProfileCwd() {
  if (state.projectless) return null;
  const path = state.active?.cwd || state.workspaceContext?.cwd || tabSelection.getItem('easy-baton-project') || state.config.defaultCwd || null;
  return typeof path === 'string' && path.startsWith('~') ? state.config.home+path.slice(1) : path
}

function permissionProfileId(mode = state.permissionMode) {
  return String(mode || '').startsWith(PERMISSION_PROFILE_PREFIX) ? String(mode).slice(PERMISSION_PROFILE_PREFIX.length) : null
}

function waitingForProfile() {
  return state.config.capabilities.permissions && !state.config.team && permissionProfileId() && !permissionProfilesReady;
}

function autoReviewSupported() {
  return state.account?.type === 'chatgpt'
}

function permissionModeDefinition(mode = state.permissionMode) {
  if (permissionModes[mode]) return{mode, ...permissionModes[mode]};
  const profileId = permissionProfileId(mode), profile = profileId && state.permissionProfiles.find(item => item.id === profileId);
  return profile ? {
    kind: 'profile',
    mode,
    profileId,
    label: profile.id,
    description: profile.description || '自定义权限配置',
    icon: 'file',
    allowed: profile.allowed !== false
  } : null
}

function permissionModeAvailable(mode = state.permissionMode) {
  const selected = permissionModeDefinition(mode);
  if (!selected || selected.allowed === false) return false;
  if (mode === 'guardian-approvals') return autoReviewSupported();
  return true
}

function normalizePermissionMode() {
  if (waitingForProfile()) return;
  // Account type is loaded asynchronously. Do not forget the saved
  // auto-review choice while waiting for the first account response.
  if (!state.account && state.permissionMode === 'guardian-approvals') return;
  if (permissionModeAvailable()) return;
  state.permissionMode = 'default';
  agentStorage.setItem('easy-baton-permission-mode', 'default')
}

function selectedPermission() {
  normalizePermissionMode();
  return permissionModeDefinition() || {mode: 'default', ...permissionModes.default}
}

function setPermissionProfiles(profiles = []) {
  const seen = new Set;
  state.permissionProfiles = (Array.isArray(profiles) ? profiles : []).flatMap(profile => {
    if (!profile || typeof profile.id !== 'string') return[];
    const id = profile.id.trim(), key = id.toLocaleLowerCase();
    if (!id || id.startsWith(':') || RESERVED_PERMISSION_PROFILE_IDS.has(key) || seen.has(key)) return[];
    seen.add(key);
    return[{id, description: typeof profile.description === 'string' ? profile.description : '', allowed: profile.allowed !== false}]
  });
  normalizePermissionMode();
  syncPermissionControl()
}

async function loadPermissionProfiles({refresh = false} = {}) {
  if (!state.config.capabilities.permissions || !state.connected || state.config.team) return;
  const cwd = permissionProfileCwd();
  if (!refresh && cwd === permissionProfilesCwd) return;
  // null is a projectless task. undefined means no successful or pending request.
  permissionProfilesCwd = cwd;
  permissionProfilesReady = false;
  state.permissionProfiles = [];
  syncPermissionControl();
  const requestId = permissionProfileRequestGate.next();
  try {
    const result = await rpc('permissionProfile/list', {cwd, limit: 100});
    if (!permissionProfileRequestGate.isCurrent(requestId)) return;
    permissionProfilesReady = Array.isArray(result.data);
    if (!permissionProfilesReady) permissionProfilesCwd = undefined;
    setPermissionProfiles(result.data)
  } catch {
    if (!permissionProfileRequestGate.isCurrent(requestId)) return;
    permissionProfilesCwd = undefined;
    setPermissionProfiles([])
  }
}

function permissionThreadPolicy() {
  if (!state.config.capabilities.permissions) return {};
  if (state.planMode) return {sandbox: "read-only", approvalPolicy: "never"};
  const selected = selectedPermission();
  if (selected.kind === 'profile') return{permissions: selected.profileId};
  return{approvalPolicy: selected.approvalPolicy, approvalsReviewer: selected.approvalsReviewer, sandbox: selected.sandbox}
}

function permissionTurnPolicy(cwd) {
  if (state.planMode) return {sandboxPolicy: {type: "readOnly", networkAccess: false}, approvalPolicy: "never", permissions: null};
  const selected = selectedPermission();
  if (selected.kind === 'profile') return{permissions: selected.profileId, approvalPolicy: null, approvalsReviewer: null};
  const sandboxPolicy = selected.sandbox === 'danger-full-access' ? {type: 'dangerFullAccess'} : {type: 'workspaceWrite', writableRoots: cwd ? [cwd] : [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false};
  return{permissions: null, approvalPolicy: selected.approvalPolicy, approvalsReviewer: selected.approvalsReviewer, sandboxPolicy}
}

function renderPermissionMenu() {
  const list = $('#permissionOptions');
  if (!list) return;
  list.innerHTML = '';
  const modes = ['default'];
  if (autoReviewSupported()) modes.push('guardian-approvals');
  modes.push('full-access');
  for (const profile of state.permissionProfiles) modes.push(`${PERMISSION_PROFILE_PREFIX}${profile.id}`);
  for (const mode of modes) {
    const option = permissionModeDefinition(mode);
    if (!option) continue;
    const checked = mode === state.permissionMode, button = document.createElement('button');
    button.type = 'button';
    button.className = 'permission-option';
    button.dataset.permissionMode = mode;
    button.role = 'menuitemradio';
    button.disabled = option.allowed === false;
    button.setAttribute('aria-checked', String(checked));
    const description = option.allowed === false ? '受管理设置限制，无法使用' : option.description;
    button.innerHTML = `<span class="permission-option-icon">${codexIcon(option.icon)}</span><span class="permission-option-copy"><strong>${escapeHtml(option.optionLabel || option.label)}</strong><small>${escapeHtml(description)}</small></span><span class="permission-option-check">${checked ? codexIcon('check') : ''}</span>`;
    button.onclick = () => choosePermissionMode(mode);
    list.append(button)
  }
}

function syncPermissionControl() {
  if (!state.config.capabilities.permissions) return;
  const selected = selectedPermission();
  const current = state.planMode ? {mode: 'plan', icon: 'list', label: '计划模式'}
    : waitingForProfile() ? {mode: state.permissionMode, icon:'file', label:'等待读取权限'} : selected;
  const button = $('#modeButton');
  button.dataset.permissionMode = current.mode;
  $('#modeIcon').innerHTML = codexIconSvg(current.icon);
  button.querySelector('.control-label').textContent = current.label;
  button.classList.toggle('active', current.mode !== 'default');
  renderPermissionMenu()
}

function setPermissionMode(mode) {
  if (!state.config.capabilities.permissions || !permissionModeAvailable(mode)) return;
  const selected = permissionModeDefinition(mode);
  state.permissionMode = mode;
  agentStorage.setItem('easy-baton-permission-mode', mode);
  syncPermissionControl();
  closePermissionMenu();
  toast(selected.label)
}

function openPermissionMenu() {
  if (!state.config.capabilities.permissions) return;
  closeModelMenu();
  loadPermissionProfiles();
  syncPermissionControl();
  $('#permissionMenu').hidden = false;
  $('#modeButton').setAttribute('aria-expanded', 'true')
}

function closePermissionMenu() {
  const menu = $('#permissionMenu');
  menu.hidden = true;
  $('#modeButton').setAttribute('aria-expanded', 'false')
}

function togglePermissionMenu() {
  if ($('#permissionMenu').hidden) openPermissionMenu(); else closePermissionMenu()
}

function choosePermissionMode(mode) {
  closePermissionMenu();
  if (mode === 'full-access' && state.permissionMode !== 'full-access') {
    const dialog = $('#fullAccessDialog');
    if (!dialog.open) dialog.showModal();
    return
  }
  setPermissionMode(mode)
}

export {
  closeModelMenu,
  closePermissionMenu,
  loadPermissionProfiles,
  openModelMenu,
  permissionThreadPolicy,
  permissionTurnPolicy,
  renderContextUsage,
  renderModelMenuMain,
  renderModels,
  renderPermissionMenu,
  selectedPermission,
  setPermissionMode,
  setPermissionProfiles,
  syncModelLabel,
  syncPermissionControl,
  toggleModelMenu,
  togglePermissionMenu
};
