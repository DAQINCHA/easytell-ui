import test from "node:test";
import assert from "node:assert/strict";
import { createPiEvents } from "../lib/agents/pi/events.js";
import { createAgyEvents } from "../lib/agents/agy/events.js";
import { parseRollout } from "../lib/agents/codex/live-session-service.js";

const ignore = () => {};

test("交错工具输出只更新同一轮的对应编号，结束顺序不改变位置", t => {
  const measure = process.env.EASYTELL_MEASURE === "1";
  for (const n of measure ? [10000] : [1,3,8,19]) {
    const ids = Array.from({length:n},(_,i) => "tool-"+i);
    for (const kind of ["pi","agy"]) {
      const row = {id:"t",turns:[],meta:{id:"t",inputs:[]},submitted:[]};
      const pi = createPiEvents({store:{save:ignore},onMessage:ignore}), agy = createAgyEvents(ignore,ignore);
      for (let round=0; round<(measure ? 1 : 3); round++) {
        const turn = kind==="pi" ? pi.begin(row) : agy.begin(row,[],true);
        const event = (id,start,value) => {
          if (kind==="pi") pi.record(row,{type:start ? "tool_execution_start" : "tool_execution_end",
            toolCallId:id,toolName:"read",result:{content:value}});
          else agy.update(row,{sessionUpdate:start ? "tool_call" : "tool_call_update",toolCallId:id,title:"read",
            status:start ? "in_progress" : "completed",content:[{content:{text:value}}]});
        };
        const finish = round===0 ? ids.toReversed() : ids;
        const before = performance.now();
        for (const id of ids) event(id,true,"");
        for (const id of finish) event(id,false,round+"-"+id);
        const ms = performance.now()-before;
        const tools = turn.items.filter(item => item.type==="dynamicToolCall");
        assert.deepEqual(tools.map(item => item.id),ids);
        assert.deepEqual(tools.map(item => item.aggregatedOutput),ids.map(id => round+"-"+id));
        assert.ok(tools.every(item => item.status==="completed"));
        if (measure) t.diagnostic(JSON.stringify({kind,n,ms}));
        if (kind==="pi") pi.finish(row,"completed");
        else agy.finish(row,"completed");
      }
    }
  }
});

test("Pi 只在最终结算时放行下一轮，文字增量和完整回复合并为同一条", () => {
  for (const stopReason of ["stop","error","aborted"]) for (const n of [1,2,11]) {
    const events = [], row = {meta:{id:"p",inputs:[]},submitted:[]};
    const pi = createPiEvents({store:{save:ignore},onMessage:m => events.push(m)});
    const turn = pi.begin(row);
    for (let i=0;i<n;i++) {
      pi.record(row,{type:"message_update",assistantMessageEvent:{type:"text_delta",delta:"文"}});
      pi.record(row,{type:"message_end",message:{role:"assistant",content:"文字"+i,stopReason}});
      pi.record(row,{type:"agent_end"});
      assert.equal(row.turn,turn);
      assert.equal(turn.items.length,i+1);
      assert.equal(turn.items.at(-1).text,"文字"+i);
    }
    pi.record(row,{type:"agent_settled"});
    pi.record(row,{type:"agent_settled"});
    assert.equal(events.filter(e => e.method==="turn/completed").length,1);
    assert.equal(turn.status,({stop:"completed",error:"failed",aborted:"interrupted"})[stopReason]);
  }
});

test("Codex 同一条插入消息新旧事件重叠时保留一条，带选项的回复不丢问题", () => {
  for (const text of ["问题","x\ny","🙂"]) {
    const messages = [
      {type:"task_started",turn_id:"t"},{type:"user_message",message:"开头"},
      {type:"user_message",message:text},
      {type:"item_completed",turn_id:"t",item:{type:"UserMessage",id:"u",content:[{text}]}},
      {type:"item_completed",turn_id:"t",item:{type:"AgentMessage",id:"m",delivery:"async",questions:[{id:"q"}],content:[{text}]}}
    ].map(payload => ({type:"event_msg",payload}));
    messages.push({type:"response_item",payload:{type:"message",id:"m",role:"assistant",content:[{text}]}});
    const {turn} = parseRollout(messages.map(m => JSON.stringify(m)).join("\n"));
    assert.deepEqual(turn.items.map(i => i.id),["u","m"]);
    assert.deepEqual(turn.items[1].questions,[{id:"q"}]);
    assert.ok(turn.items[0].legacyId);
  }
});
