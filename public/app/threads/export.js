import { config } from '../connection/access.js';
import { localFileCitations } from '../../agents/registry.js';
import { readUserInput } from '../media/attachments.js';
import { agentMessageText } from '../../shared/agent-messages.js';
import { questionReplies } from '../messages/rendering.js';
import { escapeHtml, renderMarkdown } from '../messages/markdown.js';

const scope = '仅导出当前会话活动分支中你和助手的可见对话。思考过程、工具输出、图片和附件原件均未打包。';
const streaming = '导出时对话还在进行，最后一条回复可能不完整。';
const empty = '这个会话还没有可见的对话正文。';
const localNote = '（本地文件路径离线无法打开）';
const apiNote = '（页面接口链接已去掉，离线无效）';
const imageNote = '（图片未打包）';
const busy = new WeakSet();
const citationPatterns = Object.values(localFileCitations);

function time(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// 保留公开网页链接。离线文件不应携带 WebUI 的接口地址、文件引用或内嵌图片。
function linkNote(url, image) {
  if (image) return imageNote;
  if (/\/api\//i.test(url)) return apiNote;
  return /^(?:https?:\/\/|mailto:)/i.test(url) ? '' : localNote;
}

function portableLine(line, markdown) {
  // 匹配括号嵌套的目标，例如 [文件](./图(1).png)。行内代码按原文保留。
  const start = /`[^`]*`|(!?)\[([^\[\]]*)\]\(/g;
  let out = '', i = 0, match;
  while ((match = start.exec(line))) {
    out += line.slice(i, match.index);
    i = start.lastIndex;
    if (match[0][0] === '`') {
      out += match[0];
      continue;
    }
    let end = i, depth = 1;
    while (end < line.length && depth) {
      const c = line[end++];
      if (c === '\\') end++;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    if (depth) return out + line.slice(match.index);
    const note = linkNote(line.slice(i, end - 1).trim(), match[1]);
    out += note ? match[2] + note : line.slice(match.index, end);
    i = start.lastIndex = end;
  }
  return out + line.slice(i);
}

