import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSidebarProjects } from "../lib/agents/codex/sidebar-projects.js";
import { createReview } from "../lib/agents/codex/review.js";
import { ReviewDiffStore, parseReviewPatchRequest } from "../lib/agents/codex/review-state.js";
import { parseUnifiedDiff, reviewSnapshot, reviewVersion, splitDiffHunk, unifiedDiffFromFileChanges } from "../public/agents/codex/diff.js";
import { listFolders } from "../lib/workspace/folder-service.js";
import { searchWorkspaceFiles } from "../lib/workspace/file-search.js";

function workspace(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"easytell-workspace-")));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  return root;
}

test("工作区目录排序与逐项比较相同，只看文件夹时仍正确计算可选隐藏目录", async t => {
  const root = workspace(t), measure = process.env.EASYTELL_MEASURE==="1";
  const count = measure ? 4000 : 40;
  const dirs = ["案例",".plans","子目录","café","Cafe","CAFE"];
  const ignored = new Set([".codex",".pi",".gemini"]);
  for (const name of [...dirs,...ignored]) mkdirSync(join(root,name));
  writeFileSync(join(root,".hidden.txt"),"");
  for (let i=0;i<count;i++) {
    const name = ["aa","A","剪辑","St","á"][i%5] + "-sample-" + ((i*1847)%count) + ".txt";
    writeFileSync(join(root,name),"");
  }
  const names = readdirSync(root).filter(name => !ignored.has(name) && name!==".hidden.txt");
  const sorted = names.sort((a,b) => a.localeCompare(b,undefined,{sensitivity:"base"}));
  const rows = names => names.map(name=>({name,path:join(root,name)}));
  const expected = rows(sorted.filter(name => !dirs.includes(name)));
  assert.equal(expected.length,count);
  for (const includeFiles of [false,true]) for (const includeHidden of [false,true]) {
    const start = performance.now();
    const result = listFolders(root,[root],{includeFiles,includeHidden});
    const ms = performance.now()-start;
    if (measure) t.diagnostic(JSON.stringify({count,includeFiles,includeHidden,ms}));
    assert.equal(result.parent,null);
    assert.equal(result.hiddenCount,1);
    assert.deepEqual(result.folders,rows(sorted.filter(name => dirs.includes(name) && (includeHidden || !name.startsWith(".")))));
    assert.deepEqual(result.files,includeFiles ? expected : undefined);
  }
  const start = performance.now();
  const matches = await searchWorkspaceFiles(root," SaMpLe ",{allowedRoots:[root]});
  const ms = performance.now()-start;
  if (measure) t.diagnostic(JSON.stringify({count,searchMs:ms}));
  const ranked = expected.map(row=>row.name).sort((a,b) => a.length-b.length || a.localeCompare(b));
  assert.deepEqual(matches,ranked.slice(0,30).map(path => ({path,kind:"file"})));
});

test("搜索依次匹配全名、前缀、文件名、父目录，保持数量限制和隐藏目录规则", async t => {
  const root = workspace(t);
  for (const name of ["film",".draft","node_modules","build","other"]) {
    mkdirSync(join(root,name));
    writeFileSync(join(root,name,"Film.txt"),"");
  }
  for (const name of ["clip","Afilm","film2"]) writeFileSync(join(root,"film",name),"");
  assert.equal(listFolders(join(root,"film"),[root]).parent,root);
  assert.throws(() => listFolders(root,[join(root,"film")]),/outside/);
  const expected = ["film","film/film2","film/Film.txt","other/Film.txt","film/Afilm","film/clip"];
  for (const limit of [1,2,3,5,6,100]) {
    const result = await searchWorkspaceFiles(root,"FiLM",{allowedRoots:[root],limit});
    assert.deepEqual(result.map(i=>i.path),expected.slice(0,limit));
    assert.equal(result[0].kind,"folder");
    assert.ok(result.slice(1).every(row => row.kind==="file"));
  }
  await assert.rejects(searchWorkspaceFiles(root,"film",{allowedRoots:[join(root,"film")]}),/outside/);
});

