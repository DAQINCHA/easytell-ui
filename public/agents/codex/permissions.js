import { agentStorage, tabSelection } from "../../app/connection/access.js";
import { icon, iconSvg } from "../../app/ui/icons.js";
import { createLatestRequestGate } from "../../app/ui/core.js";
import { $, escapeHtml, state, toast } from "../../app/ui/context.js";
import { rpc } from "../../app/connection/bridge.js";
import { closeModelMenu } from "../../app/composer/models.js";

export const stylesheet = new URL("./permissions.css", import.meta.url).href;

const permissionProfileRequestGate = createLatestRequestGate();
let permissionProfilesCwd, permissionProfilesReady = false;

export function mount(signal) {
  $('#modeButton').addEventListener('click', togglePermissionMenu, {signal});
  $('#confirmFullAccess').addEventListener('click', () => {
    $('#fullAccessDialog').close();
    setPermissionMode('full-access');
  }, {signal});
}

export function dispose() {
  permissionProfileRequestGate.next();
  permissionProfilesCwd = undefined;
  permissionProfilesReady = false;
  closePermissionMenu();
  $('#permissionOptions').replaceChildren();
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
    button.innerHTML = `<span class="permission-option-icon">${icon(option.icon)}</span><span class="permission-option-copy"><strong>${escapeHtml(option.optionLabel || option.label)}</strong><small>${escapeHtml(description)}</small></span><span class="permission-option-check">${checked ? icon('check') : ''}</span>`;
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
  $('#modeIcon').innerHTML = iconSvg(current.icon);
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
  closePermissionMenu,
  loadPermissionProfiles,
  permissionThreadPolicy,
  permissionTurnPolicy,
  renderPermissionMenu,
  selectedPermission,
  setPermissionMode,
  setPermissionProfiles,
  syncPermissionControl,
  togglePermissionMenu,
  waitingForProfile
};
