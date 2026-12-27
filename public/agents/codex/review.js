import { agentFetch, agentStorage } from "../../app/connection/access.js";
import { icon } from "../../app/ui/icons.js";
import {
  createReviewPreferences,
  parseUnifiedDiff,
  reviewSnapshot,
  reviewVersion,
  splitDiffHunk,
  unifiedDiffFromFileChanges
} from "./diff.js";
import { $, element, escapeHtml, icons, state, toast } from "../../app/ui/context.js";
import { openReviewPanel, setSidePanelView } from "../../app/ui/panels.js";
import { shortPath } from "../../app/threads/list.js";

export const stylesheet = new URL("./review.css", import.meta.url).href;

const reviewPreferences = createReviewPreferences();
let reviewFrame = null;
export let applyingPatch = false;

function resetReviewState() {
  state.turnDiffs.clear();
  state.activeReview = null;
  $('#reviewTab').hidden = true;
  $('#changeList').replaceChildren();
  if (!$('#reviewPanelContent').hidden) setSidePanelView('launcher', '新标签页');
  renderChanges()
}

function diffForTurn(turnId) {
  return state.turnDiffs.get(turnId) || null
}

function recordTurnReview(turnId, raw, source = 'fileChange', saved) {
  if (!state.config.capabilities.review || !turnId || (!raw && source !== 'native')) return null;
  const previous = diffForTurn(turnId);
  const review = reviewVersion(previous, raw, source, saved);
  if (review === previous) return previous;
  if (review) Object.assign(review, parseUnifiedDiff(raw), {turnId});
  if (!review?.hasChanges) {
    state.turnDiffs.delete(turnId);
    if (state.activeReview === previous) state.activeReview = [...state.turnDiffs.values()].at(-1) || null;
    $('#reviewTab').hidden = !state.turnDiffs.size;
    scheduleReviewRender();
    return null;
  }
  state.turnDiffs.set(turnId, review);
  state.activeReview = review;
  $('#reviewTab').hidden = false;
  scheduleReviewRender();
  return review
}

function syncTurnReviewFromItems(turnId, snapshot) {
  if (diffForTurn(turnId)?.source === 'native' && !snapshot?.reviewState?.nativeDiff) return;
  const {diff, source, saved} = reviewSnapshot(snapshot, [...(state.activityItems.get(turnId)?.values() || [])]);
  if (!recordTurnReview(turnId, diff, source, saved)) scheduleReviewRender();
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
  $('#reviewPatch').disabled = applyingPatch || !has || !state.active?.id || !review?.turnId || !review.revision;
  $('#reviewMode').title = reviewPreferences.mode === 'unified' ? '切换到并排差异' : '切换到统一差异';
  $('#reviewWrap').title = reviewPreferences.wrap ? '关闭自动换行' : '启用自动换行';
  $('#reviewExpand').title = reviewPreferences.expanded ? '折叠所有差异' : '展开所有差异';
  const redo = review?.action === 'reapply';
  $('#reviewPatch').title = has && !review.revision ? '等待服务端确认改动版本' : redo ? '重新应用更改' : '撤销更改';
  $('#reviewPatch').innerHTML = icon(redo ? 'redo' : 'undo')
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
      const section = element('section', 'review-file');
      section.dataset.path = file.path;
      section.innerHTML = `<button class="review-file-head" aria-expanded="${reviewPreferences.expanded}">${icon('chevronDown', 'review-chevron')}<span class="review-file-name">${escapeHtml(shortPath(file.path))}</span><span class="review-file-stats"><span class="plus">+${file.linesAdded}</span><span class="minus">−${file.linesDeleted}</span></span></button><div class="review-hunks"${reviewPreferences.expanded ? '' : ' hidden'}></div>`;
      const body = section.querySelector('.review-hunks');
      for (const hunk of file.hunks) {
        const h = element('div', 'review-hunk');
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
    const el = element('div', 'change-item');
    el.innerHTML = `<div class="change-path">${icons.file}<span>${escapeHtml(shortPath(path))}</span></div><div class="change-stats"><span class="plus">+${ch.additions || 0}</span> <span class="minus">−${ch.deletions || 0}</span></div>`;
    list.append(el)
  }
  if (!state.changes.size) list.innerHTML = '<div class="panel-empty">会话中的文件更改会显示在这里。</div>';
  syncReviewControls(null)
}

async function applyActiveReviewPatch() {
  const origin = state, review = state.activeReview, threadId = state.active?.id;
  if (!state.config.capabilities.review || applyingPatch || !review?.turnId || !review.revision || !threadId) return;
  const current = () => state === origin && state.active?.id === threadId && state.activeReview === review;
  applyingPatch = true;
  const {action} = review, button = $('#reviewPatch');
  button.disabled = true;
  button.innerHTML = icon('loaderCircle', 'review-loading');
  try {
    const response = await agentFetch('/api/review/patch', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({threadId, turnId:review.turnId, action, revision:review.revision})
    }), result = await response.json();
    if (!response.ok) throw new Error(result.error || '无法应用更改');
    review.action = action === 'undo' ? 'reapply' : 'undo';
    if (current()) toast(action === 'undo' ? '更改已撤销' : '更改已重新应用')
  } catch (error) {
    if (current()) toast(error.message);
  } finally {
    if (state === origin) {
      applyingPatch = false;
      if (reviewFrame === null) syncReviewControls(state.activeReview);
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