test("同一改动的重复通知保持方向，换轮、换版本和清空后不沿用旧的撤销状态", async () => {
  const key = {threadId:"t",turnId:"v"};
  const request = {...key,action:"undo"};
  for (const field of ["diff","cwd"]) assert.throws(() => parseReviewPatchRequest({...request,[field]:"client"}),/not allowed/);
  for (const mode of ["replace","clear","empty","evict","return"]) {
    const store = new ReviewDiffStore(1);
    const record = diff => store.record({...key,diff},"native");
    const gate = Promise.withResolvers(), current = Promise.withResolvers(), applied = [];
    const run = (wait,action = "undo") => store.apply({...key,action},() => wait, change => applied.push(change));
    record("v1");
    const old = run(gate.promise);
    record("v1");
    await assert.rejects(run({}),/in progress/);
    if (mode==="clear") store.clear();
    if (mode==="empty") record("");
    if (mode==="evict") store.record({...key,turnId:"other",diff:"v2"});
    if (mode==="return") record("v2");
    const latest = mode==="replace" ? "v3" : "v1";
    record(latest);
    const active = run(current.promise);
    gate.resolve({});
    await assert.rejects(old,/重新审阅/);
    assert.equal(applied.length,0);
    await assert.rejects(run({}),/in progress/);
    current.resolve({});
    await active;
    record(latest);
    store.record({...key,diff:"partial"});
    await assert.rejects(run({}),/不可用/);
    await run({},"reapply");
    assert.deepEqual(applied.map(p=>[p.diff,p.action]),[[latest,"undo"],[latest,"reapply"]]);
  }
  const first = reviewVersion(null,"v1","fileChange");
  first.action = "reapply";
  assert.equal(reviewVersion(first,"v1","native"),first);
  assert.equal(reviewVersion(first,"partial","fileChange"),first);
  assert.equal(first.action,"reapply");
  assert.equal(reviewVersion(first,"v2","native").action,"undo");
  assert.equal(reviewVersion(first,"","native"),null);
});

test("旧页面不能撤销后来换过的补丁，即使内容又改回原样", async () => {
  const key = {threadId:"t", turnId:"turn"};
  const file = value => ({type:"fileChange", changes:[{path:"a.txt",diff:"@@ -1 +1 @@\n-old\n+"+value+"\n"}]});
  for (const mode of ["turn/diff/updated","item/fileChange/patchUpdated","item/completed","turn/completed","history"]) {
    const review = createReview();
    function read(value) {
      const item = file(value), turn = {id:key.turnId,items:[item]};
      const raw = unifiedDiffFromFileChanges(item.changes);
      const p = {...key,diff:raw,changes:item.changes,item,turn};
      if (mode==="history") review.observeTurn(key.threadId,turn);
      else review.observeEvent(mode,p);
      if (mode==="turn/diff/updated") {
        const restored = {id:key.turnId,items:[file("partial")]};
        review.observeTurn(key.threadId,restored);
        const loaded = reviewSnapshot(restored,[]);
        assert.equal(loaded.diff,raw);
        assert.equal(loaded.saved.revision,p.reviewState.revision);
        return reviewVersion(null,raw,"native",p.reviewState);
      }
      if (mode==="item/fileChange/patchUpdated") item.reviewState = p.reviewState;
      if (item.reviewState) assert.equal(reviewSnapshot(item,[file("earlier"),item]).saved,undefined);
      const {diff,source,saved} = reviewSnapshot(item.reviewState ? item : turn,[item]);
      assert.equal(diff,raw);
      return reviewVersion(null,diff,source,saved);
    }
    const first = read("A");
    assert.ok(first.revision);
    assert.equal(first.action,"undo");
    assert.deepEqual(read("A"),first);
    const second = read("B"), last = read("A");
    assert.equal(new Set([first.revision,second.revision,last.revision]).size,3);
    let authorizations = 0;
    for (const revision of [first.revision,second.revision,null]) {
      const payload = review.parse({...key,action:"undo",revision});
      await assert.rejects(review.apply(payload,async () => { authorizations++; throw new Error("unexpected authorization"); }),/重新审阅/);
    }
    assert.equal(authorizations,0);
  }
});

