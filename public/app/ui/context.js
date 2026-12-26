import { agentStorage, config } from "../connection/access.js";
import { icon as uiIcon } from "./icons.js";
import { formatAge, uiError } from "./i18n.js";

const $ = (s) => document.querySelector(s);
const initialState = () => ({
  library: {pins: [], branches: [], templates: []},
  queues: new Map(),
  unread: new Map(),
  imageViewerReturnFocus: null,
  historyScrollTop: 0,
  readingHistory: false,
  resumePosition: null,
  resumeSidebar: null,
  threadListSignature: '',
  events: null,
  rpcId: 1,
  threads: new Map(),
  active: null,
  models: [],
  threadModels: new Map(),
  modelWrites: new Map(),
  selectedModel: '',
  workspaceContext: null,
  projectless: false,
  planMode: Boolean(config.capabilities.plan && agentStorage.getItem('webui-plan') === 'true'),
  permissionMode: agentStorage.getItem('easy-baton-permission-mode') || 'default',
  permissionProfiles: [],
  composerMentions: [],
  turnWindow: null,
  tokenUsage: new Map(),
  items: new Map(),
  turns: new Map(),
  activities: new Map(),
  activityItems: new Map(),
  sideTasks: new Map(),
  dividers: new Map(),
  changes: new Map(),
  requestCards: new Map(),
  liveQuestions: new Map(),
  turnDiffs: new Map(),
  activeReview: null,
  account: null,
  connected: false,
  recovering: false,
  turnRevision: 0,
  config
});

let state = initialState();

export function resetAgentState() {
  const {templates} = state.library;
  state = initialState();
  state.library.templates = templates;
}

const icons = {
  chevron: uiIcon('chevronRight', 'activity-chevron'),
  terminal: uiIcon('terminal'),
  file: uiIcon('file'),
  check: uiIcon('check'),
};

export function hasComposerInput() {
  return Boolean($('#prompt').value.trim()) ||
    state.composerMentions.some(item => item.source === 'skill' || item.source === 'attachment');
}

function scrollBottom() {
  const origin = state, threadId = state.active?.id;
  requestAnimationFrame(() => {
    if (state !== origin || threadId !== state.active?.id) return;
    const root = $('#conversation');
    if (!state.readingHistory) root.scrollTop = root.scrollHeight;
  });
}

function escapeHtml(v = '') {
  return String(v).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]))
}

function toast(text, duration = 2200) {
  const e = $('#toast');
  e.textContent = uiError(text);
  e.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => e.classList.remove('show'), duration)
}

export { toast, $, escapeHtml, formatAge, icons, scrollBottom, state };
