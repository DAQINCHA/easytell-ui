import test from "node:test";
import assert from "node:assert/strict";
import { page, turnPage } from "../lib/threads/paging.js";
import { parseThreadSearch, searchThreads } from "../lib/threads/search.js";

test("正反向任意窗口都与先排序再截取相同，摘要不改动原文", () => {
  for (const n of [...Array(16).keys(),201]) {
    const rows = Object.freeze(Array.from({length:n}, (_, id) => Object.freeze({id, items:[
      {type:"userMessage"}, {type:"commandExecution"}, {type:"agentMessage"}
    ]})));
    for (const reverse of [false,true]) {
      const ordered = reverse ? rows.toReversed() : rows;
      for (const limit of [-1,0,1,3,8,200,900]) {
        const size = Math.min(200, Math.max(1, limit || 50));
        for (let offset = -1; offset <= n+1; offset++) {
          const start = Math.max(0, offset), cursor = String(offset);
          const expected = ordered.slice(start,start+size);
          const p = {cursor, limit, sortDirection:reverse ? "desc" : "asc"};
          const full = page(rows, p, reverse);
          assert.deepEqual(full.data, expected);
          assert.equal(full.nextCursor, start+size < n ? String(start+size) : null);
          const summary = turnPage(rows, {...p,itemsView:"summary"});
          assert.equal(summary.nextCursor, full.nextCursor);
          assert.deepEqual(summary.data.map(t => t.id), expected.map(t => t.id));
          for (const turn of summary.data) {
            assert.deepEqual(turn.items.map(i => i.type), ["userMessage","agentMessage"]);
            assert.equal(rows[turn.id].items.length, 3);
          }
        }
      }
    }
  }
});

test("正文搜索接着游标翻页不重不漏，名称只给没有正文命中的会话兜底", async () => {
  for (const archive of [true,false]) {
    for (const count of [0,1,30,51,117]) {
      const threads = [{id:"match", name:"HIT"}, {id:"title", name:"hit"}, {id:"hidden", ephemeral:true}];
      const turns = Array.from({length:count}, (_,i) => ({
        id:"t"+i, items:[{type:"agentMessage", id:"m"+i, text:"  Hit   \n find  "}]
      }));
      const query = " HiT ", found = [], seen = new Set();
      const request = async (method,p) => {
        if (method === "thread/list") return {data:p.archived ? [{id:"old", name:"hit"}] : threads};
        assert.equal(method, "thread/turns/list");
        assert.ok(["match","title","old"].includes(p.threadId));
        assert.equal(p.itemsView,"summary");
        return turnPage(p.threadId === "match" ? turns : [], {...p,limit:3});
      };
      let cursor;
      do {
        assert.ok(!seen.has(cursor));
        seen.add(cursor);
        const result = await searchThreads({request,group:rows => rows, signal:new AbortController().signal},
          parseThreadSearch({cursor,query}), archive);
        found.push(...result.items.map(x => x.turnId ?? x.thread.id));
        cursor = result.nextCursor;
      } while (cursor);
      const expected = count ? turns.toReversed().map(t => t.id) : ["match"];
      assert.deepEqual(found,[...expected,"title",...(archive ? ["old"] : [])]);
    }
  }
});