test("审阅操作只有成功才换方向，不同会话和轮次互不干扰", async () => {
  const keys = [{threadId:"a",turnId:"b\0c"},{threadId:"a\0b",turnId:"c"}];
  for (let word=0; word<4**4; word++) {
    const store = new ReviewDiffStore(), next = ["undo","undo"];
    keys.forEach((key,i) => store.record({...key,diff:String(i)}));
    for (let n=word, i=0; i<4; i++, n=Math.floor(n/4)) {
      const index = n%2, success = (n%4)<2;
      const key = keys[index], action = next[index];
      const opposite = action==="undo" ? "reapply" : "undo";
      const run = action => store.apply({...key,action},async () => ({}),({diff}) => {
        assert.equal(diff,String(index));
        if (!success) throw new Error("conflict");
      });
      await assert.rejects(run(opposite),/不可用/);
      if (success) {
        await run(action);
        next[index] = opposite;
      } else await assert.rejects(run(action),/conflict/);
    }
  }
});

test("真实 Git 撤销再重做逐字恢复，像文件头的正文、空格和末尾换行均保留", async t => {
  const cwd = workspace(t), env = process.env;
  process.env = {HOME:cwd,PATH:env.PATH,GIT_CONFIG_NOSYSTEM:"1"};
  t.after(() => { process.env = env; });
  execFileSync("git",["init","--quiet"],{cwd});
  const authorize = async () => ({cwd,roots:[cwd]});
  const review = createReview();
  for (const suffix of ["","   ","\t"]) for (const lf of ["","\n"]) {
    const changes = ["a.txt","b.txt"].map(path => ({path,diff:"@@ -1 +1 @@\n--- old\n+++ new"+suffix+lf}));
    const original = "++ new"+suffix+"\n";
    const raw = unifiedDiffFromFileChanges(changes);
    const parsed = parseUnifiedDiff(raw);
    assert.deepEqual([parsed.fileCount,parsed.linesAdded,parsed.linesDeleted],[2,2,2]);
    assert.deepEqual(parsed.files.map(f=>f.path),changes.map(c=>c.path));
    for (const file of parsed.files) {
      const [pair] = splitDiffHunk(file.hunks[0]);
      assert.equal(pair.left.text,"-- old");
      assert.equal(pair.right.text,"++ new"+suffix);
      writeFileSync(join(cwd,file.path),original);
    }
    const threadId = "test", turnId = suffix.length+"-"+lf.length;
    const turn = {id:turnId,items:[{type:"fileChange",changes}]};
    for (const action of ["undo","reapply"]) {
      review.observeTurn(threadId,turn);
      assert.ok(turn.reviewState.revision);
      assert.equal(turn.reviewState.action,action);
      const payload = review.parse({threadId,turnId,...turn.reviewState});
      const result = await review.apply(payload,authorize);
      assert.equal(result.ok,true);
      for (const {path} of changes) assert.equal(readFileSync(join(cwd,path),"utf8"),action==="undo"?"-- old\n":original);
    }
  }
});

const home = join(tmpdir(),"codex-fixture");
const directory = (id,managed = true) => join(home,managed ? "worktrees" : "normal",id);
const project = (id,managed = false) => ({id,name:"项目"+id,roots:[{path:directory(id,managed)}]});
const work = {id:"thread",cwd:directory("work")};
const base = {common:"main",origin:"origin",folder:"project",subdir:"lib"};

