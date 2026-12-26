import test from "node:test";
import assert from "node:assert/strict";
import processes from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEngine, selectEngines } from "../lib/agents/registry.js";
import { createAgent } from "../lib/connection/agent-protocol.js";

// In this test process, exchange protocol lines entirely in memory. No executable is launched.
async function adapter(t, id, respond, command = () => assert.fail("unexpected command")) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(),"easytell-adapter-")));
  const root = join(cwd,"native");
  mkdirSync(root);
  const previous = {spawn:processes.spawn,execFile:processes.execFile};
  processes.execFile = () => assert.fail("unexpected command");
  processes.execFile[promisify.custom] = async (_bin,args) => ({stdout:command(args)});
  processes.spawn = () => {
    const proc = Object.assign(new EventEmitter(),{
      stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
      kill() { this.stdin.end(); }
    });
    proc.stdin.on("data", chunk => queueMicrotask(() => {
      const message = JSON.parse(chunk);
      const data = respond(message);
      const result = id==="pi" ? {type:"response",success:true,data} : {result:data};
      proc.stdout.write(JSON.stringify({id:message.id,...result})+"\n");
    }));
    proc.stdin.once("finish", () => setImmediate(() => {
      proc.stdout.end();
      proc.stderr.end();
      proc.emit("close",0);
    }));
    return proc;
  };
  syncBuiltinESMExports();
  const active = [], messages = [];
  t.after(async () => {
    Object.assign(processes,previous);
    syncBuiltinESMExports();
    await Promise.all(active.map(a => a.close()));
    rmSync(cwd,{recursive:true,force:true});
  });
  const engine = await loadEngine(selectEngines(id)[0]);
  function open() {
    const agent = createAgent(engine,{
      defaultCwd:cwd, dataDir:join(cwd,"data"), workspace:p => p, env:{HOME:cwd,PI_CODING_AGENT_SESSION_DIR:root},
      isTeamThread:() => false, uploadsFor:() => join(cwd,"uploads"),
      onStatus() {}, onMessage:m => messages.push(m), onDisconnect() {}
    });
    active.push(agent);
    return agent;
  }
  return {open,cwd,root,messages};
}

test("Pi 退出旧进程期间再次打开会话，迟到的删除不能移除本次编辑", async t => {
  const {root,cwd,open} = await adapter(t,"pi",message => {
    if (message.type==="get_state") return {sessionId:"p",sessionFile:file};
    assert.equal(message.type,"set_session_name");
    return {};
  });
  const file = join(root,"p.jsonl");
  writeFileSync(file,JSON.stringify({type:"session",id:"p",cwd})+"\n");
  const agent = open();
  const rename = name => agent.request("thread/name/set",{threadId:"p",name});
  await rename("初始");
  for (const name of ["改名","再次编辑"]) {
    const deletion = agent.request("thread/delete",{threadId:"p"});
    await Promise.all([assert.rejects(deletion,/状态已变化|任务结束/),rename(name)]);
    assert.equal(existsSync(file),true);
    assert.equal((await agent.request("thread/read",{threadId:"p"})).thread.name,name);
  }
});

// 9888cd0 / 1b24292 / 47b4208
test("Antigravity 归档能跨重启恢复，模型档位不混淆，相同时间只处理一次发送和额度查询", async t => {
  const ids = ["a","b","c"];
  const levels = ["xhigh","high","low","medium"];
  let queries = 0;
  const sentModels = [];
  const {open,cwd,messages} = await adapter(t,"agy",({method,params}) => {
    if (method==="initialize") return {agentInfo:{version:"1.0.1"}};
    if (method==="session/list") return {sessions:ids.map(sessionId => ({sessionId,cwd,title:sessionId}))};
    if (method==="session/set_model") sentModels.push(params.modelId);
    if (method==="session/prompt") return {stopReason:"end_turn"};
    return {};
  }, args => {
    if (args[0]==="models") return [...levels.map(level => "m-"+level+"\tFamily ("+level+")"),
      "n\tOrchestrator (Neon)","x\tX (Low)"].join("\n");
    assert.deepEqual(args,["usage","--json"]);
    queries++;
    return JSON.stringify({status:"SUCCESS",command:{name:"usage",data:{groups:[]}}});
  });
  let agent = open();
  const list = async archived => (await agent.request("thread/list",{archived})).data.map(x => x.id).sort();
  for (const threadId of ids) {
    await agent.request("thread/name/set",{threadId,name:"name-"+threadId});
    await agent.request("thread/archive",{threadId});
    await agent.close();
    agent = open();
    assert.deepEqual(await list(true),[threadId]);
    assert.deepEqual(await list(false),ids.filter(key => key!==threadId));
    for (const method of ["thread/name/set","turn/start","thread/delete","thread/resume"]) {
      await assert.rejects(agent.request(method,{threadId}),/恢复已归档/);
    }
    assert.deepEqual((await agent.request("thread/turns/list",{threadId})).data,[]);
    const {thread} = await agent.request("thread/unarchive",{threadId});
    assert.equal(thread.name,"name-"+threadId);
    assert.deepEqual(await list(false),ids);
  }
  const {data} = await agent.request("model/list");
  assert.deepEqual(data.map(x => x.displayName),["Family","Orchestrator (Neon)","X (Low)"]);
  assert.equal(data[0].defaultReasoningEffort,"xhigh");
  assert.deepEqual(data[0].supportedReasoningEfforts.map(x => x.reasoningEffort),["low","medium","high","xhigh"]);
  for (const effort of levels) {
    const params = {threadId:"a",cwd,model:"m",effort,input:[{type:"text",text:"hello"}]};
    const attempts = await Promise.allSettled([agent.request("turn/start",params),agent.request("turn/start",params)]);
    assert.deepEqual(attempts.map(a => a.status),["fulfilled","rejected"]);
    assert.match(attempts[1].reason.message,/状态已变化/);
    assert.equal(sentModels.at(-1),"m-"+effort);
  }
  assert.equal(messages.filter(m => m.method==="turn/started").length,levels.length);
  assert.equal(queries,0);
  for (const size of [1,2,16]) {
    const before = queries;
    const requests = Array.from({length:size}, () => agent.readModelQuota());
    assert.equal(new Set(requests).size,1);
    assert.deepEqual((await requests[0]).groups,[]);
    assert.equal(queries,before+1);
  }
});
