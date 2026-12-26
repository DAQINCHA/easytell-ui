import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLibrary } from "../lib/threads/library.js";
import { selectEngines } from "../lib/agents/registry.js";
import { agentFetch, agentKey, apiPath, config, draftStorage, selectAgent, tabSelection, workspaceKey } from "../public/app/connection/access.js";
import { branchFamily, createBufferedStorage, createLatestRequestGate, createModelPreferences, selectModelState, sidebarThreadView, threadIndex } from "../public/app/ui/core.js";

function storage() {
  const values = new Map();
  return {
    getItem:key => values.get(key) ?? null,
    setItem:(key,value) => values.set(key,String(value)),
    removeItem:key => values.delete(key)
  };
}

// 560aaab / cb6e5ee / d0d62d2. No browser, network or user's storage involved.
test("标签页分别记住会话和草稿，切换入口中止旧请求，团队请求带上原工作区", t => {
  const tabs = [storage(),storage()];
  const entrances = selectEngines("codex,pi,agy");
  const urls = [];
  for (const [key,value] of Object.entries({
    history:{replaceState:(_,__,url) => urls.push(url)},
    localStorage:storage(), sessionStorage:tabs[0], fetch:(url,{signal}) => ({url,signal})
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
    t.after(() => original ? Object.defineProperty(globalThis,key,original) : delete globalThis[key]);
  }
  config.entrances = entrances;
  const drafts = tabs.map(() => createBufferedStorage(draftStorage));
  const requests = [];
  for (const entry of entrances) {
    selectAgent(entry);
    assert.equal(urls.at(-1),"/?agent="+entry.id);
    assert.ok(requests.every(r => r.signal.aborted));
    const cancel = new AbortController();
    const request = agentFetch("/events?after=12",{signal:cancel.signal});
    assert.equal(request.url,"/events?after=12&agent="+entry.id);
    assert.equal(request.signal.aborted,false);
    cancel.abort();
    assert.equal(request.signal.aborted,true);
    requests.push(agentFetch("/rpc"),agentFetch("/rpc",{signal:new AbortController().signal}));
    assert.throws(() => selectAgent({...entry}),/无效/);
    assert.equal(requests.at(-1).signal.aborted,false);
    const key = agentKey("draft");
    globalThis.sessionStorage = tabs[0];
    assert.equal(tabSelection.getItem("active"),null);
    tabSelection.setItem("active","A");
    drafts[0].write(key,"甲");
    globalThis.sessionStorage = tabs[1];
    assert.equal(tabSelection.getItem("active"),"A");
    assert.equal(drafts[1].read(key),"甲");
    tabSelection.setItem("active","B");
    drafts[1].write(key,"乙"+entry.id);
    globalThis.sessionStorage = tabs[0];
    assert.equal(tabSelection.getItem("active"),"A");
    assert.equal(drafts[0].read(key),"甲");
    tabSelection.setItem("active",null,false);
    drafts[0].write(key,null);
    assert.equal(drafts[0].read(key),null);
    assert.equal(localStorage.getItem(key),"乙"+entry.id);
  }
  for (const entry of entrances) {
    selectAgent(entry);
    assert.equal(tabSelection.getItem("active"),null);
    globalThis.sessionStorage = tabs[1];
    assert.equal(tabSelection.getItem("active"),"B");
    assert.equal(drafts[1].read(agentKey("draft")),"乙"+entry.id);
    globalThis.sessionStorage = tabs[0];
  }
  config.team = true;
  config.workspaceId = "A & B";
  assert.equal(workspaceKey("active"),"active:A & B");
  assert.equal(new URL(apiPath("/file"),"http://localhost").searchParams.get("workspace"),"A & B");
  assert.throws(() => selectAgent(entrances[0]),/无效/);
});

test("保存失败仍能读取或清空最新内容，恢复写入后取消待保存标记", () => {
  for (const value of ["甲","乙","草稿\n第二行",null]) {
    let warnings = 0, writable = false;
    const disk = storage();
    const save = (key,text) => {
      if (!writable) throw new Error("quota");
      disk.setItem(key,text);
    };
    disk.setItem("a","before");
    const buffer = createBufferedStorage({getItem:disk.getItem,setItem:save,removeItem:key => save(key,"")}, () => warnings++);
    for (const text of ["first",value]) {
      assert.equal(buffer.write("a",text),false);
      assert.equal(buffer.read("a"),text);
      assert.equal(buffer.hasPending(),!!text);
    }
    assert.equal(warnings,1);
    writable = true;
    assert.equal(buffer.write("a","ok"),true);
    assert.equal(disk.getItem("a"),"ok");
    assert.equal(buffer.hasPending(),false);
  }
});

test("最新一轮查询生效，侧栏只折叠普通分组且不改动原顺序", () => {
  const gate = createLatestRequestGate();
  for (let n=0; n<=12; n++) {
    const pending = Array.from({length:n}, () => gate.next());
    assert.deepEqual(pending.reverse().filter(gate.isCurrent),n ? [pending[0]] : []);
    const threads = Object.freeze(Array.from({length:n},(_,i) => i));
    for (const key of ["__pinned__","__tasks__","folder"]) for (const all of [false,true]) {
      const {canExpand,rows} = sidebarThreadView({key,threads},all);
      assert.equal(canExpand,key==="folder" && n>4);
      assert.deepEqual(rows,key==="folder" && !all ? threads.slice(0,4) : threads);
    }
  }
});

test("刷新侧栏时，置顶和跨页的相同编号只取最新一条，临时行保留到首次出现或空闲超时", () => {
  const rows = Array.from({length:5},(_,id) => ({id, name:"最新"+id}));
  for (let mask=0;mask<32;mask++) for (const now of [9,10,11]) for (const active of [true,false]) {
    const previous = new Map(rows.map(({id}) => [id,{id,pendingListUntil:10,status:{type:active ? "active" : "idle"}}]));
    const page = rows.filter(row => mask>>row.id & 1);
    const next = threadIndex(previous,page,[...page.map(({id}) => ({id})),{id:5}],now);
    const missing = rows.filter(row => !page.includes(row) && (active || now<10));
    assert.deepEqual([...next.keys()],[...missing,...page,{id:5}].map(r => r.id));
    for (const row of page) assert.equal(next.get(row.id),row);
    for (const row of missing) assert.equal(next.get(row.id),previous.get(row.id));
    assert.equal(previous.size,rows.length);
  }
});

test("从版本树任一节点都能找到整棵树，删除父对话后子树独立", () => {
  // 在编号 0..5 中，每个节点可独立成根或选择任一较早的父节点。
  function visit(roots,edges) {
    const id = roots.length;
    if (id===6) {
      for (let start=0; start<id; start++) {
        const expected = [{id:roots[start]},...edges.filter(row => roots[row.id]===roots[start])];
        assert.deepEqual(branchFamily(edges,start),expected);
      }
      return;
    }
    visit([...roots,id],edges);
    for (let parent=0; parent<id; parent++) visit([...roots,roots[parent]],[...edges,{id,parent}]);
  }
  visit([],[]);
});

// 1b24292 / 129cc2a
const models = ["M","N"].map(model => ({
  model, defaultReasoningEffort:"low", supportedReasoningEfforts:["low","high"].map(reasoningEffort => ({
    reasoningEffort,modelId:model+"-"+reasoningEffort
  }))
}));
const choices = models.flatMap(({model,supportedReasoningEfforts}) =>
  supportedReasoningEfforts.map(({reasoningEffort:effort}) => ({model,effort})));

test("能拆开旧模型编号，仅迁移支持的设置，服务端设置优先于单机选择", () => {
  for (const local of choices) for (const remote of choices) {
    const prefs = createModelPreferences(storage());
    assert.equal(selectModelState(models,local.model+"-"+local.effort).effort,local.effort);
    prefs.save("A",local,{manual:true});
    assert.equal(prefs.load(models,"A").migrate,true);
    assert.equal(prefs.load(models,"B").migrate,false);
    assert.equal(prefs.load(models,null).model,local.model);
    const shared = {model:remote.model,effortByModel:{[remote.model]:remote.effort}};
    const {model,effort,migrate} = prefs.load(models,"A",{shared});
    assert.deepEqual({model,effort},remote);
    assert.equal(migrate,false);
    prefs.save("A",{...local,effort:"unsupported"});
    assert.equal(prefs.load(models,"A").migrate,false);
    prefs.remove("A");
    assert.equal(prefs.load(models,"A").migrate,false);
  }
});

test("跨设备设置按会话独立递增，重复或迁移写入不覆盖新值，过期组合不能发送", t => {
  const dataDir = mkdtempSync(join(tmpdir(),"easytell-model-"));
  t.after(() => rmSync(dataDir,{recursive:true,force:true}));
  const events = [];
  const open = () => createLibrary({dataDir,getSharedTemplates:() => [],broadcast:event => events.push(event)});
  const lib = open();
  let i = 0;
  for (const first of choices) for (const second of choices) {
    const threadId = "thread-"+i++;
    const save = (choice,ifMissing) => lib.update({action:"model",threadId,...choice,ifMissing});
    const before = events.length;
    const old = save(first);
    assert.equal(old.revision,1);
    const latest = save(second);
    const revision = first===second ? 1 : 2;
    assert.equal(latest.revision,revision);
    assert.deepEqual(save(first,true),latest);
    assert.deepEqual(save(second),latest);
    assert.equal(events.length-before,revision);
    assert.equal(events.at(-1).threadId,threadId);
    const synced = open();
    for (const turn of choices) {
      if (turn===second) synced.checkTurnModel(threadId,turn);
      else assert.throws(() => synced.checkTurnModel(threadId,turn),/已变更/);
    }
    const saved = synced.snapshot({includeModels:true}).threadModels;
    assert.equal(Object.keys(saved).length,i);
    assert.deepEqual(saved[threadId],latest);
    assert.equal(synced.snapshot().threadModels,undefined);
  }
  lib.forget("thread-0");
  assert.equal(open().snapshot({includeModels:true}).threadModels["thread-0"],undefined);
  assert.equal(events.at(-1).preference,null);
});
