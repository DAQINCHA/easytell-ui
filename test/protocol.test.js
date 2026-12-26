import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { EventEmitter } from "node:events";
import { createAgent } from "../lib/connection/agent-protocol.js";
import { createActivityFeed } from "../lib/connection/agent-activity.js";
import { quotaGroups } from "../lib/agents/agy/usage.js";
import { taskNotificationThread } from "../public/app/messages/surfaces.js";
import { questionKey, requestKey } from "../public/shared/agent-messages.js";

function protocol(overrides = {}, capabilities = {}) {
  const messages = [];
  let emit, disconnects = 0;
  const agent = createAgent({capabilities,create({onMessage}) {
    emit = onMessage;
    return {status:{status:"connected"},connect(){},close(){},sendRaw(){},
      request:async (_,params) => params,...overrides};
  }},{onMessage:m => messages.push(m), onStatus(){},onDisconnect:() => disconnects++});
  return {agent,emit,messages,disconnects:() => disconnects};
}

// 94a911a / ffb3da7
test("不同入口的同义状态一致，缺失结束状态不默认成功，账户事件不带正文", async () => {
  const {agent,emit,messages} = protocol();
  for (const [expected,aliases] of Object.entries({
    inProgress:["inProgress","running","pendingInit","in_progress"], completed:["done","success","completed"],
    interrupted:["aborted","cancelled","canceled","interrupted"],declined:["denied","declined"],failed:["error","errored","failed"]
  })) for (const status of aliases) {
    const turn = {id:"t",status,startedAt:12,items:[
      {type:"commandExecution",status,output:{aggregatedOutput:["a","b"],exitCode:2}},
      {type:"userMessage",content:"用户"}, {type:"agentMessage",content:[{text:"助手"}]}
    ]};
    const result = await agent.request("thread/turns/list",{data:[turn]});
    emit({method:"turn/completed",params:{turn}});
    const visible = messages.at(-1).params.turn;
    assert.deepEqual(result.data[0],visible);
    assert.equal(visible.status,expected==="declined" ? "interrupted" : expected);
    assert.equal(visible.startedAtMs,12000);
    const [command,user,answer] = visible.items;
    assert.equal(command.status,expected);
    assert.equal(command.aggregatedOutput,"a\nb");
    assert.equal(command.exitCode,2);
    assert.deepEqual(user.content,[{type:"text",text:"用户"}]);
    assert.equal(answer.text,"助手");
  }
  emit({method:"turn/completed",params:{turn:{id:"t"}}});
  assert.equal(messages.at(-1).params.turn.status,"failed");
  for (const method of ["account/updated","account/rateLimits/updated"]) {
    emit({method,params:{private:"internal"}});
    assert.deepEqual(messages.at(-1).params,{});
  }
  for (const key of ["review","sideChat","modelQuota","account","unknown"]) assert.throws(() => protocol({},{[key]:true}));
});

test("一个入口连接失败不改变另一个入口，主会话才发成功或失败通知", async () => {
  const a = protocol({connect:async () => { throw new Error("offline"); }}), b = protocol();
  a.agent.connect();
  b.agent.connect();
  await tick();
  assert.equal(a.disconnects(),1);
  assert.equal(b.disconnects(),0);
  assert.equal(a.agent.status.status,"disconnected");
  assert.equal(b.agent.status.status,"connected");
  for (const status of ["completed","failed","interrupted","inProgress"]) {
    for (const flags of [{},{ephemeral:true},{parentThreadId:"other"},{isMainThread:false}]) {
      const {thread} = await b.agent.request("thread/read",{thread:{id:"id",name:"会话",cwd:"/work",...flags}});
      const event = {threadId:"id",turn:{status,id:"t"}};
      for (const cached of [undefined,thread]) {
        const found = await taskNotificationThread(event,() => ({thread}),cached);
        assert.equal(!!found,!Object.keys(flags).length && ["completed","failed"].includes(status));
      }
    }
  }
});

test("正式版严格按三段数字比较，预发布可升级到同号正式版，构建号不触发更新", async () => {
  let latest;
  const {agent} = protocol({latestVersion:async () => latest});
  const version = n => [Math.floor(n/9),Math.floor(n/3)%3,n%3].map(x => x*5).join(".");
  for (let i=0;i<27;i++) for (let j=0;j<27;j++) for (const extra of ["","+build","-rc.1"]) {
    agent.status.cliVersion = version(i)+extra;
    latest = (j%2 ? "v" : "")+version(j);
    assert.equal(await agent.cliUpdate(),j>i || (i===j && extra.startsWith("-")) ? version(j) : "");
  }
  for (latest of ["","v1.0","v1.0.3-rc",null,{}]) assert.equal(await agent.cliUpdate(),null);
});

