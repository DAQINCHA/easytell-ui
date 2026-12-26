import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTick } from "node:timers/promises";
import { createTaskQueue } from "../lib/threads/task-queue.js";

const threadId = "topic";
const input = n => [{type:"text",text:String(n)}];
function queue(options) {
  const calls = [], approvals = new Map();
  const q = createTaskQueue({
    approvals, workspace:cwd => cwd, broadcast() {}, ...options,
    async request(method, params) {
      calls.push([method,params]);
      if (options?.request) return options.request(method, params);
      if (method === "turn/start") return {turn:{id:params.input[0].text}};
      return {};
    }
  });
  return {...q, calls, approvals,
    control:(action, params) => q.rpc("host/queue", {threadId, action, ...params}),
    start:id => q.notify("turn/started", {threadId,turn:{id}}),
    end:(id,status = "completed") => q.notify("turn/completed", {threadId,turn:{id,status}})};
}

// 1befa2c. Exhaust all words up to length 5. A branch may reuse the same turn ID.
test("未读标记只认最近一次成功完成，旧回执和重复结束不能改变它", () => {
  for (let word = 0; word < 6**5; word++) {
    const q = queue();
    let running = false, ended = false, current, last;
    for (let i = word, step = 0; step < 5; i = Math.floor(i/6), step++) {
      const event = i % 6;
      if (event === 0) {
        q.start("r");
        running = true;
        current = undefined;
      } else if (event === 1 || event === 2) {
        q.end("r",event === 1 ? "completed" : "failed");
        if (running || !ended) {
          current = event === 1 ? q.unread()[0]?.[1] : undefined;
          if (event === 1) {
            assert.ok(current);
            assert.notEqual(current,last);
          }
          running = false;
          ended = true;
        }
      } else if (event === 3) {
        if (current) last = current;
        q.markSeen(threadId,current);
        current = undefined;
      } else if (event === 4) q.markSeen(threadId,last);
      else {
        q.notify("thread/archived", {threadId});
        current = undefined;
      }
      assert.deepEqual(q.unread(),current ? [[threadId,current]] : [], "事件序列 "+word+"，第 "+step+" 步");
    }
  }
});

test("任意剩余容量与并发入队都不能突破 50 条，队列顺序按接受次序", async () => {
  for (const used of [0,1,40,49,50]) {
    const pending = Promise.withResolvers();
    const q = queue({request:() => pending.promise});
    await q.control("pause");
    for (let i = 0; i < used; i++) await q.control("add",{turn:{input:input(i)}});
    const incoming = Array.from({length:53}, (_,i) =>
      q.control("add",{expectedTurnId:"old",turn:{input:input(used+i)}}));
    pending.resolve({data:[{id:"old",status:"completed"}]});
    const outcomes = await Promise.allSettled(incoming);
    assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 50-used);
    for (const x of outcomes) if (x.status === "rejected") assert.match(x.reason.message,/最多排队/);
    const [{items}] = q.snapshot();
    assert.deepEqual(items.map(i => i.text),Array.from({length:50}, (_,i) => String(i)));
    assert.equal(new Set(items.map(i => i.id)).size,50);
  }
});

// 560aaab / 47145a7 / 3b2c57d. Stop while the asynchronous prerequisite is outstanding.
test("准备期间断线、撤权或删除使原请求失效，即使原编号马上复用也不重发", async () => {
  const skill = {type:"skill", name:"read", path:"skill"};
  for (const action of ["start","steer","insert","add","resume"]) {
    for (const stop of ["disconnect","revoke","delete"]) {
      const pending = Promise.withResolvers();
      const q = queue({request:method => method === "turn/interrupt" ? {} : pending.promise});
      const turn = {input:[skill]}, expectedTurnId = "r";
      let attempt;
      if (action === "add") attempt = q.control("add",{turn,expectedTurnId});
      else if (action === "insert" || action === "resume") {
        if (action === "insert") q.start("r");
        else await q.control("pause");
        const {items:[{id}]} = await q.control("add",{turn});
        attempt = q.control(action,{id,expectedTurnId});
      } else attempt = q.rpc("turn/"+action,{threadId,...turn,expectedTurnId});
      assert.equal(q.calls.length,1);
      if (stop === "disconnect") q.disconnect();
      if (stop === "revoke") q.revoke(id => id === threadId);
      if (stop === "delete") q.notify("thread/deleted",{threadId});
      q.start("r");
      pending.resolve({data:[{skills:[skill],status:"completed"}],thread:{status:{type:"idle"}}});
      await assert.rejects(attempt,/断开|移除/);
      assert.ok(!q.calls.some(([method]) => ["turn/start","turn/steer"].includes(method)));
      if (stop !== "disconnect" || !["resume","insert"].includes(action)) assert.deepEqual(q.snapshot(),[]);
      else assert.ok(q.snapshot()[0].paused);
    }
  }
});

