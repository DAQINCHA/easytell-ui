import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engines } from "../lib/agents/registry.js";
import { createAgent } from "../lib/connection/agent-protocol.js";
import { nativeSummary, resolveActiveBranch, restoreTurns } from "../lib/agents/pi/history.js";
import { createPiStore } from "../lib/agents/pi/store.js";
import { navigate, navigationExtension, readTree } from "../lib/agents/pi/tree.js";
import { inspectUploads } from "../lib/agents/pi/upload-management.js";

const jsonl = entries => entries.map(row => JSON.stringify(row)).join("\n") + "\n";
const text = value => ({type:"text", text:value});
const message = (id, parentId, role, content, extra) => ({
  id, parentId, type:"message", message:{role, content, timestamp:1700000000000, ...extra}
});

// 761582e / 560aaab / 89f9b12. Exercise the registered adapter without connecting a CLI.
async function session(t, records) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "easytell-history-")));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const root = join(dir, "native"), file = join(root, "history.jsonl");
  mkdirSync(root);
  writeFileSync(file, jsonl([{type:"session", id:"p", cwd:dir}, ...records]));
  const entry = engines.find(row => row.id === "pi");
  const agent = createAgent({...entry, ...await entry.load()}, {
    defaultCwd:dir, dataDir:join(dir, "web"), workspace:path => path, isTeamThread:() => false,
    env:{HOME:dir, PI_CODING_AGENT_SESSION_DIR:root}, onMessage() {}
  });
  t.after(() => agent.close());
  const {data} = await agent.request("thread/list", {});
  assert.deepEqual(data.map(row => row.id), ["p"]);
  assert.deepEqual((await agent.request("thread/list", {}, true)).data, []);
  return {file, page:params => agent.request("thread/turns/list", {threadId:"p", ...params})};
}

test("Pi 分页与整段历史等价，翻页不改变后续顺序", async t => {
  const measure = process.env.EASYTELL_MEASURE === "1";
  const size = measure ? 6000 : 73;
  const records = [];
  for (let i = 1; i <= size; i++) {
    records.push(message("u"+i, records.at(-1)?.id, "user", [text("第"+i+"个问题")]),
      message("a"+i, "u"+i, "assistant", [text("第"+i+"个回答")]));
  }
  const {page} = await session(t, records);
  const ids = Array.from({length:size}, (_, i) => "p-" + (i+1));
  for (const [sortDirection, limit] of measure ? [["desc",50]] : [["desc",7],["asc",13],["desc",200],["asc",1]]) {
    const found = [], times = [];
    let cursor;
    do {
      const start = performance.now();
      const {data, nextCursor} = await page({cursor, sortDirection, limit, itemsView:"summary"});
      times.push(performance.now() - start);
      assert.ok(data.length > 0 && data.length <= limit);
      for (const turn of data) {
        found.push(turn.id);
        const n = turn.id.slice(2);
        assert.equal(turn.items[0].content[0].text, "第"+n+"个问题");
        assert.equal(turn.items[1].text, "第"+n+"个回答");
      }
      assert.equal(nextCursor, found.length < size ? String(found.length) : null);
      cursor = nextCursor;
    } while (cursor);
    assert.deepEqual(found, sortDirection === "asc" ? ids : ids.toReversed());
    if (measure) {
      const rest = times.slice(1).sort((a,b) => a-b);
      t.diagnostic(JSON.stringify({size, limit, pages:times.length, firstMs:times[0],
        medianNextMs:rest[Math.floor(rest.length/2)], totalMs:times.reduce((a,b) => a+b, 0)}));
    }
  }
});

test("Pi 搜索摘要、图片原文、终端追加和切换分支互不污染", async t => {
  const image = {type:"image", mimeType:"image/png", data:"YWJj"};
  const records = [message("u", null, "user", [image]),
    message("a", "u", "assistant", [text("原回答"), {type:"toolCall", id:"tool", name:"read"}])];
  const {file, page} = await session(t, records);
  for (const view of ["summary","full","full","summary","full"]) {
    const {data:[turn]} = await page({itemsView:view});
    assert.equal(turn.items[0].content[0].type, view === "full" ? "image" : "text");
    assert.equal(turn.items.length, view === "full" ? 3 : 2);
  }
  for (let i = 0; i < 8; i++) {
    const parent = i % 2 ? "a" : "u";
    appendFileSync(file, jsonl([message("q"+i, parent, "user", "改写"+i),
      message("r"+i, "q"+i, "assistant", "分支"+i)]));
    const {data} = await page({itemsView:"full"});
    assert.equal(data[0].items.at(-1).text, "分支"+i);
    assert.equal(data.length, 2);
  }
});

