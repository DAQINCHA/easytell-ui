import { readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import { privateAgentDirectory } from "../config/agent-compatibility.js";

export const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

export function privatePath(path) {
  // 系统虚拟文件可能暴露进程环境或内核信息，不能按普通项目文件提供。
  if (inside(path, "/proc") || inside(path, "/sys") || inside(path, "/run/credentials")) return true;
  // 原生库和旧版网页目录可能保留凭据，即使对应模块停用也必须拦截。
  return path.split(sep).some(part => privateAgentDirectory(part) ||
    /^(?:\.env(?:\..*)?|\.ssh|\.gnupg|\.aws|\.git|\.git-credentials|\.netrc|\.npmrc|\.pypirc|secrets?|data|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx|crt))$/i.test(part));
}

export function resolveBrowsePath(input = "~", allowedRoots = [homedir()], home = homedir()) {
  const expanded = input === "~" ? home : input.startsWith("~/") ? resolve(home, input.slice(2)) : resolve(input);
  const roots = allowedRoots.map((root) => resolve(root));
  if (privatePath(expanded) || !roots.some((root) => inside(expanded, root))) throw new Error("outside allowed roots");
  try {
    const canonical = realpathSync(expanded);
    const canonicalRoots = roots.filter(isDirectory).map((root) => realpathSync(root));
    if (privatePath(canonical) || !canonicalRoots.some((root) => inside(canonical, root))) throw new Error("outside allowed roots");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    // Non-existent paths are handled by the caller's directory check.
  }
  return expanded;
}

const compare = new Intl.Collator(undefined, {sensitivity:"base"}).compare;
const byName = (a, b) => compare(a.name, b.name);

export function listFolders(input, allowedRoots = [resolve(input)], { includeFiles = false, includeHidden = false, home } = {}) {
  const path = resolveBrowsePath(input, allowedRoots, home);
  if (!isDirectory(path)) throw new Error("Directory not found");
  const folders = [], files = [];
  let hiddenCount = 0;
  for (const entry of readdirSync(path, {withFileTypes:true})) {
    const {name} = entry, directory = entry.isDirectory();
    if (!directory && (!includeFiles || !entry.isFile() || name.startsWith("."))) continue;
    const child = resolve(path, name);
    if (privatePath(child)) continue;
    if (name.startsWith(".")) {
      hiddenCount++;
      if (!includeHidden) continue;
    }
    (directory ? folders : files).push({name, path:child});
  }
  const candidate = resolve(path, "..");
  const parent = candidate !== path && allowedRoots.some(root => inside(candidate, resolve(root))) ? candidate : null;
  return {path, parent, folders:folders.sort(byName), hiddenCount, ...(includeFiles && {files:files.sort(byName)})};
}

export function defaultBrowseRoots(home = homedir()) {
  return [resolve(home)];
}

export function isDirectory(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}
