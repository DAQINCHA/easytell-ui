import { initAgent } from "./js/agent.js";
import { initAgentActivity, refreshAgentActivity } from "./js/agent-activity.js";
import { config, selectAgent, tabSelection } from "./js/access.js";
import { captureDraft, saveDraftBeforeNavigation } from "./js/drafts.js";
import { resetAgentQuestions } from "./js/questions.js";
import { handleImageError } from "./js/reply-media.js";
import { initTeamSettings } from "./js/team-settings.js";
import { initTeamGroups, teamPage } from "./js/team-groups.js";
import { initShortcuts } from "./js/shortcuts.js";
import { openArchives } from "./js/archives.js";
import { initThreadSearch } from "./js/thread-search.js";
import { copyMessageText } from "./js/user-message.js";
import {
  activeThreadSyncTimer,
  recoverActiveThread,
  scheduleThreadListRefresh,
  syncComposerSubmitState,
  threadListTimer
} from "./js/sync.js";
import { brandMark } from "./brand.js";
import { hydrateCodexIcons } from "./codex-icons.js";
import { connect, disconnect, pendingEdits, reconnect, rpc, setStatus } from "./js/bridge.js";
import { canSwitchWithAttachments, compactThread, handlePromptInput, handlePromptKeydown, submitPrompt, submitting } from "./js/composer.js";
import { $, resetAgentState, scrollBottom, state, toast } from "./js/context.js";
import { openThread } from "./js/history.js";
import {
  closeModelMenu,
  closePermissionMenu,
  renderContextUsage,
  resetAgentModels,
  setPermissionMode,
  syncModelLabel,
  syncPermissionControl,
  toggleModelMenu,
  togglePermissionMenu
} from "./js/models.js";
import { initTaskNotifications, syncTaskNotifySettings } from "./js/notifications.js";
import {
  browserState,
  closeImageViewer,
  moveBrowserHistory,
  navigateBrowser,
  openFilePreview,
  openImageViewer,
  openReviewPanel,
  openUtilityPanel,
  resetAgentPanels,
  setMobileSidebarOpen,
  setSidePanelOpen,
  setSidePanelView,
  setSidebarSearchOpen,
  syncOverlayPanelMode
} from "./js/panels.js";
import { syncCompactHint } from "./js/queue.js";
import { initSideChat } from "./js/side-chat.js";
import { openVideoLink } from "./js/videos.js";
import { initMessageRail } from "./js/message-rail.js";
import {
  applyActiveReviewPatch,
  applyingPatch,
  renderChanges,
  reviewPreferences,
  saveReviewPreferences
} from "./js/review.js";
import {
  accountUsageRefreshTimer,
  initToolsMenu,
  loadAccount,
  loadAccountUsage,
  resetAgentSettings,
  scheduleAccountUsageRefresh,
  toggleAccountMenu
} from "./js/settings.js";
import { leaveAgentThreads, regenerateTitle, restoreAgentThreads, setAgentThreadTarget, startNewTask } from "./js/threads.js";
import {
  closeWorkspaceMenu,
  folderBrowse,
  loadFolders,
  openFolderPicker,
  refreshComposerPlaceholder,
  setWorkspace,
  toggleFolderFavorite,
  toggleWorkspaceMenu,
  useProjectless,
  useSelectedFolder
} from "./js/workspace.js";

