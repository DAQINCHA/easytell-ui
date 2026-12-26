// 手动备份 EasyTell UI 的网页数据。原生 CLI 会话库和凭据不在复制范围内。
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  createReadStream, createWriteStream, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, realpathSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { engines } from "../lib/agents/registry.js";
import { inside, privatePath } from "../lib/folder-service.js";
import { createTeamAccess } from "../lib/team-access.js";
import { setting } from "../lib/environment.js";

const project = resolve(import.meta.dirname, "..");
const source = resolve(setting("DATA_DIR") || join(project, "data"));
const format = "easy-baton-web-1";
const byName = (a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
process.umask(0o077);

function requireSafe(condition, message) {
  if (!condition) throw new Error(message);
}

// 只收录应用认识的数据，保留未开放工作区的会话归属。拒绝跟随符号链接。
function inventory(root, snapshot = false) {
  const rows = [];
  function visit(dir) {
    for (const entry of readdirSync(join(root, dir), {withFileTypes:true})) {
      const name = dir ? dir + "/" + entry.name : entry.name;
      requireSafe(!entry.isSymbolicLink(), "数据目录中有符号链接，已停止。");
      const required = /\/(uploads|workspaces|sessions|index)(\/|$)/.test(dir);
      if (entry.isDirectory()) {
        if (/^(codex|pi)(\/team(\/workspaces(\/[a-f0-9]{64})?)?)?$/.test(name) ||
            /^(codex|pi)\/(team\/workspaces\/[a-f0-9]{64}\/)?uploads(\/attachment-[a-z0-9]{6})?$/i.test(name) ||
            /^pi\/(index|sessions)$/.test(name)) visit(name);
        else requireSafe(!snapshot && !required, "数据中有无法识别的目录，请检查备份范围。");
        continue;
      }
      const upload = /^(codex|pi)\/(team\/workspaces\/[a-f0-9]{64}\/)?uploads\/attachment-[a-z0-9]{6}\/[^/]+$/i.test(name);
      const teamSettings = name === "team-access.json";
      const business = upload || name === "templates.json" ||
        /^(codex|pi)\/(team\/workspaces\/[a-f0-9]{64}\/)?webui-(library|import)\.json$/.test(name) ||
        /^pi\/(index\/[^/]+\.json|sessions\/[^/]+\.jsonl)$/.test(name);
      // 原始团队设置仅参与变更检测，绝不直接复制。
      if (!business && !teamSettings && !/^(codex|pi)\/team-access\.json$/.test(name)) {
        requireSafe(!snapshot && !required, "发现未识别的备份文件或附件。");
        continue;
      }
      if (business) requireSafe(!privatePath(entry.name) && !/^(auth\.json|login\.json|team-access\.json|.*\.(cer|der))$/i.test(entry.name),
        "备份范围内出现受保护的文件名，已停止。");
      requireSafe(entry.isFile() && (!snapshot || business || teamSettings), "发现无效的数据文件。");
      const stat = lstatSync(join(root, name));
      rows.push({name, size:stat.size, stamp:[stat.ino, stat.ctimeMs, stat.mtimeMs], copy:business || snapshot});
    }
  }
  visit("");
  return rows.sort(byName);
}

// 复用服务的旧版工作区合并规则，输出时只取授权名单和目录，不保存口令或登录状态。
function closedTeamSettings() {
  const team = createTeamAccess({root:source, enabled:engines, listeners:[]}).status();
  const allowed = team.agents.filter(a => a.allowed).map(a => a.id);
  requireSafe(allowed.length, "无法识别原有团队授权。");
  const workspaces = team.workspaces.map(({id, name, path}) => ({id, name, path}));
  return JSON.stringify({revision:0, enabled:false, allowed, workspaces, defaultId:team.defaultId}) + "\n";
}

async function collect(root, rows, destination) {
  const files = [];
  for (const {name, size, copy} of rows) {
    if (!copy) continue;
    const hash = createHash("sha256");
    const path = join(root, name);
    if (destination) {
      const file = join(destination, name);
      mkdirSync(dirname(file), {recursive:true});
      const stream = createReadStream(path);
      stream.on("data", chunk => hash.update(chunk));
      await pipeline(stream, createWriteStream(file, {flags:"wx"}));
    } else {
      for await (const chunk of createReadStream(path)) hash.update(chunk);
    }
    files.push({name, size, sha256:hash.digest("hex")});
  }
  return files;
}

async function verify(root, expected) {
  const files = await collect(root, inventory(root, true));
  requireSafe(JSON.stringify(files) === JSON.stringify(expected), "备份文件清单或内容校验不一致。");
  const team = JSON.parse(readFileSync(join(root, "team-access.json"), "utf8"));
  requireSafe(team.enabled === false && !team.password && !team.loginSource && !team.session, "备份中的团队设置无效。");
  return files;
}

function destinationParent(dir) {
  const parent = realpathSync(dir);
  requireSafe(!inside(parent, project) && !inside(parent, realpathSync(source)) &&
    !parent.split(sep).includes("public"), "请选择项目、数据和网页目录之外的备份位置。");
  return parent;
}

async function main([action, dir, target, ...extra]) {
  if (action === "plan" && !dir) {
    const rows = inventory(source).filter(row => row.copy);
    console.log(`可复制 ${rows.length} 个业务文件，共 ${rows.reduce((n,r) => n + r.size, 0)} 字节。另生成关闭访问的团队设置。不含原生 CLI 库和登录凭据。`);
    return;
  }
  if (action === "create" && dir && !target) {
    const parent = destinationParent(dir);
    const before = inventory(source);
    requireSafe(before.length, "未发现 EasyTell UI 数据，请核对 EASYTELL_DATA_DIR。");
    const settings = closedTeamSettings();
    let commit = null;
    try { commit = execFileSync("git", ["rev-parse", "HEAD"], {cwd:project, encoding:"utf8", stdio:["ignore","pipe","ignore"]}).trim(); } catch {}
    const created = new Date().toISOString();
    const folder = mkdtempSync(join(parent, "easytell-ui-" + created.replaceAll(":", "-") + "-"));
    const data = join(folder, "data");
    mkdirSync(data);
    const files = await collect(source, before, data);
    writeFileSync(join(data, "team-access.json"), settings, {flag:"wx"});
    files.push({name:"team-access.json", size:Buffer.byteLength(settings), sha256:createHash("sha256").update(settings).digest("hex")});
    files.sort(byName);
    await verify(data, files);
    requireSafe(JSON.stringify(before) === JSON.stringify(inventory(source)), "备份期间数据发生变化，请在空闲时重新备份。");
    // 清单最后写入。没有完整清单的目录一律不能恢复。
    writeFileSync(join(folder, "manifest.json"), JSON.stringify({format, created, commit, files}) + "\n", {flag:"wx"});
    console.log(`已校验 ${files.length} 个文件。网页数据备份位于 ${folder}，不含原生 CLI 库和登录凭据。`);
    return;
  }
  if (dir && !extra.length && ((action === "verify" && !target) || (action === "restore" && target))) {
    const folder = realpathSync(dir), data = join(folder, "data");
    requireSafe(lstatSync(data).isDirectory() && lstatSync(join(folder, "manifest.json")).isFile(), "备份目录无效。");
    const meta = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
    requireSafe(meta.format === format && Array.isArray(meta.files), "备份格式不匹配。");
    await verify(data, meta.files);
    if (action === "restore") {
      const dest = join(realpathSync(dirname(resolve(target))), basename(resolve(target)));
      const live = lstatSync(source, {throwIfNoEntry:false}) && realpathSync(source);
      requireSafe(!inside(dest, folder) && !dest.split(sep).includes("public") &&
        (!live || !inside(dest, live)), "恢复位置不可用。");
      mkdirSync(dest); // 只接受全新的目录，不覆盖已有目录，哪怕为空。
      await collect(data, inventory(data, true), dest);
      await verify(dest, meta.files);
      console.log("已恢复到新目录。团队访问已关闭，请先核对会话库和工作区，再设置密码。");
    }
    console.log(`校验通过，共 ${meta.files.length} 个文件。原代码提交 ${meta.commit || "未记录"}。`);
    return;
  }
  throw new Error("用法 npm run backup -- plan | create <已有父目录> | verify <备份> | restore <备份> <新数据目录>");
}

main(process.argv.slice(2)).catch(error => {
  const message = error.code === "EEXIST" ? "目标已存在，未覆盖。" :
    error.code ? "文件操作失败 " + error.code : error instanceof SyntaxError ? "数据格式无效。" : error.message;
  console.error("备份操作停止。", message);
  process.exitCode = 1;
});
