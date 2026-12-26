import { agentStorage } from "../../app/connection/access.js";
import { $, state, toast } from "../../app/ui/context.js";
import { syncPermissionControl } from "../../app/composer/models.js";
import { showQuestionRecord } from "../../app/messages/questions.js";
import { renderQueue } from "../../app/composer/queue.js";
import { refreshComposerPlaceholder } from "../../app/workspace/picker.js";

export function mount(signal) {
  $('#exitPlan').addEventListener('click', () => setPlanMode(false), {signal});
}

export function setPlanMode(active) {
  state.planMode = Boolean(active);
  agentStorage.setItem('webui-plan', String(state.planMode));
  refreshComposerPlaceholder();
  syncPermissionControl();
  renderQueue()
}

export function turnOptions() {
  const model = state.selectedModel;
  const effort = $('#effortSelect').value || null;
  if (!model) throw new Error('请等待模型加载完成');
  return {
    collaborationMode: {
      mode: state.planMode ? 'plan' : 'default',
      settings: { model, reasoning_effort: effort, developer_instructions: null }
    }
  };
}

// 计划模式的回答通过工具提交，不会形成一条用户消息。只在当前浏览器留存非保密内容。
const planKey = threadId => 'easy-baton-plan-answers:' + threadId;

function planAnswers(threadId) {
  try {
    const entries = JSON.parse(agentStorage.getItem(planKey(threadId)));
    if (Array.isArray(entries)) return entries;
  } catch {}
  return [];
}

export function showPlanAnswers(turnId, entries = planAnswers(state.active?.id)) {
  const stream = state.turns.get(turnId)?.querySelector('.turn-event-stream');
  if (!stream) return;
  for (const entry of entries) {
    if (entry.turnId !== turnId || stream.querySelector(`[data-plan-answer="${CSS.escape(entry.id)}"]`)) continue;
    const row = document.createElement('div');
    row.dataset.planAnswer = entry.id;
    showQuestionRecord(row, entry.questions, entry.values);
    stream.append(row);
  }
}

export function savePlanAnswer({id, params}, values) {
  const {threadId, turnId, itemId, questions} = params;
  if (!threadId || !turnId) return;
  const entries = planAnswers(threadId);
  entries.push({
    id:String(itemId ?? id), turnId,
    questions:questions.map(q => q.isSecret ? {title:q.title || q.question, isSecret:true} : q),
    values:values.map((value, index) => questions[index].isSecret ? null : value)
  });
  if (threadId === state.active?.id) showPlanAnswers(turnId, entries);
  try {
    agentStorage.setItem(planKey(threadId), JSON.stringify(entries));
  } catch {
    toast('回答已提交，浏览器无法保存这条计划问答。');
  }
}

export function deletePlanAnswers(threadId) {
  try { agentStorage.removeItem(planKey(threadId)) } catch {}
}