test("Pi 任意叶节点只保留祖先，用量与附件随原消息，断线恢复不串分支", () => {
  const header = {type:"session", id:"p", cwd:tmpdir()};
  for (let depth = 1; depth <= 8; depth++) {
    const tree = [], saved = [], path = [];
    for (let i = 0; i < depth; i++) {
      const parent = tree.at(-1)?.id;
      const u = message("u"+i, parent, "user", "问题"+i);
      const a = message("a"+i, u.id, "assistant", "回答"+i, {usage:{input:i+1, output:2}});
      tree.push(u, a);
      saved.push({entryId:u.id, content:[text("附件"+i)]});
      path.push(u.id, a.id);
    }
    for (let leaf = 0; leaf < depth; leaf++) {
      const id = "a"+leaf;
      assert.deepEqual(resolveActiveBranch(tree,id).map(row => row.id), path.slice(0,2*leaf+2));
      const branch = [...tree, {id:"marker", type:"custom", parentId:id}];
      const summary = nativeSummary(branch, saved.toReversed());
      assert.deepEqual(summary.inputs, saved.slice(0,leaf+1));
      assert.deepEqual(summary.inactiveInputs, saved.slice(leaf+1));
      assert.equal(summary.tokenUsage.tokens.total, (leaf+1)*(leaf+6)/2);
      assert.equal(summary.tokenUsage.last.totalTokens, leaf+3);
      const restored = restoreTurns(jsonl([header,...branch]), {...header, ...summary, native:true});
      assert.deepEqual(restored.users, summary.inputs.map(input => input.entryId));
      assert.deepEqual(restored.turns.map(t => t.items[0].content), summary.inputs.map(input => input.content));
      assert.deepEqual(nativeSummary(tree, summary.inputs, summary.inactiveInputs).inputs, saved);
    }
  }
});


// 560aaab / 89f9b12. CLI and browser can advance the same native session.
test("Pi 只跳到同一版本的另一分支，重试须回到原问题之前，并保留旧附件", async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(),"easytell-tree-")));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  const file = join(cwd,"p.jsonl");
  const tree = [message("q", null,"user","问题"),message("a","q","assistant","答复"),
    message("x","a","user","分支甲"),message("y","x","assistant","答复甲"),
    message("u","a","user","分支乙"),message("v","u","assistant","答复乙")];
  const raw = jsonl([{type:"session",id:"p",cwd},...tree]);
  for (const retry of [false,true]) for (const phase of ["original","before","between","unconfirmed"]) {
    writeFileSync(file,raw);
    const meta = {id:"p",cwd,...nativeSummary(tree,[{entryId:"u",content:[text("附件")]}])};
    const before = structuredClone(meta), {branches,revision} = readTree(file,meta);
    assert.deepEqual(branches.map(b => [b.id,b.current,b.count]),[["y",false,2],["v",true,2]]);
    const selection = {revision,target:retry?"u":"y"};
    const advance = () => appendFileSync(file,jsonl([message("more","v","user","新问题")]));
    let prompts = 0;
    const proc = {async call(method,params) {
      if (method==="get_commands") {
        if (phase==="between") advance();
        return {commands:[{source:"extension",sourceInfo:{path:navigationExtension},name:"baton-navigate"}]};
      }
      if (method==="get_tree") return {leafId:phase==="original"?"a":"v"};
      assert.equal(method,"prompt");
      assert.deepEqual(JSON.parse(params.message.split(" ")[1]),{target:selection.target,leaf:"v",retry});
      prompts++;
      if (!retry && phase==="original") appendFileSync(file,jsonl([
        {type:"custom",customType:"easy-baton-branch",id:"marker",parentId:"y"}
      ]));
      return {disposition:"handled"};
    }};
    if (phase==="before") advance();
    const result = navigate({proc,meta},file,selection,retry);
    if (phase==="original") {
      await result;
      assert.deepEqual(meta.inputs.map(x=>x.entryId),retry ? ["q"] : ["q","x"]);
      assert.deepEqual(meta.inactiveInputs,[before.inputs[1]]);
    } else {
      await assert.rejects(result,/已更新|无法确认|未保存/);
      assert.deepEqual(meta,before);
    }
    assert.equal(prompts,Number(phase==="original" || phase==="unconfirmed"));
  }
});

