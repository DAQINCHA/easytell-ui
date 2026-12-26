import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSidebarProjects } from "../lib/agents/codex/sidebar-projects.js";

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
