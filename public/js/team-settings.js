import { agentFetch, config } from "./access.js";
import { $, toast } from './context.js';
import { openFolderPicker } from './workspace.js';
import { setMobileSidebarOpen } from './panels.js';

export function editLabel(title, value, maxLength, save) {
  const dialog = $('#labelDialog'), input = $('#labelInput'), error = $('#labelError');
  const button = $('#labelForm button');
  $('#labelTitle').textContent = title;
  input.maxLength = maxLength;
  input.value = value;
  error.textContent = '';
  $('#labelForm').onsubmit = async event => {
    event.preventDefault();
    if (!input.value.trim()) { error.textContent = '请输入名称'; return input.focus(); }
    button.disabled = true;
    try {
      await save(input.value.trim());
      dialog.close();
    } catch (reason) { error.textContent = reason.message; }
    finally { button.disabled = false; }
  };
  dialog.showModal();
  input.select();
}

function action(label, run, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.onclick = run;
  return button;
}

function addressRow(host, port) {
  const row = document.createElement('div'), input = document.createElement('input'), label = document.createElement('span');
  label.textContent = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ? 'Tailscale' : '局域网';
  row.className = 'team-address';
  input.readOnly = true;
  input.value = 'http://' + (host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host) + ':' + port + '/';
  input.setAttribute('aria-label', label.textContent + '团队地址');
  input.onclick = () => input.select();
  const copy = action('复制地址', async () => {
    try { await navigator.clipboard.writeText(input.value); }
    catch {
      // Plain HTTP on the LAN may not provide navigator.clipboard.
      input.focus();
      input.select();
      if (!document.execCommand?.('copy')) return toast('已选中地址，请手动复制');
    }
    copy.textContent = '已复制';
    setTimeout(() => { copy.textContent = '复制地址'; }, 1600);
  });
  row.append(label, input, copy);
  return row;
}

