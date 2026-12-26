import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isStoredPassword, storedPasswordSessionSecret } from "./server-security.js";
import { setting } from "../config/environment.js";
import { legacyAgentIds } from "../config/agent-compatibility.js";

function preset(prefix = "") {
  const environmentPassword = setting(prefix + "PASSWORD") || null;
  const accessToken = environmentPassword ? null : setting(prefix + "ACCESS_TOKEN") || null;
  return {environmentPassword, accessToken, secret:environmentPassword || accessToken};
}

// 登录属于网页实例。旧安装仅在来源唯一时沿用原配置，不根据启用顺序选密码。
export function createAdminLogin(root) {
  const shared = join(root, "login.json");
  const configured = preset();
  const fromEnv = ({environmentPassword, accessToken, secret}) =>
    ({environmentPassword, accessToken, secret, managedPasswordPath:shared, managedPassword:null});
  if (configured.secret) return fromEnv(configured);
  const exists = path => lstatSync(path, {throwIfNoEntry:false}) !== undefined;
  const legacy = legacyAgentIds.map(id => ({...preset(id.toUpperCase() + "_"), path:join(root, id, "login.json")}));
  const sources = exists(shared) ? legacy.filter(row => row.secret) : legacy.filter(row => row.secret || exists(row.path));
  if (sources.length > 1) {
    throw new Error("存在多套旧管理员登录设置，已停止启动。请明确设置共用的 EASYTELL_PASSWORD");
  }
  const [source] = sources;
  if (source?.secret) return fromEnv(source);
  const managedPasswordPath = source?.path || shared;
  const managedPassword = loadStoredPassword(managedPasswordPath);
  return {
    environmentPassword:null, accessToken:null, managedPasswordPath, managedPassword,
    secret:storedPasswordSessionSecret(managedPassword),
  };
}

export function loadStoredPassword(path) {
  const stat = lstatSync(path, {throwIfNoEntry:false});
  if (!stat) return null;
  if (!stat.isFile()) throw new Error("管理员登录文件无效，已停止启动");
  let credential;
  try { credential = JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new Error("管理员登录文件读取失败，已停止启动"); }
  if (!isStoredPassword(credential)) throw new Error(`Invalid EasyTell UI password store: ${path}`);
  return credential;
}

export function saveStoredPassword(path, credential) {
  if (!isStoredPassword(credential)) throw new Error("Invalid stored password credential");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(credential, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
  chmodSync(path, 0o600);
}
