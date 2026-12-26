import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { agentData, engines, loadEngine, selectEngines } from "../lib/agents/registry.js";
import { createApplication } from "../lib/application.js";
import { createTemplateStore } from "../lib/threads/library.js";
import { childEnvironment, privateAgentDirectory } from "../lib/config/agent-compatibility.js";
import { copyTypes, webData } from "../lib/config/web-data.js";
import { createAdminLogin } from "../lib/security/password-store.js";
import { checkBrowserRpc, createPasswordSession, isRequestAuthorized, passwordSessionCookie } from "../lib/security/server-security.js";
import { loaders } from "../public/agents/registry.js";

const appRoot = resolve(import.meta.dirname,"..");
const ids = engines.map(e => e.id);
const enabled = selectEngines(ids.join(","));
function isolated(t) {
  const root = mkdtempSync(join(tmpdir(),"easytell-entry-"));
  const original = process.env;
  process.env = {HOME:root};
  t.after(() => {
    process.env = original;
    rmSync(root,{recursive:true,force:true});
  });
  return root;
}

test("入口任意排列不改登记、存储前缀和登录归属，旧配置冲突须拒绝", t => {
  const root = isolated(t);
  function permutations(order) {
    if (order.length) {
      assert.deepEqual(selectEngines(" "+order.join(", ")+" "),order.map(id => enabled.find(e => e.id===id)));
      assert.equal(createAdminLogin(root).secret,null);
    }
    for (const id of ids) if (!order.includes(id)) permutations([...order,id]);
  }
  permutations([]);
  assert.equal(new Set(enabled.map(e => e.storagePrefix)).size,enabled.length);
  assert.deepEqual(selectEngines().map(e => e.id),["codex","pi"]);
  for (const invalid of [""," ","pi,pi","pi,","unknown","both,agy","admin"]) assert.throws(() => selectEngines(invalid));
  for (const key of ["BATON_PI_PASSWORD","EASYTELL_CODEX_PASSWORD"]) {
    process.env[key] = "legacy";
    assert.equal(createAdminLogin(root).secret,"legacy");
    delete process.env[key];
  }
  Object.assign(process.env,{BATON_PI_PASSWORD:"one",EASYTELL_CODEX_PASSWORD:"two",PI_PASSWORD:"legacy",CODEX_WEBUI_PASSWORD:"old"});
  assert.throws(() => createAdminLogin(root),/多套/);
  process.env.EASYTELL_PASSWORD = "shared";
  assert.equal(createAdminLogin(root).secret,"shared");
  assert.deepEqual(childEnvironment(),{HOME:root});
});

test("登录只属于对应入口，团队不借用管理员身份，过期即失效", () => {
  const secret = "test-only";
  const {token,expiresAt} = createPasswordSession(secret,{now:1,ttlMs:20});
  for (const team of [false,true]) for (const agent of ["shared","admin",...ids]) {
    const cookie = passwordSessionCookie(token,{team,agent,secure:true}).split(";")[0];
    for (const same of [true,false]) for (const time of [1,expiresAt-1,expiresAt]) {
      const request = {team,agent:same ? agent : "other",cookie,accessToken:secret,now:time,hostHeader:"example.org"};
      assert.equal(isRequestAuthorized(request),same && time<expiresAt);
      assert.equal(isRequestAuthorized({...request,team:!team}),false);
      assert.equal(isRequestAuthorized({...request,fetchSite:"cross-site"}),false);
    }
  }
});