test("Pi 检查附件时保护其他分支、转义路径和新文件，记录损坏或正忙就停止清理", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"easytell-uploads-")));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const uploadsDir = join(root,"uploads"), history = join(root,"p.jsonl");
  const files = Array.from({length:6},(_,i) => {
    const dir = join(uploadsDir,"attachment-AAA00"+i);
    mkdirSync(dir,{recursive:true});
    const path = join(dir,"样本 文件.txt");
    writeFileSync(path,"正文");
    if (i!==5) utimesSync(path,1,1);
    return path;
  });
  writeFileSync(history,jsonl([message("u",null,"user","C:\\旧目录\\attachment-aaa000\\文件"),
    message("v","u","user","attachment%2DAAA001/图"),
    message("w","u","user","attachment-AAA002/图"),
    {type:"custom",id:"marker",parentId:"u"}]).replace("AAA002","AAA00\\u0032"));
  const check = (remove = [],busy = false) => inspectUploads({uploadsDir,sessionRoots:[root],
    protectedPaths:[files[3]],remove,busy:() => busy});
  const {items,aborted} = await check();
  assert.equal(aborted,"");
  assert.deepEqual(items.filter(item => item.unused).map(item => item.path),[files[4]]);
  assert.equal((await check([files[4]],true)).aborted,"busy");
  for (const index of [0,1,2,3,5]) {
    assert.equal((await check([files[4],files[index]])).aborted,"invalid_selection");
  }
  appendFileSync(history,'{"partial":');
  const failed = await check([files[4]]);
  assert.equal(failed.aborted,"scan_failed");
  assert.ok(failed.items.every(item => !item.unused));
  assert.ok(files.every(path => existsSync(path)));
});

// 3b2c57d. Only files created in this test's private directory can be removed.
test("Pi 个人和团队删除都保护占用中的会话及独立分支", t => {
  for (const native of [true,false]) for (const changed of [true,false]) {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(),"easytell-pi-delete-")));
    t.after(() => rmSync(cwd,{recursive:true,force:true}));
    const root = join(cwd,"native");
    mkdirSync(root);
    let locked = "";
    const store = createPiStore({dataDir:join(cwd,"web"),workspace:p => p, env:{HOME:cwd,PI_CODING_AGENT_SESSION_DIR:root},
      isTeamThread:() => !native, busy:id => id === locked});
    const dir = store.storage(cwd,native);
    const create = id => {
      const sessionFile = join(dir,id+".jsonl");
      writeFileSync(sessionFile,jsonl([{type:"session",id,cwd},message("m",null,"user","消息")]));
      return store.register({sessionId:id,sessionFile},cwd,native,{});
    };
    const parent = create("parent"), child = create("child");
    const source = store.sessionFile(parent), copy = store.sessionFile(child);
    const original = readFileSync(copy,"utf8");
    locked = parent.id;
    assert.throws(() => store.remove(parent),/任务结束/);
    assert.ok(existsSync(source));
    locked = "";
    if (changed) {
      writeFileSync(source,jsonl([{type:"session",id:"another",cwd}]));
      assert.throws(() => store.remove(parent),/变化/);
      assert.ok(existsSync(source));
    } else {
      store.remove(parent);
      assert.equal(existsSync(source),false);
      assert.throws(() => store.get(parent.id),/找不到/);
    }
    assert.equal(readFileSync(copy,"utf8"),original);
    assert.equal(store.history(store.get(child.id)).turns.length,1);
  }
});