function portableText(text, markdown) {
  let fence = '';
  return text.replace(/\r\n?/g, '\n').split('\n').map(line => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && marker === line.trim()) fence = '';
      return line;
    }
    if (marker) {
      fence = marker;
      return line;
    }
    // 转贴的旧引用也要去掉本地路径，不能只处理当前启用的功能。
    let portable = portableLine(line, markdown);
    for (const pattern of citationPatterns) portable = portable.replace(pattern, localNote);
    const clean = portable
      .replace(/data:image\/[^;\s]+;base64,[A-Za-z0-9+/=]+/gi, imageNote)
      .replace(/(?:https?:\/\/[^/\s]+)?\/api\/[^\s<>"')\]]+/gi, apiNote);
    if (!markdown) return clean;
    // 禁止 Markdown 阅读器解释正文中的原生 HTML、引用式图片及链接定义。
    return clean.replace(/`[^`]*`|<|!\[/g, token => token === '<' ? '&lt;' : token === '![' ? '\\![' : token)
      .replace(/^(\s*)\[[^\]]+\]:\s*.+$/, '$1' + localNote);
  }).join('\n');
}

function visibleItem(item) {
  const {type} = item;
  if (type === 'userMessage') {
    const {text, files, other} = readUserInput(item.content);
    const notes = files.map(file => '（附件 ' + file.title + '，未打包）');
    if (other.some(part => /image/i.test(part.type))) notes.push(imageNote);
    return {type, text, notes, content:[{type:'text', text}]};
  }
  if (type === 'imageGeneration') return {type, text:'', notes:[imageNote]};
  if (type !== 'agentMessage' || item.status === 'failed') return;
  const {questions} = item;
  const content = Array.isArray(item.content) ? item.content : [];
  const notes = content.some(part => /image/i.test(part?.type)) ? [imageNote] : [];
  const text = questions?.length ? questions.map(q => q.title || q.question).join('\n')
    : agentMessageText({...item, content:Array.isArray(item.content)
      ? content.filter(part => !part?.type || /^(?:text|output_?text)$/i.test(part.type)) : item.content});
  return {type, text, notes, questions};
}

const css = `
:root{color-scheme:light dark}
body{max-width:760px;margin:0 auto;padding:32px 20px 64px;font:16px/1.7 system-ui,sans-serif;overflow-wrap:anywhere}
header{border-bottom:1px solid #8885;padding-bottom:12px}
h1{font-size:1.5rem}h2,header p,aside{font-size:.92rem;opacity:.8}
article{margin-top:24px}article h2{margin:0 0 8px}
.user{background:#708bb51c;border-radius:14px;padding:12px 16px}
article p{margin:.6em 0}.user p{margin:0}
pre,code,blockquote,th{background:#8882}pre,.table-wrap{overflow:auto}
pre{padding:16px;border-radius:10px}code{font: .9em/1.6 ui-monospace,monospace}
pre code{background:none}.code-toolbar{display:none}
blockquote{margin:12px 0;padding:4px 14px;border-left:3px solid #8888}
a{color:inherit}table{border-collapse:collapse}td,th{padding:6px 10px;border:1px solid #8885;text-align:left}
`;

function htmlMessage(text) {
  return renderMarkdown(text, {
    breaks:true,
    link(url, label, image) {
      const note = linkNote(url, image);
      return note ? label + note : `<a href="${escapeHtml(url)}" rel="noreferrer noopener">${label}</a>`;
    }
  });
}

const literal = value => value.replace(/[\\`*_[\]<>!]/g, '\\$&');

export async function buildSessionExport(thread, turns, format, agentName) {
  if (!['md', 'html'].includes(format)) throw new Error('未知导出格式');
  const markdown = format === 'md', messages = [];
  let active = thread.status?.type === 'active';
  for await (const turn of turns) {
    if (turn.status === 'inProgress') active = true;
    const rows = turn.items.map(visibleItem).filter(Boolean);
    if (!rows.length) continue;
    if (rows[0].type === 'userMessage') rows[0].when = time(turn.startedAtMs ?? turn.startedAt * 1000);
    if (rows.at(-1).type === 'agentMessage') rows.at(-1).when = time(turn.completedAtMs ?? turn.completedAt * 1000);
    messages.push(...rows);
  }
  // 问题和回答可能分属两页。沿用会话页面的配对规则，隐藏标为保密的回答。
  for (const {question, reply, values} of questionReplies(messages)) {
    if (question.questions.some(q => q.isSecret)) {
      reply.text = question.questions.map((q, i) => (q.title || q.question) + '：' +
        (q.isSecret ? '（内容已隐藏）' : values[i])).join('\n');
    }
  }
  const first = messages.find(m => m.type === 'userMessage');
  const raw = thread.name || first?.text || (first ? '附件' : thread.preview) || '未命名会话';
  const title = portableText(raw, false).replace(/\s+/g, ' ').trim().slice(0, 110) || '未命名会话';
  const stamp = time(Date.now());
  const meta = [agentName + ' · ' + stamp, scope, active && streaming].filter(Boolean);
  const blocks = [];
  for (const {type, text, notes, when} of messages) {
    if (!text.trim() && !notes.length) continue;
    const user = type === 'userMessage';
    const heading = [user ? '你' : agentName, when].filter(Boolean).join(' · ');
    const body = portableText(text, markdown);
    if (markdown) {
      blocks.push(['## ' + literal(heading), body, ...notes.map(literal)].filter(Boolean).join('\n\n'));
    } else {
      const extra = notes.map(note => '<aside>' + escapeHtml(note) + '</aside>').join('');
      blocks.push(`<article><h2>${escapeHtml(heading)}</h2><div class="${user ? 'user' : 'assistant'}">${htmlMessage(body)}${extra}</div></article>`);
    }
  }
  if (!blocks.length) blocks.push(markdown ? empty : '<p>' + empty + '</p>');
  const body = markdown
    ? ['# ' + literal(title), ...meta.map(value => '> ' + literal(value)), ...blocks].join('\n\n') + '\n'
    : `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><style>${css}</style></head>
<body><header><h1>${escapeHtml(title)}</h1>${meta.map(value => '<p>' + escapeHtml(value) + '</p>').join('')}</header>
<main>${blocks.join('\n')}</main></body></html>\n`;
  const stem = Array.from(title.replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/^[. ]+/, '').trim())
    .slice(0, 48).join('') || '会话';
  return {body, filename:stem + '-' + stamp.slice(0, 10) + '.' + format,
    type:(markdown ? 'text/markdown' : 'text/html') + ';charset=utf-8'};
}

// 先记住最后一轮，再从头读取。避免导出期间追加的新消息改变分页位置。
// 逐页提取正文，不把图片和工具输出留在内存中，也不打开或恢复会话。
async function* readTurns(threadId, origin, rpc) {
  const list = params => {
    if (origin !== config) throw new DOMException('已切换 Agent', 'AbortError');
    return rpc('thread/turns/list', {threadId, ...params});
  };
  const latest = await list({sortDirection:'desc', itemsView:'summary', deferImages:true, limit:1});
  const [last] = latest.data;
  if (!last) return;
  const seen = new Set();
  let cursor = null;
  do {
    const page = await list({cursor, sortDirection:'asc', itemsView:'full', limit:12});
    for (const turn of page.data) {
      if (origin !== config) return;
      if (turn.id === last.id && last.nativeEntryId && turn.nativeEntryId !== last.nativeEntryId) {
        throw new Error('会话分支已更改');
      }
      yield turn;
      if (turn.id === last.id) return;
    }
    cursor = page.nextCursor;
    if (seen.has(cursor)) break;
    seen.add(cursor);
  } while (cursor);
  throw new Error('会话历史不完整');
}

export async function exportSession(thread, format) {
  const origin = config;
  if (!origin.capabilities.export) return false;
  const {state, toast} = await import('../ui/context.js');
  if (origin !== config) return false;
  if (busy.has(origin)) {
    toast('正在导出会话，请稍候');
    return false;
  }
  if (!state.connected || state.recovering) {
    toast('请等连接恢复后再导出');
    return false;
  }
  busy.add(origin);
  try {
    toast('正在读取会话历史…');
    const {rpc} = await import('../connection/bridge.js');
    const file = await buildSessionExport(thread, readTurns(thread.id, origin, rpc), format, origin.agent.name);
    if (origin !== config) return false;
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([file.body], {type:file.type}));
    try {
      link.href = url;
      link.download = file.filename;
      document.body.append(link);
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    toast('已开始下载' + (format === 'md' ? ' Markdown 文件' : '离线网页'));
    return true;
  } catch {
    if (origin === config) toast('未能完整导出会话，请刷新会话后重试');
    return false;
  } finally {
    busy.delete(origin);
  }
}
