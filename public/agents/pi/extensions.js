import { $, state, toast } from "../../app/ui/context.js";
import { closeComposerAutocomplete, submitting } from "../../app/composer/input.js";
import { resizePrompt } from "../../app/connection/sync.js";

let editorRequest = 0;
function fillExtensionDraft({threadId, text}) {
  if (!threadId || threadId !== state.active?.id || typeof text !== 'string') return;
  const source = state.events, request = ++editorRequest;
  function fill() {
    if (source !== state.events || threadId !== state.active?.id || request !== editorRequest) return;
    // 扩展可能先于命令发送回执到达。等原命令从输入框清掉，并保护已开始的新草稿。
    if (submitting) return setTimeout(fill, 80);
    const field = $('#prompt');
    if (field.value || state.composerMentions.length) return toast('输入框已有草稿，未覆盖为扩展提供的内容');
    closeComposerAutocomplete();
    field.value = text;
    resizePrompt();
  }
  fill();
}

export function onNotification(method, p) {
  if (method === 'agent/editorText') return fillExtensionDraft(p);
  if (method === 'agent/notice') {
    if (!p.threadId || p.threadId === state.active?.id) {
      state.lastNotice = p;
      toast(p.text, 4500);
    }
  }
}

export function dispose() {
  editorRequest++;
}