test("停用入口仍保留历史路径保护和备份声明，账号信息不在可复制数据里", () => {
  for (const [id,rule] of Object.entries(agentData)) {
    for (const name of rule.privateNames) assert.ok(privateAgentDirectory(name.toUpperCase()));
    const data = webData[id];
    for (const target of [data,data.team.workspaces("a".repeat(64))]) {
      assert.equal(target["webui-library.json"],"library");
      assert.equal(target["webui-import.json"],"import");
      assert.equal(target.uploads("attachment-Ab19C0")("test.png"),"upload");
      assert.equal(target.uploads("attachment-"),false);
    }
    for (const n of [0,1,63,65,128]) assert.equal(data.team.workspaces("a".repeat(n)),false);
    assert.ok(!Object.hasOwn(copyTypes,data["login.json"]));
    assert.ok(!Object.hasOwn(copyTypes,data["team-access.json"]));
  }
  assert.equal(webData.pi.sessions("test.jsonl"),"localSession");
  assert.equal(webData.pi.index("test.json"),"sessionIndex");
  assert.equal(webData.agy["webui-sessions.json"],"sessionIndex");
});

test("真实登记表中的操作逐项核对能力，排队也要先检查，永久删除须按编号确认", async () => {
  const supported = new Set();
  for (const entry of enabled) {
    const {capabilities:c} = await loadEngine(entry);
    for (const key of Object.keys(loaders)) if (c[key]) supported.add(key);
    const check = (method,params,allowed) => {
      if (allowed) assert.deepEqual(checkBrowserRpc(method,params,c),params);
      else assert.throws(() => checkBrowserRpc(method,params,c));
    };
    for (const [method,feature] of Object.entries({
      "host/modelQuota":"modelQuota", "host/thread/fork":"fork","turn/steer":"steer",
      "host/thread/tree":"nativeTree","thread/archive":"archive","account/logout":"account","host/skills":"skills"
    })) check(method,{},c[feature]);
    for (const confirmDelete of [undefined,"b","a"]) {
      check("thread/delete",{threadId:"a",confirmDelete},c.deleteThread && (!c.confirmNativeDelete || confirmDelete==="a"));
    }
    for (const [key,turn] of [["plan",{collaborationMode:{mode:"plan"}}],["permissions",{sandbox:"read-only"}],["skills",{input:[{type:"skill"}]}]]) {
      check("turn/start",turn,c[key]);
      check("host/queue",{action:"add",turn},c.queue && c[key]);
    }
    check("host/queue",{action:"insert"},c.queue && c.steer);
    for (const name of ["piRetry","branchRetry"]) {
      check("host/queue",{turn:{[name]:true}},false);
      if (c.nativeTree) assert.deepEqual(checkBrowserRpc("turn/start",{[name]:true},c),{branchRetry:true});
      else check("turn/start",{[name]:true},false);
    }
    check("unknown/action",{},false);
  }
  assert.deepEqual(supported,new Set(Object.keys(loaders)));
});