test("侧栏归组先看显式项目、根路径和同库目录，托管目录重名时不猜，远端只作兜底", async () => {
  for (const same of [true,false]) for (const managed of [true,false]) {
    for (const exact of [true,false]) for (const reversed of [true,false]) {
      const projects = [project("a",managed),project("b",true),project("c")];
      if (reversed) projects.reverse();
      const repo = {...base,common:same?"main":"copy"};
      const paths = new Map([[work.cwd,base],[directory("a",managed),{...repo,subdir:exact?"lib":""}],
        [directory("b"),repo],[directory("c",false),{...repo,common:"other"}]]);
      const groups = createSidebarProjects(async () => ({data:projects}),path => paths.get(path));
      const rows = [work,{...work,projectless:true},{...work,workspaceKind:"projectless"},
        {...work,projectId:"c"},{id:"root",cwd:directory("a",managed)},{id:"unknown",cwd:directory("work",false)}];
      const result = await groups.group(rows,home);
      const answer = same ? (!managed ? "a" : exact ? undefined : "b") : (!managed && exact && !reversed ? "a" : "c");
      assert.deepEqual(result.map(t=>t.sidebarProject?.id),[answer,undefined,undefined,"c","a",undefined]);
      assert.ok(rows.every(row => !row.sidebarProject));
    }
  }
});

test("工作树归组只读一次重复目录，目录暂时不可用时按上次归属，刷新后不用旧结果", async t => {
  t.mock.timers.enable({apis:["Date"],now:1000});
  let lists = 0, reads = 0, available = true;
  const groups = createSidebarProjects(async () => {
    lists++;
    return {data:[project("root")]};
  },() => { reads++; return available ? base : null; });
  const run = async () => (await groups.group([work,work],home)).map(row => row.sidebarProject?.id);
  assert.deepEqual(await run(),["root","root"]);
  available = false;
  assert.deepEqual(await run(),["root","root"]);
  assert.deepEqual([lists,reads],[1,2]);
  t.mock.timers.tick(60001);
  assert.deepEqual(await run(),["root","root"]);
  assert.deepEqual([lists,reads],[2,4]);
  groups.invalidate();
  assert.deepEqual(await run(),[undefined,undefined]);
  assert.deepEqual([lists,reads],[3,6]);
});

test("已失效的项目查询即使后返回，也不能填回当前项目的归属", async () => {
  const pending = Promise.withResolvers();
  let initial = true;
  const groups = createSidebarProjects(async () => ({data:[project("root")]}), path => {
    if (path!==work.cwd) return base;
    if (initial) { initial=false; return pending.promise; }
    return null;
  });
  const old = groups.group([work],home);
  await Promise.resolve();
  groups.invalidate();
  pending.resolve(base);
  assert.equal((await old)[0].sidebarProject.id,"root");
  assert.equal((await groups.group([work],home))[0].sidebarProject,undefined);
});

test("多个项目分页归组与各工作树所属仓库相符，重复读取保留输入顺序", async t => {
  const measure = process.env.EASYTELL_MEASURE==="1";
  const size = measure?2000:217, count = measure?100:3;
  const projects = Array.from({length:size},(_,i)=>project(String(i)));
  const repo = new Map();
  const rows = projects.map(({id,roots}) => {
    const cwd = directory(id), git = {...base,common:id,origin:"url-"+id};
    repo.set(cwd,git);
    repo.set(roots[0].path,git);
    return {id,cwd};
  }).reverse();
  let listings=0, reads=0;
  const groups = createSidebarProjects(async (method,{limit,cursor}) => {
    assert.equal(method,"project/list");
    listings++;
    const start = Number(cursor)||0, next = start+limit;
    return {data:projects.slice(start,next),nextCursor:next<size ? String(next) : null};
  },path => {reads++;return repo.get(path);});
  let elapsed = 0;
  for (let i=0;i<count;i++) {
    const page = rows.slice(i*100%size,i*100%size+100);
    const start = performance.now();
    const result = await groups.group(page,home);
    elapsed += performance.now()-start;
    assert.deepEqual(result.map(t=>t.sidebarProject?.id),page.map(t=>t.id));
  }
  assert.equal(listings,Math.ceil(size/100));
  assert.equal(reads,2*size);
  if (measure) t.diagnostic(JSON.stringify({size,count,elapsed}));
});
