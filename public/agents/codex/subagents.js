import { icon as uiIcon } from "../../app/ui/icons.js";
import { $, escapeHtml, state } from "../../app/ui/context.js";
import { openThread } from "../../app/threads/history.js";

export const stylesheet = new URL("./subagents.css", import.meta.url).href;

function sideTaskStatus(item, threadId) {
  const agent = item.agentsStates?.[threadId];
  if (agent?.status) return agent.status;
  if (item.type === 'subAgentActivity') return item.kind === 'interrupted' ? 'interrupted' : 'running';
  return item.status === 'failed' ? 'errored' : item.status === 'completed' ? 'completed' : 'running'
}

export function updateSideTasks(item) {
  if (item.type === 'collabAgentToolCall') {
    for (const threadId of item.receiverThreadIds || []) {
      const previous = state.sideTasks.get(threadId) || {};
      state.sideTasks.set(threadId, {
        ...previous,
        threadId,
        prompt: item.prompt || previous.prompt || '',
        model: item.model || previous.model || '',
        reasoningEffort: item.reasoningEffort || previous.reasoningEffort || '',
        status: sideTaskStatus(item, threadId),
        message: item.agentsStates?.[threadId]?.message || previous.message || ''
      })
    }
  } else if (item.type === 'subAgentActivity') {
    const previous = state.sideTasks.get(item.agentThreadId) || {};
    state.sideTasks.set(item.agentThreadId, {
      ...previous,
      threadId: item.agentThreadId,
      agentPath: item.agentPath || previous.agentPath || '',
      status: sideTaskStatus(item, item.agentThreadId)
    })
  }
  renderSideTasks()
}

export function renderSideTasks() {
  const list = $('#sideTaskList');
  if (!list) return;
  list.innerHTML = '';
  for (const task of state.sideTasks.values()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'side-task-card';
    button.dataset.threadId = task.threadId;
    const status = task.status || 'running';
    const statusLabel = {
      running:'运行中', inProgress:'运行中', completed:'已完成', interrupted:'已中断',
      errored:'出错', failed:'失败', shutdown:'已关闭', pendingInit:'等待启动', notFound:'未找到'
    }[status] || status;
    button.innerHTML = `${uiIcon('messageSquare')}<span class="side-task-copy"><strong>${escapeHtml(task.agentPath || task.model || '子任务')}</strong><small>${escapeHtml(task.message || task.prompt || task.threadId)}</small></span><span class="side-task-status ${escapeHtml(status)}">${escapeHtml(statusLabel)}</span>`;
    button.onclick = async() => {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      await openThread(task.threadId, {
        id: task.threadId,
        name: task.agentPath || task.model || '子任务',
        preview: task.prompt || task.message || '',
        cwd: state.active?.cwd || state.config.defaultCwd,
        source: 'local',
        sideTask: true
      });
      if (button.isConnected) {
        button.disabled = false;
        button.removeAttribute('aria-busy')
      }
    };
    list.append(button)
  }
  if (!state.sideTasks.size) list.innerHTML = '<div class="side-task-empty">此对话启动的子任务会显示在这里。</div>';
}

export function dispose() {
  $('#sideTaskList')?.replaceChildren();
}
