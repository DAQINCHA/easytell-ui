import { randomUUID } from "node:crypto";

// One owner per thread, independent of browser tabs and SSE connections.
// Prompts stay in memory. Never replay unconfirmed work after a process restart.
export function createTaskQueue({request, broadcast, workspace, approvals, releaseThread}) {
  const sessions = new Map();
  let connection = 0;

  // A delayed reply belongs to the connection and workspace that requested it.
  function check(s, origin) {
    if (s?.revoked) throw new Error("此工作区已移除");
    if (connection !== origin) throw new Error("连接已断开，请核对后继续");
  }

  function session(id) {
    if (!id || typeof id !== "string") throw new Error("未选择会话");
    if (!sessions.has(id)) {
      sessions.set(id, {threadId:id, items:[], paused:"", running:"", sending:"", compacting:false});
    }
    return sessions.get(id);
  }

  const queued = s => Boolean(s?.items.length || s?.compacting);

  function view(s) {
    return {
      threadId:s.threadId, paused:s.paused, sending:s.sending, compacting:s.compacting,
      items:s.items.map(({id, turn}) => ({
        id, plan:turn.collaborationMode?.mode === "plan",
        text:turn.input.find(item => item.type === "text")?.text?.slice(0, 160)
      }))
    };
  }

  function changed(s) {
    if (!s.revoked) broadcast({type:"host/queue", queue:view(s)});
  }

  // 同一会话的分支可能复用轮次编号。旧窗口的已读回执只能清掉它看到的那次完成。
  function setUnread(s, unreadId) {
    if (!s || s.unreadId === unreadId) return;
    s.unreadId = unreadId;
    broadcast({type:"host/unread", threadId:s.threadId, unreadId});
  }

  function markSeen(threadId, unreadId) {
    const s = sessions.get(threadId);
    if (unreadId && s?.unreadId === unreadId) setUnread(s, undefined);
  }

  function blocked(s) {
    if (s.compacting) return true;
    for (const req of approvals.values()) if (req.params?.threadId === s.threadId) return true;
    return false;
  }

  // Keep the writer for pending approvals and queued work. A tab can still
  // refer to a newly created thread after the CLI has taken a turn in it.
  function releaseIdle(s) {
    if (!releaseThread || !s.webTurn || s.running || s.sending || s.items.length || blocked(s) || s.revoked) return;
    s.webTurn = false;
    s.release = releaseThread(s.threadId).catch(() => {
      console.warn("[easytell-ui] 空闲会话释放失败");
    });
  }

  async function resume(params) {
    const s = sessions.get(params.threadId);
    const origin = connection;
    const release = s?.release;
    if (release) await release;
    check(s, origin);
    const result = await request("thread/resume", params);
    if (release && s.release === release) s.release = null;
    return result;
  }

  async function skills(cwd, forceReload = false) {
    const result = await request("skills/list", {cwds:[workspace(cwd)], forceReload});
    const listing = result.data?.[0];
    return (listing?.skills || []).filter(row => row.enabled !== false && row.name && row.path)
      .map(({name, path, kind, description, shortDescription}) => ({name, path, kind, description:shortDescription || description}));
  }

  async function prepare(params) {
    const cwd = workspace(params.cwd);
    if (!Array.isArray(params.input) || !params.input.length) throw new Error("请输入消息");
    const selected = params.input.filter(item => item.type === "skill");
    if (selected.length) {
      const available = await skills(cwd, true);
      if (selected.some(item => !available.some(row => row.name === item.name && row.path === item.path))) {
        throw new Error("技能已失效或不属于此工作区，请重新选择");
      }
    }
    return {...params, cwd};
  }

  function finishSending(s) {
    const report = s.sending !== "direct" || s.items.length;
    s.sending = "";
    if (!s.items.length) s.paused = "";
    if (report) changed(s);
    releaseIdle(s);
    // A quick completion can precede both the acknowledgement and the first enqueue.
    if (!s.running && !s.paused && s.items.length) setImmediate(() => drain(s));
  }

  async function start(s, params, id = "direct") {
    if (s.running || s.sending || blocked(s)) throw new Error("当前会话仍在执行，请加入队列");
    const origin = connection;
    s.sending = id;
    try {
      const turn = await prepare(params);
      check(s, origin);
      if (s.release) {
        await resume({threadId:s.threadId, excludeTurns:true});
        check(s, origin);
      }
      if (s.running || blocked(s) || (id !== "direct" && s.paused)) throw new Error("队列已暂停");
      const result = await request("turn/start", turn);
      if (s.revoked && result.turn?.id) {
        void request("turn/interrupt", {threadId:s.threadId, turnId:result.turn.id}).catch(() => {});
      }
      if (!s.revoked && origin === connection) {
        s.webTurn = true;
        if (result.turn?.id !== s.finished) s.running ||= result.turn?.id || "";
      }
      return result;
    } catch (error) {
      if (id === "direct" && s.items.length && !s.running) s.paused ||= "上条任务未确认，请检查后继续";
      throw error;
    } finally {
      if (id === "direct") finishSending(s);
    }
  }

  async function drain(s) {
    if (!s.items.length || s.paused || s.running || s.sending || blocked(s)) return;
    const item = s.items[0];
    try {
      const pending = start(s, item.turn, item.id);
      changed(s);
      await pending;
      s.items.shift();
    } catch (error) {
      s.paused = error.message;
    }
    // Unlock only after removing the acknowledged head. A withdrawal in
    // between would otherwise make shift() discard the next message.
    finishSending(s);
  }

  async function steer(s, params, expectedTurnId, queuedId = "") {
    const origin = connection;
    const {input} = await prepare(params);
    check(s, origin);
    if (blocked(s) || s.sending !== queuedId ||
        ((queuedId || s.running) && s.running !== expectedTurnId) ||
        (!s.running && expectedTurnId && s.finished === expectedTurnId)) throw new Error("当前无法插入，请检查任务状态");
    return request("turn/steer", {threadId:s.threadId, expectedTurnId, input});
  }

  async function control({threadId, action, id, turn, expectedTurnId}) {
    const s = session(threadId), origin = connection;
    let withdrawn;
    if (action === "add") {
      if (!Array.isArray(turn?.input) || !turn.input.length) throw new Error("队列消息不能为空");
      if (expectedTurnId && !s.running && expectedTurnId !== s.finished) {
        // May have attached to an already running turn. Reconcile a completion racing the click.
        const page = await request("thread/turns/list", {threadId, limit:1, sortDirection:"desc", itemsView:"full"});
        check(s, origin);
        const latest = page.data?.[0];
        if (!s.running && latest?.status === "inProgress" && latest.id !== s.finished) s.running = latest.id;
        if (!s.running && !s.sending && latest?.status !== "completed") s.paused = "请确认上一条任务状态后继续";
      }
      // Other tabs can enqueue while the latest turn is being read.
      if (s.items.length >= 50) throw new Error("本会话最多排队 50 条消息");
      s.items.push({id:randomUUID(), turn:{...turn, threadId}});
    } else if (action === "pause") {
      s.resuming = null;
      s.paused = "已暂停";
    } else if (action === "resume") {
      if (blocked(s)) throw new Error("请先完成当前操作");
      if (!s.running && s.paused && s.items.length) {
        const attempt = s.resuming = Symbol();
        const result = await resume({threadId, excludeTurns:true});
        check(s, origin);
        if (s.resuming !== attempt) return view(s);
        if (result.thread?.status?.type === "active") throw new Error("请等待当前任务完成");
      }
      s.paused = "";
    } else {
      const item = s.items.find(row => row.id === id);
      if (!item || s.sending === id) throw new Error("该消息已开始发送或已撤回");
      if (action === "insert") {
        if (!s.running || s.running !== expectedTurnId || s.sending || blocked(s)) throw new Error("当前无法插入，请检查任务状态");
        if (item.turn.collaborationMode?.mode === "plan") throw new Error("计划消息必须单独执行");
        s.sending = id;
        changed(s);
        try {
          await steer(s, item.turn, expectedTurnId, id);
        } catch (error) {
          if (!s.running) s.paused = "插入时任务已结束，请确认后继续";
          throw error;
        } finally {
          s.sending = "";
          changed(s);
        }
      } else if (action === "cancel" || action === "withdraw") {
        // 只把完整输入发回撤回者，其他窗口仍然只收到队列摘要。
        withdrawn = item.turn.input;
      } else throw new Error("未知队列操作");
      s.items = s.items.filter(row => row !== item);
      if (!s.items.length) s.paused = "";
    }
    changed(s);
    void drain(s);
    releaseIdle(s);
    return withdrawn ? {...view(s), withdrawn} : view(s);
  }

  async function rpc(method, params) {
    if (method === "host/skills") return skills(params.cwd, params.refresh === true);
    if (method === "host/queue") return control(params);
    const s = session(params.threadId);
    if (method === "turn/start") {
      if (s.items.length) throw new Error("请先处理已排队的消息");
      return start(s, params);
    }
    if (method === "turn/steer") {
      if (blocked(s) || s.sending) throw new Error("当前无法插入消息");
      return steer(s, params, params.expectedTurnId);
    }
    if (s.running || s.sending || blocked(s) || s.items.length) throw new Error("请等待任务和队列结束后再压缩");
    const origin = connection;
    s.compacting = true;
    changed(s);
    try {
      if (s.release) await resume({threadId:s.threadId, excludeTurns:true});
      check(s, origin);
      const result = await request("thread/compact/start", {threadId:s.threadId});
      if (origin !== connection || s.revoked) return result;
      s.webTurn = true;
      if (s.compacting) {
        s.timer = setTimeout(() => {
          s.compacting = false;
          if (s.items.length) s.paused = "压缩结果未知，请检查后继续";
          changed(s);
        }, 180000);
        s.timer.unref();
      } else releaseIdle(s);
      return result;
    } catch (error) {
      if (origin === connection) {
        s.compacting = false;
        changed(s);
      }
      throw error;
    }
  }

  function notify(method, params) {
    if (!params?.threadId) return;
    const {threadId, turn} = params;
    if (method === "turn/started") {
      const s = session(threadId);
      s.running = turn?.id || "";
      setUnread(s, undefined);
      return;
    }
    const s = method === "turn/completed" ? session(threadId) : sessions.get(threadId);
    if (!s) return;
    if (method === "thread/deleted") {
      setUnread(s, undefined);
      discard(s);
      return;
    }
    if (method === "thread/archived") return setUnread(s, undefined);
    if (method === "turn/completed") {
      if (s.running ? s.running !== turn?.id : s.finished === turn?.id) return;
      setUnread(s, turn?.status === "completed" ? randomUUID() : undefined);
      s.running = "";
      s.finished = turn?.id;
      if ((s.items.length || s.sending) && turn?.status !== "completed") s.paused = "上条任务未正常完成";
    } else if (method !== "thread/compacted" && method !== "serverRequest/resolved") return;
    if (method !== "serverRequest/resolved" && s.compacting) {
      clearTimeout(s.timer);
      s.compacting = false;
    }
    changed(s);
    releaseIdle(s);
    if (s.items.length) setImmediate(() => drain(s));
  }

  function disconnect() {
    connection++;
    for (const s of sessions.values()) {
      clearTimeout(s.timer);
      s.webTurn = false;
      s.release = null;
      s.running = "";
      s.compacting = false;
      if (s.items.length || s.sending) s.paused = "连接已断开，请核对后继续";
      changed(s);
    }
  }

  function discard(s) {
    clearTimeout(s.timer);
    s.items.length = 0;
    s.revoked = true;
    sessions.delete(s.threadId);
  }

  function revoke(owns) {
    for (const [threadId, s] of sessions) {
      if (!owns(threadId)) continue;
      discard(s);
      if (s.running) void request("turn/interrupt", {threadId, turnId:s.running}).catch(() => {});
    }
  }
  return {
    rpc, resume, notify, disconnect, revoke, markSeen,
    busy(threadId) {
      const s = sessions.get(threadId);
      return !!(s && (s.running || s.sending || s.items.length || blocked(s)));
    },
    clearUnread:threadId => setUnread(sessions.get(threadId), undefined),
    unread:() => [...sessions.values()].filter(s => s.unreadId).map(({threadId, unreadId}) => [threadId, unreadId]),
    hasQueue:id => queued(sessions.get(id)),
    hasQueues:() => sessions.values().some(queued),
    snapshot:() => [...sessions.values()].filter(queued).map(view),
  };
}