for (const button of document.querySelectorAll('[data-dismiss]')) {
  button.onclick = () => button.closest('dialog').close();
}
$('.sidebar-footer-row').addEventListener('click', event => {
  if (!event.detail) return;
  const trigger = event.target.closest('[aria-haspopup="dialog"]');
  if (!trigger) return;
  const dialog = document.getElementById(trigger.getAttribute('aria-controls'));
  const close = dialog.querySelector('[data-dismiss]');
  if (document.activeElement === close) close.classList.add('pointer-opened');
});
for (const close of document.querySelectorAll('.tool-dialog [data-dismiss]')) {
  const restoreOutline = () => close.classList.remove('pointer-opened');
  close.addEventListener('blur', restoreOutline);
  close.addEventListener('keydown', restoreOutline);
}
initShortcuts();
initThreadSearch(openArchives);
$('#showArchives').onclick = () => openArchives();
$('#manageUploads').onclick = async () => {
  if (config.team || !config.capabilities.manageUploads) return;
  const origin = config;
  setMobileSidebarOpen(false);
  const {showUploads} = await import('./js/uploads.js');
  if (origin === config) showUploads();
};
initSideChat();
initMessageRail();
initToolsMenu();
$('#mobileNew').onclick = () => startNewTask();
$('#regenerateTitle').onclick = regenerateTitle;
// 壳在导航开始前就注册了这个通道，窗口脚本要等页面载入后才注入。
if (window.webkit?.messageHandlers?.shellLayout) {
  document.documentElement.classList.add('mac-shell');
  $('#sidebar').prepend($('.sidebar-product'));
}
// The installed Mac shell measures all topbar buttons on resize and sidebar
// transitions, but doesn't observe changes to the title text itself.
const titleLayout = new ResizeObserver(() => {
  if (window.__codexShell) window.dispatchEvent(new Event('resize'));
});
titleLayout.observe($('#threadTitle'));
titleLayout.observe($('#regenerateTitle'));
hydrateCodexIcons();
$('#sidebarBrandMark').innerHTML = brandMark();
$('#emptyBrandMark').innerHTML = brandMark('empty-brand-mark');

$('#newTab').onclick = () => setSidePanelView('launcher', '新标签页');
$('#reviewTab').onclick = () => openReviewPanel(state.activeReview);
$('#utilityTab').onclick = () => setSidePanelView($('#utilityTab').dataset.sidePanelTab, $('#utilityTab').textContent);
for (const action of document.querySelectorAll('[data-side-panel-action]')) action.onclick = () => action.dataset.sidePanelAction === 'review' ? openReviewPanel() : openUtilityPanel(action.dataset.sidePanelAction);
$('#browserAddressForm').onsubmit = event => {
  event.preventDefault();
  navigateBrowser($('#browserUrl').value)
};
$('#browserBack').onclick = () => moveBrowserHistory(-1);
$('#browserForward').onclick = () => moveBrowserHistory(1);
$('#browserRefresh').onclick = () => browserState.index >= 0 && navigateBrowser(browserState.history[browserState.index], {push: false});
$('#reviewMode').onclick = () => {
  reviewPreferences.mode = reviewPreferences.mode === 'unified' ? 'split' : 'unified';
  saveReviewPreferences();
  renderChanges()
};
$('#reviewWrap').onclick = () => {
  reviewPreferences.wrap = !reviewPreferences.wrap;
  saveReviewPreferences();
  renderChanges()
};
$('#reviewExpand').onclick = () => {
  reviewPreferences.expanded = !reviewPreferences.expanded;
  saveReviewPreferences();
  renderChanges()
};
$('#reviewPatch').onclick = applyActiveReviewPatch;
$('#composer').addEventListener('submit', submitPrompt);
$('#prompt').addEventListener('input', handlePromptInput);
$('#prompt').addEventListener('keydown', handlePromptKeydown);
$('#modelButton').addEventListener('click', toggleModelMenu);
$('#modeButton').onclick = togglePermissionMenu;
$('#confirmFullAccess').onclick = () => {
  $('#fullAccessDialog').close();
  setPermissionMode('full-access');
};
$('#newTask').onclick = () => startNewTask();
$('#composerProjectButton').onclick = toggleWorkspaceMenu;
$('#chooseNewWorkspace').onclick = openFolderPicker;
$('#projectlessOption').onclick = useProjectless;
$('#accountButton').onclick = () => toggleAccountMenu();
$('#folderGo').onclick = () => loadFolders($('#folderPathInput').value);
$('#folderPathInput').onkeydown = e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    loadFolders(e.currentTarget.value)
  }
};
$('#folderUp').onclick = () => loadFolders(folderBrowse.parent);
$('#folderHome').onclick = () => loadFolders(state.config.home);
$('#folderMounts').onclick = event => loadFolders(event.currentTarget.value);
$('#folderFavorite').onclick = toggleFolderFavorite;
$('#folderConfirm').onclick = useSelectedFolder;
document.addEventListener('error', handleImageError, true);
$('#closeImageViewer').onclick = closeImageViewer;
$('#imageViewerImage').onload = () => {
  $('#imageViewerImage').hidden = false;
  $('#imageViewerError').hidden = true
};
$('#imageViewerImage').onerror = () => {
  $('#imageViewerImage').hidden = true;
  $('#imageViewerError').hidden = false
};
$('#imageViewer').addEventListener('click', event => {
  if (event.target === event.currentTarget) closeImageViewer()
});
$('#imageViewer').addEventListener('close', () => {
  const image = $('#imageViewerImage');
  image.removeAttribute('src');
  $('#imageViewerOriginal').removeAttribute('href');
  $('#imageViewerDownload').removeAttribute('href');
  if (state.imageViewerReturnFocus?.isConnected) state.imageViewerReturnFocus.focus();
  state.imageViewerReturnFocus = null
});
$('#sidebarSearchButton').onclick = event => {
  event.stopPropagation();
  setSidebarSearchOpen($('#sidebarSearchPanel').hidden)
};
$('#sidebarSearchClose').onclick = () => {
  setSidebarSearchOpen(false);
  $('#sidebarSearchButton').focus();
};
function openUsage() {
  toggleAccountMenu(false);
  $('#usageDetails').replaceChildren();
  $('#usageDialog').showModal();
  renderContextUsage();
  syncCompactHint();
  loadAccountUsage();
}
$('#sidebarUsage').onclick = openUsage;
$('#contextUsage').onclick = openUsage;
$('#compactContext').onclick = () => {
  $('#usageDialog').close();
  compactThread();
};
initTaskNotifications(visitAgent);
initAgentActivity(visitAgent);
$('#accountLogout').onclick = async() => {
  if (!config.capabilities.account || $('#accountLogout').hidden) return;
  if (!confirm('确定退出登录吗？')) return;
  try {
    await rpc('account/logout');
    toggleAccountMenu(false);
    await loadAccount(true)
  } catch (error) {
    toast(error.message)
  }
};
let hiddenSince;
document.addEventListener('visibilitychange', () => {
  clearTimeout(threadListTimer);
  clearTimeout(activeThreadSyncTimer);
  clearTimeout(accountUsageRefreshTimer);
  if (document.hidden) {
    hiddenSince = Date.now();
  } else {
    syncTaskNotifySettings();
    scheduleAccountUsageRefresh();
    if (!state.connected || Date.now() - hiddenSince > 30000) return reconnect();
    scheduleThreadListRefresh(0);
    recoverActiveThread();
  }
});

