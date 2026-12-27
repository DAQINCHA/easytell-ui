import { agentStorage, tabSelection } from "../../app/connection/access.js";
import { icon, iconSvg } from "../../app/ui/icons.js";
import { createLatestRequestGate } from "../../app/ui/core.js";
import { $, createButton, escapeHtml, setExpanded, state, toast } from "../../app/ui/context.js";
import { rpc } from "../../app/connection/bridge.js";
import { closeModelMenu } from "../../app/composer/models.js";

export const stylesheet = new URL("./permissions.css", import.meta.url).href;

const permissionProfileRequestGate = createLatestRequestGate();
const modeKey = 'easy-baton-permission-mode';
const profilePrefix = 'profile:';
let permissionMode, permissionProfilesCwd, profiles;

export function mount(signal) {
  permissionMode = agentStorage.getItem(modeKey) || 'default';
  $('#modeButton').addEventListener('click', togglePermissionMenu, {signal});
  $('#confirmFullAccess').addEventListener('click', () => {
    $('#fullAccessDialog').close();
    setPermissionMode('full-access');
  }, {signal});
}

export function dispose() {
  permissionProfileRequestGate.next();
  permissionProfilesCwd = undefined;
  profiles = null;
  closePermissionMenu();
  $('#permissionOptions').replaceChildren();
}

const builtins = new Map([
  ['default', {
    label: '请求审批',
    description: '编辑工作区外的文件或使用互联网前始终请求许可',
    icon: 'shield',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandbox: 'workspace-write'
  }],
  ['guardian-approvals', {
    label: '代我审批',
    description: '仅在检测到可能不安全的操作时请求许可',
    icon: 'shieldCheck',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'auto_review',
    sandbox: 'workspace-write'
  }],
  ['full-access', {
    label: '完全访问权限',
    description: '不受限制地访问互联网和此电脑上的任意文件',
    icon: 'terminal',
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandbox: 'danger-full-access'
  }],
]);

function permissionProfileCwd() {
  if (state.projectless) return null;
  const path = state.active?.cwd || state.workspaceContext?.cwd || tabSelection.getItem('easy-baton-project') || state.config.defaultCwd || null;
  return typeof path === 'string' && path.startsWith('~') ? state.config.home+path.slice(1) : path
}

export function waitingForProfile() {
  return state.config.capabilities.permissions && !state.config.team &&
    !profiles && permissionMode?.startsWith(profilePrefix) && permissionMode.length > profilePrefix.length;
}

function availableOption(mode) {
  if (mode === 'guardian-approvals' && state.account?.type !== 'chatgpt') return;
  const option = builtins.get(mode) || profiles?.get(mode);
  return option?.allowed === false ? undefined : option;
}

function saveMode(mode) {
  permissionMode = mode;
  agentStorage.setItem(modeKey, mode);
}

function selectedPermission() {
  // 等待账号和工作区返回时，保留原选择。未加载的自定义权限仍由发送入口拦截。
  if (waitingForProfile()) return builtins.get('default');
  if (!state.account && permissionMode === 'guardian-approvals') return builtins.get(permissionMode);
  const selected = availableOption(permissionMode);
  if (selected) return selected;
  saveMode('default');
  return builtins.get('default');
}

export async function loadPermissionProfiles({refresh = false} = {}) {
  if (!state.config.capabilities.permissions || !state.connected || state.config.team) return;
  const cwd = permissionProfileCwd();
  if (!refresh && cwd === permissionProfilesCwd) return;
  // null is a projectless task. undefined means no successful or pending request.
  permissionProfilesCwd = cwd;
  profiles = null;
  syncPermissionControl();
  const requestId = permissionProfileRequestGate.next();
  const result = await rpc('permissionProfile/list', {cwd, limit:100}).catch(() => null);
  if (!permissionProfileRequestGate.isCurrent(requestId)) return;
  if (!Array.isArray(result?.data)) {
    permissionProfilesCwd = undefined;
    return;
  }
  profiles = new Map();
  const seen = new Set([...builtins.keys(), 'custom']);
  for (const profile of result.data) {
    if (typeof profile?.id !== 'string') continue;
    const id = profile.id.trim(), key = id.toLocaleLowerCase();
    if (!id || id.startsWith(':') || seen.has(key)) continue;
    seen.add(key);
    const description = typeof profile.description === 'string' && profile.description || '自定义权限配置';
    profiles.set(profilePrefix + id, {profileId:id, label:id, icon:'file', allowed:profile.allowed !== false, description});
  }
  syncPermissionControl();
}

