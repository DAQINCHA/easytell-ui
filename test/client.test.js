import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { Worker, workerData } from "node:worker_threads";
import { once } from "node:events";
import vm from "node:vm";
import { sizePanels } from "../public/app/ui/core.js";

const root = new URL("../public/",import.meta.url);
const read = file => readFileSync(new URL(file,root),"utf8");
const scripts = readdirSync(root,{recursive:true}).filter(file => file.endsWith(".js"));

// Link only. Browser globals and CLI processes are not needed to check the import graph.
async function linkModules() {
  const modules = new Map();
  for (const path of scripts) {
    const identifier = new URL(path,root).href;
    modules.set(identifier,new vm.SourceTextModule(read(path),{identifier}));
  }
  function resolve(specifier,from) {
    const target = new URL(specifier,from.identifier);
    assert.ok(modules.has(target.href),from.identifier+" → "+specifier);
    const owner = path => path.slice(root.href.length).match(/^agents\/([^/]+)\//)?.[1];
    if (owner(target.href) && !from.identifier.endsWith("/agents/registry.js")) {
      assert.equal(owner(from.identifier),owner(target.href),specifier);
    }
    return modules.get(target.href);
  }
  for (const [url,mod] of modules) {
    if (mod.status==="unlinked") await mod.link(resolve);
    for (const [,path] of read(url).matchAll(/\bimport\(['"](.+?)['"]\)/g)) resolve(path,mod);
  }
}

if (workerData==="link") {
  await linkModules();
} else {
  test("网页所有静态导入能连接，动态入口存在，专属模块不跨 Agent 引用", async () => {
    const worker = new Worker(new URL(import.meta.url),{workerData:"link",execArgv:["--experimental-vm-modules"]});
    assert.deepEqual(await once(worker,"exit"),[0]);
  });

  test("离线处理只接管本站页面导航，不缓存或替换会话、请求和附件", async () => {
    const origin = "https://example.org";
    const hooks = {};
    let online = false;
    vm.runInNewContext(read("sw.js"),{
      self:{location:{origin},addEventListener:(name,fn) => hooks[name]=fn},
      URL,Response,fetch:async () => { if (online) return "online"; throw new Error("offline"); }
    });
    for (online of [true,false]) for (const method of ["GET","POST"]) for (const mode of ["cors","navigate"]) {
      for (const host of [origin,"https://other.org"]) for (const path of ["/","/index.html","/api/rpc","/api/files/download","/app/main.js"]) {
        let result;
        hooks.fetch({request:{method,mode,url:host+path+"?agent=example"},respondWith:value => result=value});
        const handled = host===origin && method==="GET" && mode==="navigate" && ["/","/index.html"].includes(path);
        if (!handled) assert.equal(result,undefined);
        else if (online) assert.equal(await result,"online");
        else {
          const response = await result;
          assert.equal(response.headers.get("cache-control"),"no-store");
          assert.match(await response.text(),/重新连接/);
        }
      }
    }
  });

  test("窗口缩放不覆盖面板偏好，停靠时预留对话区，手机开合不改桌面设置", () => {
    const panels = read("app/ui/panels.js");
    assert.match(panels,/key:'easy-baton-panel-width-left', storage:localStorage/);
    assert.match(panels,/localStorage\.setItem\('easy-baton-sidebar-collapsed'/);
    assert.match(read("index.html"),/localStorage\.getItem\('easy-baton-sidebar-collapsed'/);
    for (const drawer of [true,false]) for (const collapsed of [true,false]) for (const preferred of [280,350,480,1024]) {
      const left = {preferred,min:220}, right = {preferred,min:280};
      for (let width=280;width<=2048;width++) {
        const overlay = width<=1200;
        sizePanels(left,right,width,drawer,collapsed,overlay);
        for (const item of [left,right]) {
          assert.ok(item.min<=item.width && item.width<=item.max && item.width<=preferred);
          assert.equal(item.preferred,preferred);
        }
        if (!overlay) assert.ok(width-right.width-(drawer || collapsed ? 0 : left.width)>=440);
      }
    }
  });

  // Structural contracts. These do not measure rendered pixels or interact with a browser.
  test("手机和桌面复用同一组按钮，名称表单的输入、提交和错误区域齐全", () => {
    const html = read("index.html"), panels = read("app/ui/panels.js"), main = read("app/main.js");
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size,ids.length);
    for (const key of ["mobileMore","mobileActions","sidebarSearchButton","threadSearch","newTask","mobileNew",
      "agentPicker","toggleSidePanel","regenerateTitle","labelDialog","labelTitle","labelInput","labelError","labelForm"]) {
      assert.ok(ids.includes(key),key);
    }
    assert.match(html,/id="labelForm"[^>]*>[\s\S]*?<button type="submit"/);
    assert.match(panels,/menu\.append\(picker, panel, title\)/);
    for (const id of ["newTask","mobileNew"]) assert.ok(main.includes("$('#"+id+"').onclick = () => startNewTask()"));
  });

  test("菜单查询只有手动打开这一个入口，额度栏固定高度，两行时重置时间并排", () => {
    const ui = scripts.map(read).join("\n"), css = read("app/styles/base.css");
    assert.equal([...ui.matchAll(/modelQuota\?\.refresh\(/g)].length,1);
    assert.match(read("app/ui/settings.js"),/button\.onclick = [^{]+\{\s+if \(!menu\.hidden\) return closeToolsMenu\(\);[^}]*checkCliUpdate\(\);[^}]*modelQuota\?\.refresh\(\)/);
    assert.match(read("app/connection/agent.js"),/toggleAttribute\("data-account", !!hasQuota\)/);
    const box = css.match(/#sidebarUsageDetails\[data-account\] \{([^}]+)\}/)[1];
    for (const rule of ["height:60px","padding-block:0","overflow-y:auto"]) assert.ok(box.includes(rule));
    for (const [target,area] of [["strong","1/3"],[".usage-detail small","1/2"],["progress","2/1/3/-1"]]) {
      assert.ok(css.includes("#sidebarUsageDetails:has(.usage-detail + .usage-detail) "+target+" { grid-area:"+area));
    }
    for (const selector of [".unread-dot","#cliVersionInfo[data-update] #cliVersion::before"]) {
      const style = css.split(selector+" {")[1].split("}")[0];
      for (const part of ["width:7px","height:7px","box-shadow:0 0 0 3px"]) assert.ok(style.includes(part));
    }
  });

  test("Mac 专属布局和设备入口只由客户端注入，复制完成后只清理两类属性再校验", () => {
    const web = [read("index.html"),read("app/styles/base.css"),...scripts.map(read)].join("\n");
    const shell = read("../shells/swift/resources/shell.js");
    const swift = read("../shells/swift/sources/shell-window-controller.swift");
    for (const id of ["macHostSwitch","__codexShell","codex-shell-permission","webkit.messageHandlers"]) {
      assert.ok(shell.includes(id) && !web.includes(id),id);
    }
    for (const channel of ["shellLayout","shellHosts"]) {
      assert.ok(shell.includes("messageHandlers."+channel) && swift.includes('name: "'+channel+'"'));
    }
    const build = read("../shells/swift/build.sh");
    const steps = build.split("\n").filter(line => /^(?:ditto |xattr |codesign --verify )/.test(line));
    assert.equal(steps.shift(),'ditto "$bundle" "$output"');
    assert.equal(steps.pop(),'codesign --verify --strict "$output"');
    const remove = steps.map(s => s.match(/^xattr -drs ([\w.]+) "\$output"$/)[1]);
    const attributes = ["com.apple.ResourceFork","com.apple.FinderInfo","com.apple.quarantine","other"];
    assert.deepEqual(remove.toSorted(),attributes.slice(0,2).sort());
    for (let mask=0;mask<16;mask++) {
      const input = attributes.filter((_,i) => mask>>i & 1);
      assert.deepEqual(input.filter(x => !remove.includes(x)),input.filter(x => attributes.indexOf(x)>=2));
    }
  });
}
