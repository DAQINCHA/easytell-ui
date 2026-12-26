import { agentFetch, agentStorage } from "../../app/connection/access.js";
import { icon } from "../../app/ui/icons.js";
import {
  createReviewPreferences,
  parseUnifiedDiff,
  splitDiffHunk,
  unifiedDiffFromFileChanges
} from "./diff.js";
import { $, escapeHtml, icons, state, toast } from "../../app/ui/context.js";
import { openReviewPanel, setSidePanelView } from "../../app/ui/panels.js";
import { shortPath } from "../../app/threads/list.js";

export const stylesheet = new URL("./review.css", import.meta.url).href;

const reviewPreferences = createReviewPreferences();
let reviewPatchState = 'undo';
let reviewFrame = null;
export let applyingPatch = false;

function resetReviewState() {
  state.turnDiffs.clear();
  state.activeReview = null;
  reviewPatchState = 'undo';
  $('#reviewTab').hidden = true;
  $('#changeList').replaceChildren();
  if (!$('#reviewPanelContent').hidden) setSidePanelView('launcher', '新标签页');
  renderChanges()
}

function diffForTurn(turnId) {
  return state.turnDiffs.get(turnId) || null
}

function recordTurnReview(turnId, raw, source = 'fileChange') {
  if (!state.config.capabilities.review || !turnId || !raw) return null;
  const review = parseUnifiedDiff(raw);
  if (!review.hasChanges) return null;
  review.turnId = turnId;
  review.source = source;
  state.turnDiffs.set(turnId, review);
  state.activeReview = review;
  $('#reviewTab').hidden = false;
  scheduleReviewRender();
  return review
}

function syncTurnReviewFromItems(turnId) {
  if (diffForTurn(turnId)?.source === 'native') return;
  const items = state.activityItems.get(turnId);
  const changes = items ? [...items.values()].flatMap(item =>
    item?.type === 'fileChange' && Array.isArray(item.changes) ? item.changes : []) : [];
  if (!recordTurnReview(turnId, unifiedDiffFromFileChanges(changes))) scheduleReviewRender();
}

function scheduleReviewRender() {
  if (reviewFrame !== null) return;
  // 刷新前面板仍显示上一次的差异，避免误撤销新一轮的内容。
  $('#reviewPatch').disabled = true;
  reviewFrame = requestAnimationFrame(renderChanges);
}

function saveReviewPreferences() {
  agentStorage.setItem('easy-baton-review-preferences', JSON.stringify(reviewPreferences))
}

function reviewLineHtml(line) {
  if (!line) return '<div class="review-line empty"><span class="review-sign"></span><code></code></div>';
  return `<div class="review-line ${line.type}"><span class="review-sign">${line.type === 'add' ? '+' : line.type === 'delete' ? '−' : ' '}</span><code>${escapeHtml(line.text)}</code></div>`
}

function reviewHunkHtml(hunk) {
  if (reviewPreferences.mode === 'split') {
    return `<div class="review-split-lines">${splitDiffHunk(hunk).map(row => `<div class="review-split-row"><div class="review-side old">${reviewLineHtml(row.left)}</div><div class="review-side new">${reviewLineHtml(row.right)}</div></div>`).join('')}</div>`
  }
  return `<div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div>`
}

function syncReviewControls(review) {
  const has = !!review?.hasChanges;
  $('#reviewMode').disabled = !has;
  $('#reviewWrap').disabled = !has;
  $('#reviewExpand').disabled = !has;
  $('#reviewPatch').disabled = applyingPatch || !has || !state.active?.id || !review?.turnId;
  $('#reviewMode').title = reviewPreferences.mode === 'unified' ? '切换到并排差异' : '切换到统一差异';
  $('#reviewWrap').title = reviewPreferences.wrap ? '关闭自动换行' : '启用自动换行';
  $('#reviewExpand').title = reviewPreferences.expanded ? '折叠所有差异' : '展开所有差异';
  $('#reviewPatch').title = reviewPatchState === 'undo' ? '撤销更改' : '重新应用更改';
  $('#reviewPatch').innerHTML = icon(reviewPatchState === 'undo' ? 'undo' : 'redo')
}

function renderChanges() {
  if (reviewFrame !== null) cancelAnimationFrame(reviewFrame);
  reviewFrame = null;
  const list = $('#changeList'), review = state.activeReview || [...state.turnDiffs.values()].at(-1) || null;
  $('#changeCount').textContent = review?.hasChanges ? review.fileCount : state.changes.size;
  if ($('#sidePanel').hidden || $('#reviewPanelContent').hidden) return;
  list.dataset.mode = reviewPreferences.mode;
  list.classList.toggle('wrap', reviewPreferences.wrap);
  if (review?.hasChanges) {
    $('#changeSummary').textContent = `${review.fileCount} 个文件已更改`;
    $('#reviewStats').innerHTML = `<span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span>`;
    list.innerHTML = '';
    for (const file of review.files) {
      const section = document.createElement('section');
      section.className = 'review-file';
      section.dataset.path = file.path;
      section.innerHTML = `<button class="review-file-head" aria-expanded="${reviewPreferences.expanded}">${icon('chevronDown', 'review-chevron')}<span class="review-file-name">${escapeHtml(shortPath(file.path))}</span><span class="review-file-stats"><span class="plus">+${file.linesAdded}</span><span class="minus">−${file.linesDeleted}</span></span></button><div class="review-hunks"${reviewPreferences.expanded ? '' : ' hidden'}></div>`;
      const body = section.querySelector('.review-hunks');
      for (const hunk of file.hunks) {
        const h = document.createElement('div');
        h.className = 'review-hunk';
        h.innerHTML = `<div class="review-hunk-head">${escapeHtml(hunk.header)}</div>${reviewHunkHtml(hunk)}`;
        body.append(h)
      }
      list.append(section)
    }
    syncReviewControls(review);
    return
  }
  $('#reviewStats').textContent = '';
  $('#changeSummary').textContent = state.changes.size ? `${state.changes.size} 个文件已更改`: '暂无更改';
  list.innerHTML = '';
  for (const [path, ch] of state.changes) {
    const el = document.createElement('div');
    el.className = 'change-item';
    el.innerHTML = `<div class="change-path">${icons.file}<span>${escapeHtml(shortPath(path))}</span></div><div class="change-stats"><span class="plus">+${ch.additions || 0}</span> <span class="minus">−${ch.deletions || 0}</span></div>`;
    list.append(el)
  }
  if (!state.changes.size) list.innerHTML = '<div class="panel-empty">会话中的文件更改会显示在这里。</div>';
  syncReviewControls(null)
}

