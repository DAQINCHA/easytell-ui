import test from "node:test";
import assert from "node:assert/strict";
import { buildSessionExport } from "../public/app/threads/export.js";
import { mergeWithdrawnDraft, buildUserInput, readUserInput } from "../public/app/media/attachments.js";
import { questionAnswerText, questionReplies } from "../public/app/messages/rendering.js";
import { renderMarkdown, renderMarkdownIncremental } from "../public/app/messages/markdown.js";
import { activityGroupSummary, buildApprovalModel, summarizeActivity } from "../public/app/messages/surfaces.js";
import { agentMessageText } from "../public/shared/agent-messages.js";

const user = text => ({type:"userMessage",content:[{type:"text",text}]});
const answer = text => ({type:"agentMessage",text});
const options = {link:(url,label,img) => (img ? "图" : "链接")+"("+label+"→"+url+")"};

test("嵌套括号只解释匹配的链接，普通正文和行内代码原样保留", t => {
  const measure = process.env.EASYTELL_MEASURE === "1";
  const depths = measure ? [12000] : [1,2,3,4,9,200];
  for (const depth of depths) {
    const plain = "[".repeat(depth)+"正文"+"]".repeat(depth);
    const source = plain+"  [外部](https://example.org/a(1))";
    const before = performance.now();
    const html = renderMarkdown(source,options);
    const ms = performance.now()-before;
    assert.equal(html,"<p>"+plain+"  链接(外部→https://example.org/a(1))</p>");
    if (measure) t.diagnostic(JSON.stringify({depth,ms}));
    for (const prefix of ["","!"]) {
      const url = "a"+"(".repeat(depth)+"1"+")".repeat(depth)+".jpg";
      const link = prefix+"["+plain+"]("+url+")";
      assert.equal(renderMarkdown(link,options),"<p>"+(prefix ? "图" : "链接")+"("+plain+"→"+url+")</p>");
      assert.equal(renderMarkdown("\x60"+link+"\x60",options),"<p><code>"+link+"</code></p>");
    }
  }
});

test("附件随原草稿往返，撤回保留新输入并去掉重复附件", () => {
  for (const title of ["图片.png","图(1) 空 格.jpg","文字.txt","名\"称.pdf","记录.md"]) {
    for (const body of ["","正文","两行\n正文","含附件路径：手写说明"]) {
      const path = "/saved/agent/uploads/attachment-Z9af21/"+title;
      const file = {title,path,source:"attachment"};
      const input = buildUserInput(body,[file]);
      const result = readUserInput(input);
      assert.deepEqual(result,{text:body, files:[file],other:[]});
      const current = {text:"新输入",mentions:[file]};
      for (const source of [null,{text:body,mentions:[file]}]) {
        const merged = mergeWithdrawnDraft(current,source,input);
        assert.deepEqual(merged.mentions,[file]);
        assert.equal(merged.text,body ? "新输入\n\n"+body : "新输入");
        assert.equal(current.text,"新输入");
      }
    }
  }
});

test("流式追加和改写后，所有段落都与一次性解析相同", () => {
  const parts = ["段落","[文](a(b))","**强**","# 标题","> 引用","- 列表","---","a | b","---|---","~~~js\nx\n~~~"];
  for (const a of parts) for (const b of parts) for (const c of parts) {
    let state;
    for (const source of [a, a+"\r\n"+b, [a,b,c].join("\n"), [a,b,c,"下一行"].join("\n"), a+"\n---|---\n1|2"]) {
      const result = renderMarkdownIncremental(source,options,state);
      const html = result.state.blocks.map(block => block.html);
      assert.equal(html.join(""),renderMarkdown(source,options),source);
      assert.deepEqual(html.slice(0,result.prefixCount),state?.blocks.slice(0,result.prefixCount).map(b => b.html) ?? []);
      state = result.state;
    }
  }
});

test("代码块内外都遮掉已登记的本地引用", async () => {
  for (const fence of ["", "~~~", "\x60\x60\x60", "~~~~"]) for (const format of ["html","md"]) {
    const citation = ":codex-file-citation{path=/local-only/project.txt}";
    const turns = [{items:[answer(fence+"\n"+citation+"\n"+fence)]}];
    const file = await buildSessionExport({name:citation},turns,format,"助手");
    assert.doesNotMatch(file.body+file.filename,/local-only|codex-file-citation/);
  }
});