$('#toggleSidePanel').onclick = () => setSidePanelOpen($('#sidePanel').hidden);
$('#closeSidePanel').onclick = () => setSidePanelOpen(false);
document.addEventListener('click', event => {
  const target = event.target instanceof Element ? event.target : null;
  const copy = target?.closest('button.code-copy');
  if (copy) {
    const code = copy.closest('.code-block').querySelector('pre code');
    void copyMessageText(copy, code.textContent);
    return;
  }
  const video = target?.closest('a[data-video-src]');
  if (video && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    openVideoLink(video);
    return;
  }
  const image = target?.closest('[data-image-src]');
  if (image) {
    event.preventDefault();
    openImageViewer(image.dataset.imageSrc, image.dataset.imageTitle || image.querySelector('img')?.alt || '图片', image.dataset.imagePath || '');
    return;
  }
  const citation = target?.closest('a[data-file-reference]');
  const preview = target?.closest('a[data-file-preview]');
  if (preview) {
    event.preventDefault();
    void openFilePreview(preview);
  }
  if (citation) {
    event.preventDefault();
  }
});
document.addEventListener('click', e => {
  const path = e.composedPath();
  if (!path.includes($('#workspacePicker'))) closeWorkspaceMenu();
  if (!path.includes($('#modelPicker'))) closeModelMenu();
  if (!path.includes($('#permissionPicker'))) closePermissionMenu();
  if (!path.includes($('#accountMenu')) && !path.includes($('#accountButton'))) toggleAccountMenu(false);
  if (!['#sidebarSearchPanel', '#sidebarSearchButton', '#threadSearchResults', '#archiveDialog'].some(selector => path.includes($(selector)))) {
    setSidebarSearchOpen(false);
  }
});
addEventListener('keydown', e => {
  if ($('dialog[open]:not(#imageViewer)')) return;
  if (e.key === 'Escape') {
    if ($('#imageViewer').open) {
      e.preventDefault();
      closeImageViewer();
      return
    }
    if (e.defaultPrevented) return;
    if (!$('#sidebarSearchPanel').hidden) {
      e.preventDefault();
      setSidebarSearchOpen(false);
      $('#sidebarSearchButton').focus();
      return
    }
    if (document.body.classList.contains('mobile-sidebar-open')) {
      e.preventDefault();
      setMobileSidebarOpen(false);
      return
    }
    closeModelMenu();
    closePermissionMenu();
    toggleAccountMenu(false);
    if (document.body.classList.contains('side-panel-open')) setSidePanelOpen(false);
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
    e.preventDefault();
    closeWorkspaceMenu();
    startNewTask()
  }
});
addEventListener('resize', syncOverlayPanelMode);