async function applyActiveReviewPatch() {
  const origin = state, review = state.activeReview, threadId = state.active?.id;
  if (!state.config.capabilities.review || applyingPatch || !review?.turnId || !threadId) return;
  const current = () => state === origin && state.active?.id === threadId && state.activeReview === review;
  applyingPatch = true;
  const action = reviewPatchState, button = $('#reviewPatch');
  button.disabled = true;
  button.innerHTML = icon('loaderCircle', 'review-loading');
  try {
    const response = await agentFetch('/api/review/patch', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({threadId, turnId: review.turnId, action})
    }), result = await response.json();
    if (!current()) return;
    if (!response.ok) throw new Error(result.error || '无法应用更改');
    reviewPatchState = action === 'undo' ? 'reapply' : 'undo';
    toast(action === 'undo' ? '更改已撤销' : '更改已重新应用')
  } catch (error) {
    if (current()) toast(error.message);
  } finally {
    if (state === origin) {
      applyingPatch = false;
      syncReviewControls(state.activeReview);
    }
  }
}

export function mount(signal) {
  let saved;
  try { saved = JSON.parse(agentStorage.getItem('easy-baton-review-preferences')); }
  catch { /* 旧偏好损坏时保留默认值。 */ }
  Object.assign(reviewPreferences, createReviewPreferences(saved || {}));
  $('#reviewTab').addEventListener('click', () => openReviewPanel(state.activeReview), {signal});
  $('#reviewPatch').addEventListener('click', applyActiveReviewPatch, {signal});
  for (const [id, key] of [['reviewMode', 'mode'], ['reviewWrap', 'wrap'], ['reviewExpand', 'expanded']]) {
    $('#' + id).addEventListener('click', () => {
      reviewPreferences[key] = key === 'mode'
        ? (reviewPreferences.mode === 'unified' ? 'split' : 'unified')
        : !reviewPreferences[key];
      saveReviewPreferences();
      renderChanges();
    }, {signal});
  }
  $('#changeList').addEventListener('click', event => {
    const button = event.target.closest('.review-file-head');
    if (!button) return;
    const open = button.getAttribute('aria-expanded') === 'true';
    button.setAttribute('aria-expanded', String(!open));
    button.nextElementSibling.hidden = open;
  }, {signal});
}

export function dispose() {
  applyingPatch = false;
  resetReviewState();
  $('#reviewStats').textContent = '';
  $('#changeSummary').textContent = '暂无更改';
  $('#changeCount').textContent = '0';
}

export {
  applyActiveReviewPatch,
  diffForTurn,
  recordTurnReview,
  renderChanges,
  resetReviewState,
  reviewLineHtml,
  reviewPreferences,
  saveReviewPreferences,
  syncTurnReviewFromItems
};

function inlineFileChangeDiff(change) {
  const raw = unifiedDiffFromFileChanges([change]), review = parseUnifiedDiff(raw);
  if (!review.hasChanges) {
    const diff = change.diff || change.unified_diff || '';
    return diff ? `<pre>${escapeHtml(diff)}</pre>`: ''
  }
  return `<div class="file-change-inline-diff">${review.files.flatMap(file => file.hunks.map(hunk => `<div class="file-change-inline-hunk"><div class="review-hunk-head">${escapeHtml(hunk.header)}</div><div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div></div>`)).join('')}</div>`
}

export function renderFileChangeOutput(out, item, data, legacy) {
  out.dataset.outputKind = 'file-change';
  out.className = 'activity-output file-change-output';
  const changes = item.changes || [];
  if (!changes.length) {
    out.innerHTML = `<div class="file-change-progress ${data.active ? 'loading-shimmer' : ''}">${escapeHtml(legacy || (data.active ? '正在等待补丁详情…' : '无补丁详情'))}</div>`;
    return
  }
  out.innerHTML = changes.map(change => {
    const path = change.path || change.filePath || '已更改的文件', kind = typeof change.kind === 'string' ? change.kind : change.kind?.type || 'update';
    return `<section class="file-change-output-item"><div class="file-change-output-head">${icon('fileDiff')}<span>${escapeHtml(shortPath(path))}</span><small>${escapeHtml(({add:'新增', delete:'删除', update:'修改', move:'移动'})[kind] || kind)}</small></div>${inlineFileChangeDiff(change)}</section>`
  }).join('')
}
