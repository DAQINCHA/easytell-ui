import { icon as uiIcon } from "../ui/icons.js";
import { detectCodeLanguage, highlightCode } from "./code-highlight.js";

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const ESC_RE = /[&<>"']/;
const ESC_G_RE = /[&<>"']/g;

export function escapeHtml(value) {
  const s = String(value);
  return ESC_RE.test(s) ? s.replace(ESC_G_RE, (ch) => ESCAPES[ch]) : s;
}

// A failed outer label may still contain valid links. Pair brackets once,
// otherwise each inner '[' would rescan the entire remainder of the label.
function replaceLinks(input, renderLink) {
  const first = input.indexOf("[");
  if (first < 0 || !input.includes("](", first) || !input.includes(")", first)) return input;
  const ends = new Uint32Array(input.length), labels = [], urls = [];
  for (let i = first; i < input.length; i++) {
    const c = input[i];
    if (c === "[") labels.push(i);
    else if (c === "]" && labels.length) ends[labels.pop()] = i;
    else if (c === "(") urls.push(i);
    else if (c === ")" && urls.length) ends[urls.pop()] = i;
    else if (c <= " ") urls.length = 0;
  }
  let out = "", start = 0;
  for (let open = first; open !== -1; open = input.indexOf("[", Math.max(open + 1, start))) {
    const mid = ends[open];
    if (!mid) break;
    if (input[mid + 1] !== "(" || !ends[mid + 1]) continue;
    const end = ends[mid + 1], image = open > start && input[open - 1] === "!";
    out += input.slice(start, image ? open - 1 : open);
    out += renderLink(image, input.slice(open + 1, mid), input.slice(mid + 2, end));
    start = end + 1;
  }
  return out + input.slice(start);
}

// Only the renderer emits markup. User text and link
// attributes are escaped separately, and code is never interpreted as a link.
function inlineText(raw, { link, replaceCitations, citation, breaks }) {
  const tokens = [];
  const token = html => "\0" + (tokens.push(html) - 1) + "\0";
  const restore = text => text.replace(/\0(\d+)\0/g, (_, n) => tokens[n]);
  let text = raw.replaceAll("\0", "\uFFFD").replace(/`([^`\n]+)`/g,
    (_, code) => token("<code>" + escapeHtml(code) + "</code>"));
  if (replaceCitations) {
    text = replaceCitations(text, path => {
      const html = citation(path);
      return html && token(html);
    });
  }
  text = replaceLinks(text, (image, label, url) => {
    const safeLabel = restore(escapeHtml(label));
    if (url.includes("\0") || (image && label.includes("\0"))) return token(safeLabel);
    return token(link(url, safeLabel, image, label));
  });
  text = text.replace(/(^|[\s(])((?:https?:\/\/)[^\s\0<>"')\]]+)/gi,
    (_, lead, url) => lead + token(link(url, escapeHtml(url), false, url)));
  text = escapeHtml(text)
    .replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  return restore(breaks ? text.replaceAll("\n", "<br>") : text);
}

function codeBlock(code, lang) {
  const language = lang || detectCodeLanguage(code);
  const label = escapeHtml(language || '代码');
  return '<div class="code-block">' +
    `<div class="code-toolbar" data-language="${label}">` +
    '<button class="code-copy" type="button" title="复制代码" aria-label="复制代码">' +
    uiIcon('copy') + '<span aria-live="polite">复制</span></button></div>' +
    `<pre><code class="language-${escapeHtml(language || 'text')}">` +
    highlightCode(code, language, escapeHtml) + '</code></pre></div>';
}

const indentOf = (line) => { const m = line.match(/^[ \t]*/); return m ? m[0].replace(/\t/g, "  ").length : 0; };

function stripIndentCols(line, cols) {
  let col = 0, idx = 0;
  while (idx < line.length && col < cols) {
    if (line[idx] === "\t") col += 2;
    else if (line[idx] === " ") col += 1;
    else break;
    idx += 1;
  }
  return line.slice(idx);
}

function splitRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let cur = "", inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "`") { inCode = !inCode; cur += ch; }
    else if (ch === "|" && !inCode) { cells.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/;
const isTableStart = (lines, i) => i + 1 < lines.length && lines[i].includes("|") && lines[i + 1].includes("-") && TABLE_SEP_RE.test(lines[i + 1]);
const checkboxify = (html) => html.replace(/^\[ \]\s+/, '<span class="task-box"></span>').replace(/^\[[xX]\]\s+/, '<span class="task-box done"></span>');

/** Parse normalized source into top-level blocks with exact character offsets for incremental streaming. */
function parseBlocksWithOffsets(norm, options, baseOffset = 0, depth = 0) {
  const inline = raw => inlineText(raw, options);
  const nested = text => depth >= 24 ? escapeHtml(text) : renderMarkdown(text, options, depth + 1);
  const lines = norm.split("\n");
  const starts = new Array(lines.length);
  for (let idx = 0, off = baseOffset; idx < lines.length; idx += 1) {
    starts[idx] = off;
    off += lines[idx].length + 1;
  }
  const blocks = [];
  let para = [], paraStart = -1, i = 0;

  const flush = () => {
    if (!para.length) return;
    blocks.push({start:paraStart, html:"<p>" + inline(para.join("\n")) + "</p>"});
    para = [];
    paraStart = -1;
  };

  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(`{3,}|~{3,})\s*([^\s]*)(.*)$/);
    if (fence && !(fence[1][0] === "`" && (fence[2] + fence[3]).includes("`"))) {
      flush();
      const start = starts[i], marker = fence[1][0], size = fence[1].length;
      const lang = (fence[2] || "").replace(/[^\w+#.-]/g, "");
      const closeRe = new RegExp(`^\\s*\\${marker}{${size},}\\s*$`);
      const body = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) { body.push(lines[i]); i += 1; }
      if (i < lines.length) i += 1;
      blocks.push({ start, html: codeBlock(body.join("\n"), lang) });
      continue;
    }
    if (!line.trim()) { flush(); i += 1; continue; }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flush();
      const start = starts[i], lv = heading[1].length;
      i += 1;
      blocks.push({ start, html: `<h${lv}>${inline(heading[2].replace(/\s+#+\s*$/, ""))}</h${lv}>` });
      continue;
    }
    if (/^\s*([-*_])\s*(?:\1\s*){2,}$/.test(line)) {
      flush();
      const start = starts[i];
      i += 1;
      blocks.push({ start, html: "<hr>" });
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const start = starts[i], quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, "")); i += 1; }
      blocks.push({ start, html: "<blockquote>" + nested(quote.join("\n")) + "</blockquote>" });
      continue;
    }
    if (isTableStart(lines, i)) {
      flush();
      const start = starts[i], head = splitRow(lines[i]), rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) { rows.push(splitRow(lines[i])); i += 1; }
      let html = '<div class="table-wrap"><table><thead><tr>';
      for (const cell of head) html += "<th>" + inline(cell) + "</th>";
      html += "</tr></thead><tbody>";
      for (const row of rows) {
        html += "<tr>";
        for (let c = 0; c < head.length; c += 1) html += "<td>" + inline(row[c] ?? "") + "</td>";
        html += "</tr>";
      }
      blocks.push({ start, html: html + "</tbody></table></div>" });
      continue;
    }
    if (/^[ \t]*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      const start = starts[i], baseIndent = indentOf(line), ordered = /^\s*\d+[.)]\s+/.test(line), items = [];
      while (i < lines.length) {
        const cur = lines[i], m = cur.match(/^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/);
        if (!m) break;
        const ind = m[1].replace(/\t/g, "  ").length;
        if (ind < baseIndent) break;
        if (ind === baseIndent) { items.push({ text: m[3], nested: [] }); i += 1; continue; }
        if (!items.length) break;
        items[items.length - 1].nested.push(stripIndentCols(cur, Math.min(ind, baseIndent + 2)));
        i += 1;
      }
      const tag = ordered ? "ol" : "ul";
      let html = "<" + tag + ">";
      for (const it of items) {
        html += "<li>" + checkboxify(inline(it.text)) + (it.nested.length ? nested(it.nested.join("\n")) : "") + "</li>";
      }
      blocks.push({ start, html: html + "</" + tag + ">" });
      continue;
    }
    if (paraStart === -1) paraStart = starts[i];
    para.push(line);
    i += 1;
  }
  flush();
  return blocks;
}

