function cleanDiffPath(value = "") {
  return value.replace(/^[ab]\//, "").replace(/\t.*$/, "");
}

export function parseUnifiedDiff(diff = "") {
  const files = [];
  let file = null;
  let hunk = null;
  let linesAdded = 0;
  let linesDeleted = 0;
  for (const raw of String(diff).split("\n")) {
    const git = raw.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (git) {
      file = { path: git[2], oldPath: git[1], linesAdded: 0, linesDeleted: 0, hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file && raw.startsWith("+++ ")) {
      file = { path: cleanDiffPath(raw.slice(4)), oldPath: "", linesAdded: 0, linesDeleted: 0, hunks: [] };
      files.push(file);
    }
    if (!file) continue;
    // Inside a hunk, "--- text" and "+++ text" are regular changed lines.
    if (!hunk && raw.startsWith("--- ")) { file.oldPath = cleanDiffPath(raw.slice(4)); continue; }
    if (!hunk && raw.startsWith("+++ ")) {
      const path = cleanDiffPath(raw.slice(4));
      file.path = path === "/dev/null" && file.oldPath ? file.oldPath : path;
      continue;
    }
    if (raw.startsWith("@@")) {
      hunk = { header: raw, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk || !raw) continue;
    let type = "context";
    if (raw.startsWith("+")) { type = "add"; file.linesAdded++; linesAdded++; }
    else if (raw.startsWith("-")) { type = "delete"; file.linesDeleted++; linesDeleted++; }
    else if (raw.startsWith("\\ No newline")) type = "meta";
    hunk.lines.push({ type, text: raw.slice(type === "add" || type === "delete" || type === "context" ? 1 : 0) });
  }
  return { hasChanges: files.length > 0 && (linesAdded + linesDeleted > 0), fileCount: files.length, linesAdded, linesDeleted, files };
}

function fileChangeKind(change = {}) {
  return typeof change.kind === "string" ? change.kind : change.kind?.type || "update";
}

export function turnFileChanges(items) {
  return (items || []).flatMap(item =>
    item?.type === "fileChange" && Array.isArray(item.changes) ? item.changes : []);
}

export function unifiedDiffFromFileChanges(changes = []) {
  const sections = [];
  for (const change of changes) {
    const path = String(change?.path || change?.filePath || "");
    const raw = String(change?.diff || change?.unified_diff || "");
    if (!path || !raw.trim() || /[\r\n]/.test(path)) continue;
    // git apply requires a final LF. Spaces at the end of a changed line are data.
    const diff = raw.endsWith("\n") ? raw : raw + "\n";
    if (/^diff --git /m.test(diff)) {
      sections.push(diff);
      continue;
    }
    const kind = fileChangeKind(change);
    const oldPath = kind === "add" ? "/dev/null" : `a/${path}`;
    const newPath = kind === "delete" ? "/dev/null" : `b/${path}`;
    const metadata = /^--- [^\n]*\n\+\+\+ /m.test(diff.split(/^@@/m, 1)[0])
      ? diff
      : `--- ${oldPath}\n+++ ${newPath}\n${diff}`;
    sections.push(`diff --git a/${path} b/${path}\n${metadata}`);
  }
  return sections.join("");
}

export function reviewSnapshot(snapshot, items) {
  const saved = snapshot?.reviewState;
  if (saved?.nativeDiff) return {diff:saved.nativeDiff, source:"native", saved};
  const turn = saved && snapshot.items;
  const changes = turnFileChanges(turn || items);
  // 一条文件事件的版本号不能代表已累计的多条改动。
  const complete = turn || (saved && items.includes(snapshot) && changes.length === snapshot.changes?.length);
  return {diff:unifiedDiffFromFileChanges(changes), source:"fileChange", saved:complete ? saved : undefined};
}

// Duplicate events must preserve the action and any pending operation.
// A complete turn takes precedence over a later partial file-change snapshot.
export function reviewVersion(previous, diff, source, saved) {
  if (previous?.source === "native" && source !== "native") return previous;
  if (!diff) return null;
  if (previous?.diff === diff && (!saved || (previous.revision === saved.revision && previous.action === saved.action))) {
    previous.source = source;
    return previous;
  }
  return {diff, source, action:saved?.action ?? "undo", revision:saved?.revision};
}

export function createReviewPreferences(value = {}) {
  return {
    mode: value.mode === "split" ? "split" : "unified",
    wrap: value.wrap === true,
    expanded: value.expanded !== false,
  };
}

export function splitDiffHunk(hunk = { lines: [] }) {
  const rows = [];
  const lines = hunk.lines || [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (line.type !== "delete" && line.type !== "add") {
      rows.push({ left: line, right: line });
      index++;
      continue;
    }
    const deletes = [];
    const adds = [];
    while (index < lines.length && lines[index].type === "delete") deletes.push(lines[index++]);
    while (index < lines.length && lines[index].type === "add") adds.push(lines[index++]);
    const count = Math.max(deletes.length, adds.length);
    for (let row = 0; row < count; row++) rows.push({ left: deletes[row] || null, right: adds[row] || null });
  }
  return rows;
}