test("额度只返回两种已知时间窗，比例有界，缺失或无效数据不会变成零", () => {
  for (const fraction of [null,NaN,Infinity,-2,0,0.2,1,2,"1"]) for (const disabled of [true,false]) {
    const buckets = ["weekly","other","5h"].map(window => ({window,disabled,remaining_fraction:fraction,
      remaining_amount:0,reset_time:"invalid",private:"hidden"}));
    const [group] = quotaGroups({status:"SUCCESS",command:{name:"usage",data:{groups:[{name:"one",buckets}]}}});
    assert.deepEqual(group.windows.map(w => w.period),["5h","weekly"]);
    for (const w of group.windows) {
      assert.equal(w.disabled,disabled);
      assert.equal(w.amount,0);
      assert.equal(w.resetsAt,null);
      assert.equal(w.fraction,Number.isFinite(fraction) ? Math.min(1,Math.max(0,fraction)) : null);
      assert.equal(w.private,undefined);
    }
  }
  for (const status of ["ERROR","SUCCESS"]) assert.throws(() => quotaGroups({status,command:{name:"usage"}}));
});

test("包含冒号的编号不会误消除其他会话的提问和审批", () => {
  const ids = ["a","a:b","b:c","c","1","undefined"];
  const keys = new Set();
  for (const threadId of ids) for (const itemId of ids) {
    keys.add(questionKey(threadId,itemId));
    for (const id of [...ids,1]) keys.add(requestKey({threadId,turnId:itemId},id));
  }
  assert.equal(keys.size,ids.length**2*(ids.length+2));
  assert.equal(requestKey({threadId:"a"},1),requestKey({threadId:"a",turnId:""},1));
});

// cb6e5ee. Completion before ownership resolution, revocation and reconnect.
test("跨入口提醒先核对归属，限制最近 20 条，重复完成去重，重试复用轮次也能重新提醒", async () => {
  const feed = createActivityFeed(), blocked = new Set(), writes = [];
  const reads = new Map();
  const activity = feed.register("one",{connect(){},status:{status:"connected"},request:(_,p) => {
    const task = Promise.withResolvers();
    reads.set(p.threadId,task);
    return task.promise;
  }},{excluded:id => blocked.has(id),teamStarts:new Set()});
  const view = () => JSON.parse(activity.snapshot());
  const client = Object.assign(new EventEmitter(),{authenticated:() => true,team:true,write:text => writes.push(text)});
  feed.subscribe(client);
  assert.equal(writes.length,0);
  client.team = false;
  feed.subscribe(client);
  assert.equal(writes.length,1);
  const complete = (threadId,turnId="t") => activity.event("turn/completed",{threadId,turnId,turn:{status:"completed",items:[]}});
  for (const id of ["valid","sub","team","gone"]) complete(id);
  assert.deepEqual(view().recent,[]);
  await tick();
  blocked.add("team");
  activity.event("thread/archived",{threadId:"gone"});
  for (const [id,task] of reads) task.resolve({thread:{id,isMainThread:id!=="sub"}});
  await tick();
  assert.deepEqual(view().recent.map(row => row.threadId),["valid"]);
  for (let i=0;i<28;i++) {
    const turnId = String(i);
    complete("valid",turnId);
    const before = view().recent;
    complete("valid",turnId);
    assert.deepEqual(view().recent,before);
    assert.ok(before.length<=20);
  }
  assert.deepEqual(view().recent.map(row => row.turnId),Array.from({length:20},(_,i) => String(i+8)));
  const last = view().recent.at(-1).id;
  const event = {threadId:"valid",turnId:"27"};
  activity.event("turn/started",event);
  activity.wait({id:123,params:{...event,itemId:"q",text:"private-body"}},"waitingOnApproval");
  activity.event("item/completed",{...event,item:{type:"agentMessage",id:"q",questions:[{title:"private-body"}]}});
  assert.equal(view().waiting.length,1);
  assert.doesNotMatch(writes.join(""),/private-body/);
  activity.resolve(123);
  assert.equal(view().waiting.length,0);
  complete("valid","27");
  assert.notEqual(view().recent.at(-1).id,last);
  activity.disconnect();
  assert.deepEqual(view().running,[]);
  const count = writes.length;
  client.emit("close");
  activity.queue("valid",3);
  assert.equal(view().queued,3);
  assert.equal(writes.length,count);
});
