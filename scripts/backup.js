// 手动备份 EasyTell UI 的网页数据。原生 CLI 会话库和凭据不在复制范围内。
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  createReadStream, createWriteStream, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, realpathSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import { inside, privatePath } from "../lib/workspace/folder-service.js";
import { backupTeamSettings } from "../lib/team/access.js";
import { copyTypes, webData, nativeSessionRoots } from "../lib/config/web-data.js";
import { setting } from "../lib/config/environment.js";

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
  const base = realpathSync(root);
  const excluded = snapshot ? [] : nativeSessionRoots();
  function visit(dir, rules) {
    requireSafe(!excluded.some(path => inside(join(base, dir), path)), "网页数据与原生会话库重叠，请分开存放。");
    for (const entry of readdirSync(join(root, dir), {withFileTypes:true})) {
      const name = dir ? dir + "/" + entry.name : entry.name;
      requireSafe(!entry.isSymbolicLink(), "数据目录中有符号链接，已停止。");
      const rule = typeof rules === "function" ? rules(entry.name) :
        Object.hasOwn(rules, entry.name) && rules[entry.name];
      requireSafe(rule, `发现未声明的网页数据，请检查 ${dir || "数据根目录"} 下的收录范围。`);
      if (entry.isDirectory()) {
        requireSafe(typeof rule !== "string", "网页数据文件被替换为目录，已停止。");
        visit(name, rule);
        continue;
      }
      requireSafe(entry.isFile() && typeof rule === "string", "发现无效的数据文件。");
      if (rule === "credential") {
        requireSafe(!snapshot, "备份中不应包含登录凭据。");
        continue;
      }
      // 原始团队设置仅参与变更检测，绝不直接复制。
      const business = Object.hasOwn(copyTypes, rule);
      requireSafe(business || rule === "team" || (!snapshot && rule === "legacyTeam"), "备份中有不允许收录的数据。");
      if (business) requireSafe(!privatePath(entry.name) && !/^(auth\.json|login\.json|team-access\.json|.*\.(cer|der))$/i.test(entry.name),
        "备份范围内出现受保护的文件名，已停止。");
      const stat = lstatSync(join(root, name));
      requireSafe(stat.isFile() && stat.nlink === 1, "不支持链接到其他位置的数据文件。");
      rows.push({name, type:rule, size:stat.size, stamp:[stat.ino, stat.ctimeMs, stat.mtimeMs], copy:business || snapshot});
    }
  }
  visit("", webData);
  return rows.sort(byName);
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
  // 早期备份在没有默认工作区时可能未写入 defaultId。其余字段必须严格符合关闭后的结构。
  requireSafe(team?.enabled === false && isDeepStrictEqual({defaultId:"", ...team}, backupTeamSettings(root)),
    "备份中的团队设置无效。");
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
    backupTeamSettings(source);
    console.log(`可复制 ${rows.length} 个业务文件，共 ${rows.reduce((n,r) => n + r.size, 0)} 字节。另生成关闭访问的团队设置。不含原生 CLI 库和登录凭据。`);
    for (const [type, label] of Object.entries(copyTypes)) {
      const count = rows.filter(row => row.type === type).length;
      if (count) console.log(`${label} ${count} 个文件`);
    }
    return;
  }
  if (action === "create" && dir && !target) {
    const parent = destinationParent(dir);
    const before = inventory(source);
    requireSafe(before.length, "未发现 EasyTell UI 数据，请核对 EASYTELL_DATA_DIR。");
    const settings = JSON.stringify(backupTeamSettings(source)) + "\n";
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