export function initTeamSettings() {
  const dialog = $('#teamDialog'), form = $('#teamPasswordForm'), error = $('#teamError');
  const settings = $('#teamSettings'), toggle = $('#toggleTeam');
  const password = $('#teamPassword'), edit = $('#editTeamPassword');
  const agents = $('#teamAgents'), workspaceAgents = $('#teamWorkspaceAgents');
  let current, loading, workspaceAgent;

  function showPassword(show) {
    form.reset();
    form.hidden = !show;
    edit.setAttribute('aria-expanded', String(show));
    if (show) password.focus();
  }

  function warning(agent) {
    return agent.name + ' · ' + (agent.warning || '只向可信成员开放。成员共用服务账号和任务模板。');
  }

  function renderAgents(data) {
    const allowed = data.agents.filter(agent => agent.allowed);
    $('#teamWarning').textContent = allowed.map(warning).join('\n');
    agents.replaceChildren();
    for (const agent of data.agents) {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox';
      input.value = agent.id;
      input.checked = agent.allowed;
      input.disabled = agent.allowed && allowed.length === 1;
      if (input.disabled) label.title = '至少保留一个 Agent';
      input.onchange = async () => {
        const grant = input.checked;
        if (data.enabled) {
          const message = grant
            ? '允许团队使用 ' + agent.name + '？已登录的成员也会立即获得权限。' +
              (agent.workspaces.some(item => item.available) ? '' : '当前没有可用工作区，添加后成员才能使用。')
            : '收回团队的 ' + agent.name + ' 权限？将尝试停止该 Agent 的团队任务并清空待发队列，保留工作区设置和历史对话。其他 Agent 不受影响。';
          if (!confirm(message + '\n\n' + warning(agent))) {
            input.checked = agent.allowed;
            return;
          }
        }
        const ids = data.agents.filter(row => row.id === agent.id ? grant : row.allowed).map(row => row.id);
        if (!ids.length || !await change({action:'agents', agents:ids})) input.checked = agent.allowed;
      };
      label.append(input, agent.name);
      agents.append(label);
    }
  }

  function showWorkspaces(agent) {
    workspaceAgent = agent;
    for (const button of workspaceAgents.children) {
      button.setAttribute('aria-pressed', String(button.dataset.agent === agent.id));
    }
    $('#addTeamWorkspace').title = '为 ' + agent.name + ' 添加工作区';
    $('#teamWorkspaceHint').textContent = agent.allowed ? '' : agent.name + ' 尚未授权，配置工作区不会开放访问。';
    const list = $('#teamWorkspaceList');
    list.replaceChildren();
    if (!agent.workspaces.length) list.textContent = agent.allowed
      ? '尚未添加工作区，团队成员暂时无法使用 ' + agent.name + '。' : '尚未添加工作区。';
    const agentId = agent.id;
    for (const {id, name, path, available} of agent.workspaces) {
      const row = document.createElement('div'), title = document.createElement('strong');
      const detail = document.createElement('small'), buttons = document.createElement('div');
      row.className = 'team-root';
      title.textContent = name;
      if (id === agent.defaultId || !available) {
        const badge = document.createElement('span');
        badge.textContent = available ? '默认' : '目录不可用';
        title.append(badge);
      }
      detail.textContent = path;
      if (id !== agent.defaultId && available) buttons.append(action('设为默认', () => change({action:'default', agentId, id})));
      buttons.append(action('改名', () => editLabel(agent.name + ' 团队工作区名称', name, 80,
        name => submit({action:'rename', agentId, id, name}))));
      buttons.append(action('移除', () => {
        if (confirm('从 ' + agent.name + ' 移除团队工作区“' + name + '”？将尝试停止该工作区的团队任务并清空待发队列，保留文件和对话。')) {
          change({action:'remove', agentId, id});
        }
      }, 'destructive'));
      row.append(title, detail, buttons);
      list.append(row);
    }
  }

  function render(data) {
    current = data;
    settings.hidden = false;
    error.textContent = data.error;
    $('#teamStatus').textContent = data.online ? '团队访问已开启' : data.enabled ? '团队访问暂不可用' : '团队访问已关闭';
    toggle.textContent = data.enabled ? '关闭访问' : '开启访问';
    toggle.className = data.enabled ? 'destructive' : 'primary';
    edit.textContent = data.hasPassword ? '修改密码' : '设置密码';
    const hosts = data.addresses.map(host => ['0.0.0.0','::'].includes(host) ? location.hostname : host);
    $('#teamAddresses').replaceChildren(...hosts.map(host => addressRow(host, data.port)));
    if (!hosts.length) $('#teamAddresses').textContent = '当前服务仅监听本机。请先配置局域网监听地址。';
    renderAgents(data);
    workspaceAgents.replaceChildren();
    for (const agent of data.agents) {
      const button = action(agent.name, () => showWorkspaces(agent));
      button.dataset.agent = agent.id;
      button.setAttribute('aria-controls', 'teamWorkspaceList');
      const count = document.createElement('small');
      count.textContent = agent.workspaces.length;
      button.append(count);
      workspaceAgents.append(button);
    }
    const selected = workspaceAgent?.id || config.agent.id;
    showWorkspaces(data.agents.find(agent => agent.id === selected) || data.agents[0]);
  }

  async function submit(change) {
    settings.inert = true;
    error.textContent = change ? '' : '正在读取设置…';
    const request = loading = new AbortController();
    try {
      const response = await agentFetch('/api/team-settings', {
        signal:request.signal, cache:'no-store', ...(change && {
          method:'POST', headers:{'content-type':'application/json'},
          body:JSON.stringify({...change, revision:current.revision})
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '无法更新团队设置');
      if (loading === request) render(data);
    } finally { if (loading === request) settings.inert = false; }
  }

  async function change(params) {
    try { await submit(params); return true; }
    catch (reason) {
      if (reason.name !== 'AbortError') error.textContent = reason.message;
      return false;
    }
  }

  $('#manageTeam').hidden = false;
  $('#manageTeam').onclick = () => {
    setMobileSidebarOpen(false);
    workspaceAgent = null;
    settings.hidden = true;
    dialog.showModal();
    change();
  };
  dialog.onclose = () => { loading?.abort(); showPassword(false); };
  edit.onclick = () => showPassword(form.hidden);
  $('#cancelTeamPassword').onclick = () => showPassword(false);
  form.onsubmit = async event => {
    event.preventDefault();
    if (password.value !== $('#teamPasswordAgain').value) {
      error.textContent = '两次输入的密码不一致';
      return $('#teamPasswordAgain').select();
    }
    if (await change({action:'password', password:password.value})) {
      showPassword(false);
      error.textContent = current.online ? '密码已更新，团队成员需要重新登录。' : '密码已保存。';
    }
  };
  toggle.onclick = () => {
    if (current.enabled) {
      if (confirm('关闭团队访问？所有团队成员都会断开连接。系统会尝试停止团队任务，并清空待发队列。')) change({action:'disable'});
    } else if (!current.hasPassword || !form.hidden) {
      error.textContent = '请先保存团队密码。';
      if (form.hidden) showPassword(true);
      else password.focus();
    } else if (confirm('开启团队访问？团队成员将共用同一个密码和入口。\n\n' + $('#teamWarning').textContent)) {
      change({action:'enable'});
    }
  };
  $('#addTeamWorkspace').onclick = () => {
    const {id:agentId, name:agentName} = workspaceAgent;
    openFolderPicker(path => {
      editLabel(agentName + ' 团队工作区名称', path.split('/').filter(Boolean).at(-1) || path, 80,
        name => submit({action:'add', agentId, path, name}));
    }, agentId);
  };
}