// Exercise real request handlers with isolated, unconnected adapters. The measured
// interval includes authorization, path resolution, cache lookup and response construction.
test("各入口登录页和主页面分开，静态资源内容、压缩、版本与条件请求一致", async t => {
  const measure = process.env.EASYTELL_MEASURE === "1";
  const root = isolated(t);
  process.env.EASYTELL_PASSWORD = "test-only";
  const admin = createAdminLogin(root), templates = createTemplateStore(root);
  const teamAccess = {initial:() => ({enabled:false,workspaces:[]}),register() {},allows:() => true,
    workspaceAvailable:() => true, secret:() => "team-only",entrances:() => enabled.map(({id,name}) => ({id,name}))};
  const apps = [], entrances = [];
  for (const entry of enabled) {
    const app = createApplication({engine:await loadEngine(entry),appRoot,dataDir:join(root,entry.id),admin,
      templates,entrances,listeners:[{address:"127.0.0.1"}],protectedRoots:() => [],teamAccess});
    t.after(() => app.close());
    apps.push(app);
    entrances.push(app.entrance);
  }
  const teamCookie = passwordSessionCookie(createPasswordSession("team-only").token,{team:true,agent:"shared"});
  for (const app of apps) {
    async function get(path,headers = {},team = false,chunks = null) {
      const req = Object.assign(Readable.from(chunks || []),{method:chunks ? "POST" : "GET",team,agent:team ? "shared" : "admin",
        headers:{host:"127.0.0.1",...headers},socket:{remoteAddress:"127.0.0.1"}});
      const res = {writeHead(status,headers) { Object.assign(this,{status,headers}); return this; }, end(body) { this.body=body; }};
      await app.handleHttp(req,res,new URL(path,"http://127.0.0.1"));
      return res;
    }
    const login = await get("/",{},true);
    assert.doesNotMatch(login.body,/name="webui-config"/);
    assert.match(login.body,/src="\/app\/login.js\?v=/);
    assert.equal((await get("/app/main.js",{},true)).status,401);
    for (const team of [false,true]) {
      const page = await get("/index.html",{cookie:teamCookie},team);
      const config = JSON.parse(decodeURIComponent(page.body.match(/name="webui-config" content="([^"]+)"/)[1]));
      assert.equal(config.agent.id,app.entrance.id);
      assert.equal(!!config.team,team);
      for (const key of ["modelQuota","manageUploads"]) assert.equal(config.capabilities[key],!team && app.entrance.capabilities[key]);
      assert.match(page.headers["cache-control"],/no-store/);
      for (const [,path] of page.body.matchAll(/(?:href|src)="(\/[^"]+\?v=[a-f0-9]+)"/g)) {
        assert.match((await get(path)).headers["cache-control"],/immutable/);
      }
    }
    const paths = ["/app/main.js","/app/styles/base.css","/agents/registry.js","/assets/icons/favicon.svg","/app/login.js"];
    const requests = [];
    for (const path of paths) for (const encoding of ["identity","gzip"]) {
      const headers = {"accept-encoding":encoding};
      const response = await get(path,headers);
      assert.equal(response.status,200);
      assert.equal(response.headers["content-encoding"],encoding==="gzip" ? "gzip" : undefined);
      const body = encoding==="gzip" ? gunzipSync(response.body) : response.body;
      assert.deepEqual(body,readFileSync(join(appRoot,"public",path)));
      const conditional = {...headers,"if-none-match":response.headers.etag};
      assert.equal((await get(path,conditional)).status,304);
      assert.equal((await get(path,{"if-none-match":response.headers.etag,"accept-encoding":encoding==="gzip" ? "identity" : "gzip"})).status,200);
      requests.push([path,headers],[path,conditional]);
    }
    if (!measure && app===apps[0]) {
      const auth = "/api/auth/login";
      const data = Buffer.from(JSON.stringify({password:"test-only",text:"三字节"}));
      const upload = "/api/files/upload?name=test.bin";
      const binary = {"content-type":"application/octet-stream"};
      for (let i=0; i<=data.length; i++) {
        const chunks = [data.subarray(0,i),data.subarray(i)];
        assert.equal((await get(auth,{},false,chunks)).status,200);
        if (i % 5) continue;
        const response = await get(upload,binary,false,chunks);
        assert.equal(response.status,201);
        const {path} = JSON.parse(response.body);
        assert.ok(path.startsWith(join(root,app.entrance.id,"uploads")+"/"));
        assert.deepEqual(readFileSync(path),data);
      }
      assert.equal((await get(upload,{...binary,"content-length":26214401},false,[])).status,413);
      assert.equal((await get(auth,{},false,[Buffer.alloc(4096,32),data])).status,401);
      assert.equal((await get(auth,{cookie:teamCookie},false,[Buffer.from("{}")])).status,401);
      assert.equal((await get(auth,{origin:"https://example.org"},false,[data])).status,401);
      for (const path of ["/app/","/.private","/missing","/%00","/app/%5Clogin.js"]) assert.equal((await get(path)).status,404);
    }
    if (measure && app===apps[0]) {
      const count = 5000, start = performance.now();
      let unchanged = 0;
      for (let i=0; i<count; i++) {
        const res = await get(...requests[i%requests.length]);
        if (res.status===304) unchanged++;
      }
      t.diagnostic(JSON.stringify({count,ms:performance.now()-start}));
      assert.equal(unchanged,count/2);
    }
  }
});