test("断线、失败、审批时保留队首，正常结束才按顺序发送且不会重复", async () => {
  for (const status of ["failed","interrupted","completed","disconnect","approval"]) {
    const q = queue();
    q.start("a");
    for (const n of [1,2,3]) await q.control("add",{turn:{input:input(n)}});
    if (status === "approval") q.approvals.set(4,{params:{threadId}});
    if (status === "disconnect") q.disconnect();
    else q.end("a",status === "approval" ? "completed" : status);
    await nextTick();
    assert.equal(q.calls.length, status === "completed" ? 1 : 0);
    if (status === "approval") {
      q.approvals.delete(4);
      q.notify("serverRequest/resolved",{threadId});
    } else if (status !== "completed") await q.control("resume");
    for (const id of ["1","2","3"]) {
      await nextTick();
      q.end(id);
      q.end(id);
    }
    await nextTick();
    assert.deepEqual(q.calls.filter(([m]) => m === "turn/start").map(([,p]) => p.input[0].text),["1","2","3"]);
    assert.deepEqual(q.snapshot(),[]);
  }
});

test("直接发送的确认晚于任务结束和排队时，成功才继续，失败等待手动处理", async () => {
  for (const outcome of ["completed","failed","error","disconnect"]) for (const enqueueFirst of [false,true]) {
    const ack = Promise.withResolvers();
    const q = queue({request:(_method,p) => p.input[0].text==="1" ? ack.promise : {turn:{id:"2"}}});
    const first = q.rpc("turn/start",{threadId,input:input(1)});
    await nextTick();
    const add = () => q.control("add",{turn:{input:input(2)}});
    if (enqueueFirst) await add();
    if (outcome==="disconnect") q.disconnect();
    else if (outcome!=="error") {
      q.end("1",outcome);
      q.end("1",outcome==="completed" ? "failed" : "completed");
    }
    if (!enqueueFirst) await add();
    await nextTick();
    assert.equal(q.calls.length,1);
    if (outcome==="error") {
      ack.reject(new Error("not acknowledged"));
      await assert.rejects(first,/not acknowledged/);
    } else {
      ack.resolve({turn:{id:"1"}});
      await first;
    }
    await nextTick();
    assert.equal(q.calls.length,outcome==="completed" ? 2 : 1);
    if (outcome!=="completed") assert.ok(q.snapshot()[0].paused);
  }
});

test("恢复执行途中再次暂停，旧的恢复结果不能把消息送出去", async () => {
  const pending = Promise.withResolvers();
  const q = queue({request:() => pending.promise});
  await q.control("pause");
  await q.control("add",{turn:{input:input(1)}});
  const attempt = q.control("resume");
  await q.control("pause");
  pending.resolve({thread:{status:{type:"idle"}}});
  await attempt;
  assert.deepEqual(q.calls.map(([m]) => m),["thread/resume"]);
  assert.ok(q.snapshot()[0].paused);
});

// 6e8df4a. Completion may arrive on either side of a start acknowledgement.
test("网页任务每次只释放一次，下一次启动等待释放并重新连接", async () => {
  for (const early of [true,false]) {
    const released = Promise.withResolvers(), log = [];
    const q = queue({
      releaseThread:() => { log.push("release"); return released.promise; },
      request:(method,p) => {
        log.push(method);
        if (method !== "turn/start") return {};
        const id = p.input[0].text;
        if (early) q.end(id);
        return {turn:{id}};
      }
    });
    const run = n => q.rpc("turn/start",{threadId,input:input(n)});
    await run(1);
    q.end("1");
    q.end("1");
    const second = run(2);
    await nextTick();
    assert.deepEqual(log,["turn/start","release"]);
    released.resolve();
    await second;
    q.end("2");
    assert.deepEqual(log,["turn/start","release","thread/resume","turn/start","release"]);
  }
});