const normalize = source => String(source ?? "").replace(/\r\n?/g, "\n");

export function renderMarkdown(source, options, depth = 0) {
  return parseBlocksWithOffsets(normalize(source), options, 0, depth).map(b => b.html).join("");
}

// Only append operations can reuse earlier blocks. A replacement could
// change the preceding paragraph into a table by editing the separator.
export function renderMarkdownIncremental(source, options, prev) {
  const norm = normalize(source);
  if (prev?.norm === norm) return {state:prev, prefixCount:prev.blocks.length};
  const old = prev?.blocks || [];
  let prefixCount = old.length > 2 && norm.startsWith(prev.norm) ? old.length - 2 : 0;
  const offset = prefixCount ? old[prefixCount].start : 0;
  const tail = parseBlocksWithOffsets(norm.slice(offset), options, offset);
  const blocks = prefixCount ? old.slice(0,prefixCount).concat(tail) : tail;
  while (prefixCount < old.length && blocks[prefixCount]?.html === old[prefixCount].html) prefixCount++;
  return {state:{norm, blocks}, prefixCount};
}

/** Patch a `.markdown` DOM container incrementally, preserving completed prefix nodes in place. */
export function patchMarkdownEl(container, source, options, cwd) {
  const prev = container.__mdCwd === cwd ? container.__mdState : null;
  const prevCount = prev ? prev.blocks.length : 0;
  const { state, prefixCount } = renderMarkdownIncremental(source, options, prev);
  const blocks = state.blocks;
  const d = container.ownerDocument;
  const kids = prev && prefixCount > 0 && d ? container.children : null;

  if (kids && kids.length === prevCount) {
    const tmp = d.createElement("div");
    let curLen = kids.length;
    for (let k = prefixCount; k < blocks.length; k += 1) {
      tmp.innerHTML = blocks[k].html;
      const nextNode = tmp.firstElementChild;
      if (!nextNode) continue;
      if (k < curLen) kids[k].replaceWith(nextNode);
      else { container.appendChild(nextNode); curLen += 1; }
    }
    while (curLen > blocks.length) { container.lastElementChild?.remove(); curLen -= 1; }
  } else {
    container.innerHTML = blocks.map((b) => b.html).join("");
  }
  container.__mdCwd = cwd;
  container.__mdState = state;
}
