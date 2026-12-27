import { readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import { privateAgentDirectory } from "../config/agent-compatibility.js";

export const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

// 系统虚拟文件、原生库和旧版网页目录可能保留凭据。
const systemPath = path => inside(path, "/proc") || inside(path, "/sys") || inside(path, "/run/credentials");
const privateName = part => privateAgentDirectory(part) ||
  /^(?:\.env(?:\..*)?|\.ssh|\.gnupg|\.aws|\.git|\.git-credentials|\.netrc|\.npmrc|\.pypirc|secrets?|data|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx|crt))$/i.test(part);

export function privatePath(path) {
  return systemPath(path) || path.split(sep).some(privateName);
}

// 仅用于已核准目录中 readdir 返回的直接子项。父目录各段已检查过，仍检查完整的系统路径。
export function visibleChild(directory, {name}) {
  if (name === "." || name === ".." || name.includes(sep) || privateName(name)) return null;
  const path = resolve(directory, name);
  return systemPath(path) ? null : path;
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
    const child = visibleChild(path, entry);
    if (!child) continue;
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

export function isDirectory(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}
