import { randomUUID } from "node:crypto";
import { questionKey } from "../../public/shared/agent-messages.js";

// Only the existing, authenticated administrator event stream subscribes here.
// Each adapter keeps its own task state even during a browser handoff.
export function createActivityFeed() {
  const sources = new Map();
  const clients = new Set();

  function publish(text) {
    for (const client of clients) {
      if (client.writableEnded || client.destroyed || !client.authenticated()) continue;
      client.write("data: " + text + "\n\n");
    }
  }

  function register(id, agent, options) {
    const activity = trackActivity(id, agent, options, publish);
    sources.set(id, {connect:agent.connect, activity});
    return activity;
  }

  function subscribe(client) {
    if (client.team || !client.authenticated()) return;
    for (const {connect, activity} of sources.values()) {
      // Connecting never resumes a thread or submits a task. A broken adapter
      // must not prevent the other adapters from publishing their snapshots.
      try { connect(); }
      catch { console.warn("[easytell-ui] Agent 连接失败"); }
      client.write("data: " + activity.snapshot() + "\n\n");
    }
    clients.add(client);
    client.once("close", () => clients.delete(client));
  }
  return {register, subscribe};
}

const validId = value => typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,256}$/.test(value);

function trackActivity(id, agent, {excluded, teamStarts}, publish) {
  const known = new Map(), rows = new Map();
  let recent = [], last = "";

  // No message, question, path, approval arguments or queue text in this view.
  function snapshot() {
    const running = [], waiting = [];
    let queued = 0;
    const cutoff = Date.now() - 5 * 60_000;
    const visible = threadId => rows.get(threadId)?.main === true && !excluded(threadId);
    // A quick turn can finish before its thread/read resolves. Preserve its
    // arrival position without letting an unverified task evict a main turn.
    recent = recent.filter(entry => entry.at >= cutoff);
    const completed = recent.filter(entry => visible(entry.threadId)).slice(-20);
    recent = recent.filter(entry => rows.get(entry.threadId)?.main === undefined || completed.includes(entry));
    const retained = new Set(recent.map(entry => entry.threadId));
    for (const [threadId, row] of rows) {
      if (!row.running && !row.requests.size && !row.questions.size && !row.queued && !retained.has(threadId)) {
        rows.delete(threadId);
        continue;
      }
      if (!visible(threadId)) continue;
      if (row.running) running.push({threadId, turnId:row.running});
      waiting.push(...row.requests.values(), ...row.questions.values());
      queued += row.queued;
    }
    return JSON.stringify({type:"host/activity", agent:id, status:agent.status.status,
      running, waiting, queued, recent:completed});
  }

  function changed() {
    const text = snapshot();
    if (text === last) return;
    last = text;
    publish(text);
  }

  function forget(threadId) {
    known.delete(threadId);
    if (!rows.delete(threadId)) return;
    recent = recent.filter(entry => entry.threadId !== threadId);
    changed();
  }

  function remember(thread) {
    const threadId = thread?.id;
    if (!validId(threadId) || excluded(threadId)) return;
    const main = thread.isMainThread === true && !thread.ephemeral;
    if (!main) forget(threadId);
    known.set(threadId, main);
    if (known.size > 512) known.delete(known.keys().next().value);
    const row = rows.get(threadId);
    if (row && row.main !== main) {
      row.main = main;
      changed();
    }
  }

  // Apply events synchronously in arrival order. Only publication waits for
  // identity. A read completing after archive or disconnect cannot revive a row.
  async function identify(threadId, row) {
    if (teamStarts.size) await Promise.all([...teamStarts]);
    const pending = () => rows.get(threadId) === row && row.main === undefined;
    if (!pending()) return;
    if (!excluded(threadId) && agent.status.status !== "disconnected") {
      try {
        const {thread} = await agent.request("thread/read", {threadId, includeTurns:false});
        if (pending() && thread?.id === threadId && !excluded(threadId)) return remember(thread);
      } catch { /* Never publish a session whose ownership is unknown. */ }
    }
    if (pending()) forget(threadId);
  }

  function get(threadId) {
    if (!validId(threadId) || excluded(threadId) || known.get(threadId) === false) return;
    let row = rows.get(threadId);
    if (!row) {
      row = {main:known.get(threadId), running:"", requests:new Map(), questions:new Map(), handled:new Set(), queued:0};
      rows.set(threadId, row);
      if (row.main === undefined) setImmediate(() => identify(threadId, row));
    }
    return row;
  }

  function queue(threadId, count) {
    const row = count ? get(threadId) : rows.get(threadId);
    if (!row || row.queued === count) return;
    row.queued = count;
    changed();
  }

  function wait({id, params = {}}, kind) {
    if (!validId(id) && !Number.isSafeInteger(id)) return;
    const {threadId, itemId = id} = params;
    const row = get(threadId);
    if (!row) return;
    const turnId = validId(params.turnId) ? params.turnId : row.running;
    if (validId(itemId)) {
      row.questions.delete(itemId);
      row.handled.add(itemId);
    }
    row.requests.set(id, {id, threadId, turnId, kind});
    changed();
  }

  function resolve(requestId) {
    for (const row of rows.values()) {
      if (row.requests.delete(requestId)) return changed();
    }
  }

  function question(row, threadId, turnId, item) {
    if (item.type !== "agentMessage" || ["failed", "interrupted", "declined"].includes(item.status) ||
        !validId(item.id) || !Array.isArray(item.questions) ||
        !item.questions.length || row.handled.has(item.id) || row.questions.has(item.id)) return;
    row.questions.set(item.id, {id:questionKey(threadId, item.id), threadId, turnId,
      kind:"waitingOnUserInput", itemQuestion:true});
  }

  function event(method, p = {}) {
    const {threadId, turnId, item, turn} = p;
    if (method === "serverRequest/resolved") return resolve(p.requestId);
    if (method === "thread/archived" || method === "thread/deleted") return forget(threadId);
    if (method === "thread/started") {
      if (!teamStarts.size) remember(p.thread);
      return;
    }
    if (!["turn/started", "turn/completed", "item/completed"].includes(method) || !validId(turnId)) return;
    if (method === "item/completed" && item?.type !== "userMessage" && !item?.questions?.length) return;
    const row = get(threadId);
    if (!row) return;
    if (method === "turn/started") {
      if (row.running === turnId) return;
      row.running = turnId;
      row.questions.clear();
      row.handled.clear();
      for (const [key, req] of row.requests) if (req.turnId && req.turnId !== turnId) row.requests.delete(key);
    } else if (row.running && row.running !== turnId) {
      return;
    } else if (method === "item/completed") {
      if (item.type === "userMessage") {
        for (const key of row.questions.keys()) row.handled.add(key);
        row.questions.clear();
      } else question(row, threadId, turnId, item);
    } else {
      // Retrying a branch can reuse a turn number. A fresh start
      // always gets a new completion ID, a repeated end event does not.
      if (!row.running && recent.some(entry => entry.threadId === threadId && entry.turnId === turnId)) return;
      row.running = "";
      row.requests.clear();
      if (turn.status === "completed") {
        const items = turn.items || [];
        const lastUser = items.findLastIndex(entry => entry.type === "userMessage");
        for (const [index, entry] of items.entries()) {
          if (index <= lastUser) row.questions.delete(entry.id);
          else question(row, threadId, turnId, entry);
        }
      } else row.questions.clear();
      if (turn.status === "completed" || turn.status === "failed") {
        recent.push({id:randomUUID(), threadId, turnId, status:turn.status, at:Date.now()});
      }
    }
    changed();
  }

  function disconnect() {
    for (const row of rows.values()) {
      if (row.running) row.questions.clear();
      row.running = "";
      row.requests.clear();
      row.handled.clear();
    }
    changed();
  }

  return {snapshot, changed, remember, event, queue, wait, resolve, forget, disconnect};
}
