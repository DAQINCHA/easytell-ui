import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTeamRuntime } from "../lib/team/runtime.js";
import { teamGroupReorder } from "../public/app/ui/core.js";
import { uploadReference } from "../public/shared/upload-path.js";
import { engines } from "../lib/agents/registry.js";

function setup(t, count, options = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"easytell-team-")));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const workspaces = Array.from({length:count}, (_,i) => ({
    id:i.toString(16).padStart(64,"0"), path:join(root,"project"+i), name:"项目"+i
  }));
  const settings = {enabled:true, workspaces, defaultId:workspaces[0].id};
  const open = () => createTeamRuntime({
    dataDir:join(root,"web"), settings, workspaceAvailable:() => true, getSharedTemplates:() => [],
    broadcast() {}, revoke() {}, ...options
  });
  return {open, settings, workspaces};
}

// 47145a7 / 2f81cde / 2ca978f. Route a mix of team and personal events.
test("所有事件只归一个工作区，取消共享和重启都不会把团队会话变成个人会话", t => {
  const measure = process.env.EASYTELL_MEASURE === "1";
  for (const count of measure ? [1,32,256] : [1,2,7]) {
    const {open,settings,workspaces} = setup(t,count);
    const team = open();
    const entries = workspaces.map(({id},i) => ["thread-"+i,id]);
    for (const [key,id] of entries) team.get(id).library.register(key);
    const mixed = entries.flatMap((entry,i) => [entry, ["personal-"+i,""]]);
    const events = Array.from({length:measure ? 50000 : 150}, (_,i) => mixed[i%mixed.length]);
    const start = performance.now();
    const actual = events.map(([key]) => team.byThread(key));
    const ms = performance.now()-start;
    assert.deepEqual(actual,events.map(([,id]) => id));
    if (measure) t.diagnostic(JSON.stringify({count,events:events.length,ms}));
    team.configure({...settings, enabled:false});
    const restored = open();
    for (const [key,id] of entries) {
      assert.equal(team.byThread(key),id);
      assert.equal(team.get(id),null);
      assert.equal(restored.byThread(key),id);
      const owner = restored.get(id);
      const thread = {id:key, cwd:owner.path};
      assert.equal(restored.visible(null,thread),false);
      assert.equal(restored.visible(owner,thread),true);
      assert.equal(restored.visible(owner,{...thread,ephemeral:true}),false);
      assert.equal(restored.visible(owner,{...thread,cwd:owner.path+"-other"}),false);
      restored.get(id).library.forget(key);
      assert.equal(restored.byThread(key),"");
    }
  }
});

test("分支继承原工作区，重复编号在写盘前拒绝，删除父对话不连带删除分支", async t => {
  for (const kind of ["branch","retry","edit"]) {
    const turns = [{id:"t1"}, {id:"t2"}, {id:"t3"}];
    const {open,workspaces:[a,b]} = setup(t,2,{request:async (method,p) => {
      if (method === "thread/read") return {thread:{cwd:a.path,turns}};
      assert.equal(method,"thread/fork");
      assert.equal(p.lastTurnId,kind === "branch" ? "t2" : "t1");
      return {thread:{id:"child",turns:turns.slice(0,kind === "branch" ? 2 : 1)}};
    }});
    const team = open(), first = team.get(a.id).library, second = team.get(b.id).library;
    const {id} = first.update({action:"group/create",name:"项目"});
    first.register("source",id);
    await first.fork({threadId:"source",turnId:"t2",kind});
    assert.equal(team.byThread("child"),a.id);
    assert.equal(first.snapshot().byThread.child,id);
    assert.throws(() => second.register("child"),/同一会话/);
    assert.equal(second.owns("child"),false);
    first.forget("source");
    for (const runtime of [team,open()]) {
      assert.equal(runtime.byThread("source"),"");
      assert.equal(runtime.byThread("child"),a.id);
    }
  }
});

// Group operations may move a thread but must never change its workspace.
test("任意两个文件夹相互移位只改变顺序，删除文件夹保留会话归属", t => {
  const {open,workspaces:[a,b]} = setup(t,2);
  const team = open(), library = team.get(a.id).library;
  const ids = Array.from({length:5}, (_,i) => {
    const {id} = library.update({action:"group/create",name:"文件夹"+i});
    library.register("topic-"+i,id);
    return id;
  });
  const original = library.snapshot().byThread;
  for (const from of ids) for (const to of ids) {
    const {groups} = library.snapshot(), expected = groups.map(x => x.id);
    const change = teamGroupReorder(groups, from, to);
    if (from === to) { assert.equal(change,null); continue; }
    const index = expected.indexOf(to);
    expected.splice(expected.indexOf(from),1);
    expected.splice(index,0,from);
    library.update(change);
    assert.deepEqual(library.snapshot().groups.map(x => x.id),expected);
    assert.deepEqual(library.snapshot().byThread,original);
  }
  for (const id of ids) library.update({action:"group/delete",id});
  for (const key of Object.keys(original)) {
    assert.equal(library.snapshot().byThread[key],"");
    assert.equal(team.byThread(key),a.id);
    assert.throws(() => team.assertThread(team.get(b.id),key),/工作区/);
  }
});

// c9cf511 / ce43271. The old format is only defined for its original owner.
test("新旧附件路径同时匹配入口、工作区和文件名，重复迁移结果不变", () => {
  const spaces = ["","a".repeat(64),"b".repeat(64)];
  for (const slash of ["/","\\"]) for (const owner of ["codex","pi","agy","legacy"]) {
    for (const source of spaces) for (const target of spaces) for (const {id} of engines) {
      const origin = owner === "legacy" ? "codex-webui/data" : owner;
      const path = source ? "/team/workspaces/"+source : "";
      const dest = target ? "/team/workspaces/"+target : "";
      const name = "attachment-ABC123/演示 图(1).jpg";
      const input = ("/old/"+origin+path+"/uploads/"+name).replaceAll("/",slash);
      const uploads = ("/new/"+id+dest+"/uploads").replaceAll("/",slash);
      const migrated = uploadReference(input,id,target,uploads);
      if (source !== target || id !== (owner === "legacy" ? "codex" : owner)) assert.equal(migrated,null);
      else {
        assert.equal(migrated,uploads+slash+name.replaceAll("/",slash));
        assert.equal(uploadReference(migrated,id,target,uploads),migrated);
      }
    }
  }
});