// 89f9b12 / ce43271. Questions can be followed by their reply on a later page.
test("多题答复跨页配对，保密答案、附件原件、工具输出和内部注记不进导出文件", async () => {
  for (const format of ["md","html"]) for (let n = 1; n <= 4; n++) for (let secret = 0; secret < n; secret++) {
    const questions = Array.from({length:n},(_,i) => ({title:"问题"+i, isSecret:i === secret}));
    const values = questions.map((q,i) => q.isSecret ? "private-answer" : "公开回答"+i);
    const ask = {type:"agentMessage",questions}, reply = user(questionAnswerText(questions,values));
    assert.deepEqual(questionReplies([reply],[ask]),[{question:ask,reply,values}]);
    const note = "公开正文\n<oai-mem-citation>internal-note</oai-mem-citation>";
    assert.equal(agentMessageText(answer(note)),"公开正文");
    const turns = [{items:[ask]}, {items:[reply,answer(note),{type:"commandExecution",aggregatedOutput:"tool-output"},
      answer("[本地](/local-only/a.txt) :codex-file-citation{path=/local-only/b.txt}"),
      user('附件路径："/storage/uploads/attachment-123abc/说明.pdf"'),answer("data:image/png;base64,YWJj")]}];
    const {body,filename} = await buildSessionExport({},turns,format,"助手");
    assert.doesNotMatch(body+filename,/private-answer|internal-note|tool-output|local-only|attachment-123abc|YWJj/);
    for (const value of ["公开正文","说明.pdf","内容已隐藏",...values.filter(v => v !== "private-answer")]) {
      assert.ok(body.includes(value));
    }
  }
});

test("保密回答含下一题的标题时两种切分都合法，不猜分界，也不把它写进导出标题", async () => {
  for (const title of ["乙","乙\n标题","甲"]) for (const isSecret of [true,false]) {
    const questions = [{title:"甲",isSecret},{title,isSecret:!isSecret}];
    const marker = "\n"+title+"：";
    const first = questionAnswerText(questions,["left"+marker+"private-value","right"]);
    const second = questionAnswerText(questions,["left","private-value"+marker+"right"]);
    assert.equal(first,second);
    const items = [{type:"agentMessage",questions},user(first)];
    assert.deepEqual(questionReplies(items)[0].values,Array(2).fill("（内容已隐藏）"));
    for (const format of ["md","html"]) {
      const {body,filename} = await buildSessionExport({},[{items}],format,"助手");
      assert.doesNotMatch(body+filename,/private-value/);
      assert.ok(body.includes("内容已隐藏"));
    }
  }
});

test("审批拒绝和实际执行失败的提示始终有别，选项不超出请求范围", () => {
  for (const command of ["ls","cat README.md","rg test","node server.js",""]) {
    const data = status => summarizeActivity({type:"commandExecution",status,command});
    assert.equal(data("declined").label,"已拒绝命令");
    assert.equal(data("failed").label,"命令运行失败");
    assert.equal(data("declined").tone,"error");
    assert.equal(data("inProgress").active,true);
    assert.equal(data("completed").active,false);
  }
  const choices = ["accept","decline","cancel","acceptForSession"];
  for (let mask = 0; mask < 16; mask++) {
    const availableDecisions = choices.filter((_,i) => (mask >> i) & 1);
    const model = buildApprovalModel({method:"item/commandExecution/requestApproval",params:{availableDecisions}});
    const actions = [model.primary,model.deny,...model.options].filter(Boolean);
    assert.deepEqual(actions.map(a => a.decision).sort(),availableDecisions.toSorted());
  }
});

test("拒绝的命令不计入执行数，最新运行中的操作优先于已完成摘要", () => {
  const command = status => ({type:"commandExecution",status,command:"npm start"});
  for (let n = 1; n <= 8; n++) for (let declines = 0; declines <= n; declines++) {
    const items = Array.from({length:n},(_,i) => command(i < declines ? "declined" : "completed"));
    for (const order of [items,items.toReversed()]) {
      const group = activityGroupSummary(order);
      const parts = [];
      if (declines < n) parts.push("已运行 "+(n-declines)+" 条命令");
      if (declines) parts.push("已拒绝 "+declines+" 条命令");
      assert.equal(group.label,parts.join("、"));
      assert.equal(group.active,false);
      const latest = {type:"webSearch",status:"running"};
      const busy = activityGroupSummary([command("inProgress"),...order,latest,command("completed")]);
      assert.deepEqual(busy,{active:true,label:"正在搜索网页",item:latest});
    }
  }
});