export function permissionThreadPolicy() {
  if (!state.config.capabilities.permissions) return {};
  if (state.planMode) return {sandbox: "read-only", approvalPolicy: "never"};
  const selected = selectedPermission();
  if (selected.profileId) return{permissions: selected.profileId};
  return{approvalPolicy: selected.approvalPolicy, approvalsReviewer: selected.approvalsReviewer, sandbox: selected.sandbox}
}

export function permissionTurnPolicy(cwd) {
  if (state.planMode) return {sandboxPolicy: {type: "readOnly", networkAccess: false}, approvalPolicy: "never", permissions: null};
  const selected = selectedPermission();
  if (selected.profileId) return{permissions: selected.profileId, approvalPolicy: null, approvalsReviewer: null};
  const sandboxPolicy = selected.sandbox === 'danger-full-access' ? {type: 'dangerFullAccess'} : {type: 'workspaceWrite', writableRoots: cwd ? [cwd] : [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false};
  return{permissions: null, approvalPolicy: selected.approvalPolicy, approvalsReviewer: selected.approvalsReviewer, sandboxPolicy}
}

function renderPermissionMenu() {
  const list = $('#permissionOptions');
  if (!list) return;
  list.replaceChildren();
  for (const [mode, option] of [...builtins, ...(profiles || [])]) {
    if (mode === 'guardian-approvals' && !availableOption(mode)) continue;
    const checked = mode === permissionMode, button = createButton('permission-option');
    button.dataset.permissionMode = mode;
    button.role = 'menuitemradio';
    button.disabled = option.allowed === false;
    button.setAttribute('aria-checked', String(checked));
    const description = option.allowed === false ? '受管理设置限制，无法使用' : option.description;
    button.innerHTML = `<span class="permission-option-icon">${icon(option.icon)}</span><span class="permission-option-copy"><strong>${escapeHtml(option.label)}</strong><small>${escapeHtml(description)}</small></span><span class="permission-option-check">${checked ? icon('check') : ''}</span>`;
    button.onclick = () => choosePermissionMode(mode);
    list.append(button)
  }
}

export function syncPermissionControl() {
  if (!state.config.capabilities.permissions) return;
  const selected = selectedPermission();
  const mode = state.planMode ? 'plan' : permissionMode;
  const current = state.planMode ? {icon:'list', label:'计划模式'}
    : waitingForProfile() ? {icon:'file', label:'等待读取权限'} : selected;
  const button = $('#modeButton');
  button.dataset.permissionMode = mode;
  $('#modeIcon').innerHTML = iconSvg(current.icon);
  button.querySelector('.control-label').textContent = current.label;
  button.classList.toggle('active', mode !== 'default');
  renderPermissionMenu()
}

function setPermissionMode(mode) {
  const selected = availableOption(mode);
  if (!state.config.capabilities.permissions || !selected) return;
  saveMode(mode);
  syncPermissionControl();
  closePermissionMenu();
  toast(selected.label)
}

function openPermissionMenu() {
  if (!state.config.capabilities.permissions) return;
  closeModelMenu();
  loadPermissionProfiles();
  syncPermissionControl();
  setExpanded($('#modeButton'), $('#permissionMenu'), true);
}

export function closePermissionMenu() {
  setExpanded($('#modeButton'), $('#permissionMenu'), false);
}

function togglePermissionMenu() {
  if ($('#permissionMenu').hidden) openPermissionMenu(); else closePermissionMenu()
}

function choosePermissionMode(mode) {
  closePermissionMenu();
  if (mode === 'full-access' && permissionMode !== 'full-access') {
    const dialog = $('#fullAccessDialog');
    if (!dialog.open) dialog.showModal();
    return
  }
  setPermissionMode(mode)
}