// 手动切换与通知跳转共用同一个入口，不能丢弃上传中的文件或待收回的草稿。
function visitAgent(agentId, threadId, workspaceId) {
  const same = agentId === config.agent.id;
  const entry = config.entrances.find(row => row.id === agentId);
  if (!same && (!entry || (config.team && threadId))) return false;
  if ($('dialog[open]')) {
    toast('请先关闭当前窗口再切换');
    return false;
  }
  if (same && !workspaceId && (!threadId || state.active?.id === threadId)) {
    setMobileSidebarOpen(false);
    if ($('#sidePanel').getAttribute('aria-modal') === 'true') setSidePanelOpen(false);
    state.readingHistory = false;
    scrollBottom();
    return true;
  }
  if (submitting || pendingEdits || applyingPatch) {
    toast('请等当前操作提交完成再切换');
    return false;
  }
  if (!canSwitchWithAttachments()) return false;
  // 团队仅知道获准入口的名称，目标工作区和可用功能由服务端重新核定。
  if (config.team && (!same || workspaceId)) {
    if (!saveDraftBeforeNavigation()) return false;
    location.assign(teamPage(entry || config.agent, workspaceId));
    return true;
  }
  if (same) {
    if ($('#sidePanel').getAttribute('aria-modal') === 'true') setSidePanelOpen(false);
    return openThread(threadId, {id:threadId});
  }
  captureDraft();
  disconnect();
  clearTimeout(threadListTimer);
  closeWorkspaceMenu();
  leaveAgentThreads();
  resetAgentQuestions();
  resetAgentModels();
  resetAgentSettings();
  $('#toast').classList.remove('show');

  selectAgent(entry);
  resetAgentState();
  resetAgentPanels();
  restoreAgentThreads();
  if (threadId) setAgentThreadTarget(threadId);
  syncTaskNotifySettings();
  startAgent();
  return true;
}

function boot() {
  if (config.team) initTeamGroups(id => visitAgent(config.agent.id, '', id));
  startAgent();
}

function startAgent() {
  syncOverlayPanelMode();
  initAgent();
  refreshAgentActivity();
  const team = $('#manageTeam');
  team.hidden = !config.teamManagement;
  if (config.teamManagement && !team.onclick) initTeamSettings();
  setStatus('connecting', '正在连接 ' + config.agent.name);
  if (config.team && !config.workspaceId) {
    $('#app').inert = true;
    $('#teamNotice').textContent = '暂无可用的工作区。管理员添加后，这里会自动打开。';
    $('#teamNotice').append($('#agentPicker'));
    $('#teamNotice').hidden = false;
    connect();
    return;
  }
  const savedProject = config.team ? null : tabSelection.getItem('easy-baton-project');
  syncPermissionControl();
  setWorkspace(config.projectless || savedProject === '~' ? null : savedProject || config.defaultCwd || '.');
  refreshComposerPlaceholder();
  syncModelLabel();
  renderContextUsage();
  syncComposerSubmitState();
  connect();
}
boot();
if (window.isSecureContext && 'serviceWorker' in navigator && !window.webkit?.messageHandlers?.shellLayout) {
  navigator.serviceWorker.register('/sw.js', {updateViaCache:'none'}).catch(() => {
    // Private browsing or browser policies may disable the offline page.
  });
}
