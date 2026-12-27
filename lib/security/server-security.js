import { lstatSync, realpathSync, statSync } from "node:fs";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { resolve, sep } from "node:path";
import { BlockList, isIPv4 } from "node:net";
import { legacyRetryField } from "../agents/registry.js";

// Each address gets its own listener and source range. No wildcard binding
// when the host also has a VPN, container or other network interface.
export function networkListeners(value, host) {
  if (value == null) return [{ address: host }];
  const local = new BlockList();
  local.addAddress("127.0.0.1");
  const endpoints = [{ address: "127.0.0.1", sources: local }];
  for (const entry of value.split(",")) {
    const [address, bits, ...extra] = entry.trim().split("/");
    if (!isIPv4(address) || address === "0.0.0.0" || address.startsWith("127.") ||
        !/^([1-9]|[12]\d|3[0-2])$/.test(bits) || extra.length ||
        endpoints.some(endpoint => endpoint.address === address)) {
      throw new Error("EASYTELL_LISTEN requires distinct IPv4 addresses with prefix lengths");
    }
    const sources = new BlockList();
    sources.addSubnet(address, Number(bits));
    endpoints.push({ address, sources });
  }
  return endpoints;
}

// Only these operations are exposed to the browser. Native CLI methods are
// never made callable merely by registering an adapter.
const browserMethods = {
  "model/list":null, "thread/list":null, "thread/read":null, "thread/resume":null,
  "thread/turns/list":null, "thread/name/set":null, "thread/start":null,
  "host/thread/live":null, "host/thread/seen":null, "host/library":null, "turn/start":null, "turn/interrupt":null,
  "permissionProfile/list":"permissions",
  "account/logout":"account", "account/rateLimits/read":"account",
  "host/modelQuota":"modelQuota",
  "thread/archive":"archive", "thread/unarchive":"archive", "thread/delete":"deleteThread",
  "host/thread/fork":"fork", "host/thread/regenerateTitle":"regenerateTitle",
  "host/thread/tree":"nativeTree", "host/thread/navigate":"nativeTree",
  "host/queue":"queue", "host/skills":"skills", "thread/compact/start":"compact", "turn/steer":"steer",
};

const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

function safeEqual(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

const PASSWORD_SESSION_COOKIE = "easy_baton_session";
// Cookies on the same host are shared by all ports.
const TEAM_SESSION_COOKIE = "easy_baton_team";
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STORED_PASSWORD_VERSION = 1;

function sessionSignature(payload, password) {
  return createHmac("sha256", password).update(payload).digest("base64url");
}

export function parseCookieHeader(header) {
  const values = {};
  for (const part of String(header || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (!name) continue;
    try { values[name] = decodeURIComponent(part.slice(separator + 1).trim()); }
    catch { values[name] = part.slice(separator + 1).trim(); }
  }
  return values;
}

export function createPasswordSession(password, { now = Date.now(), ttlMs = DEFAULT_SESSION_TTL_MS } = {}) {
  const expiresAt = now + ttlMs;
  const payload = `${expiresAt}.${randomBytes(24).toString("base64url")}`;
  return { token: `${payload}.${sessionSignature(payload, password)}`, expiresAt };
}

export function verifyPasswordSession(token, password, { now = Date.now() } = {}) {
  if (!token || !password) return false;
  const pieces = String(token).split(".");
  if (pieces.length !== 3) return false;
  const [expiresText, nonce, signature] = pieces;
  const expiresAt = Number(expiresText);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || !nonce || !signature) return false;
  return safeEqual(signature, sessionSignature(`${expiresText}.${nonce}`, password));
}

export function passwordSessionCookie(token, { secure = false, team = false, agent, maxAgeSeconds = Math.floor(DEFAULT_SESSION_TTL_MS / 1000) } = {}) {
  return `${team ? TEAM_SESSION_COOKIE : PASSWORD_SESSION_COOKIE}_${agent}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function createStoredPassword(password, { salt = randomBytes(16).toString("base64url") } = {}) {
  if (typeof password !== "string" || !password || typeof salt !== "string" || !salt) throw new Error("Password and salt are required");
  const hash = scryptSync(password, salt, 32).toString("base64url");
  return { version: STORED_PASSWORD_VERSION, algorithm: "scrypt", salt, hash };
}

export function isStoredPassword(value) {
  return value?.version === STORED_PASSWORD_VERSION
    && value?.algorithm === "scrypt"
    && typeof value?.salt === "string"
    && value.salt.length >= 16
    && typeof value?.hash === "string"
    && value.hash.length >= 32;
}

export function verifyStoredPassword(password, credential) {
  if (typeof password !== "string" || !isStoredPassword(credential)) return false;
  try { return safeEqual(scryptSync(password, credential.salt, 32).toString("base64url"), credential.hash); }
  catch { return false; }
}

export function storedPasswordSessionSecret(credential) {
  if (!isStoredPassword(credential)) return null;
  return createHash("sha256").update(`easy-baton-session:${credential.salt}:${credential.hash}`).digest("base64url");
}

function hostnameOf(hostHeader) {
  if (!hostHeader) return null;
  try { return new URL(`http://${hostHeader}`).hostname.replace(/^\[|\]$/g, "").toLowerCase(); }
  catch { return null; }
}

function isLoopbackAddress(address) {
  const value = (address || "").replace(/^::ffff:/, "").toLowerCase();
  return value === "127.0.0.1" || value === "::1";
}

function isLoopbackHost(hostHeader) {
  const host = hostnameOf(hostHeader);
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

export function isLocalAccountRequest(remoteAddress, hostHeader, fetchSite) {
  return isLoopbackAddress(remoteAddress) && isLoopbackHost(hostHeader) &&
    (!fetchSite || fetchSite === "same-origin" || fetchSite === "none");
}

function isSameOrigin(origin, hostHeader) {
  if (!origin) return true;
  try { return new URL(origin).host.toLowerCase() === String(hostHeader || "").toLowerCase(); }
  catch { return false; }
}

function suppliedToken(authorization) {
  if (!authorization) return null;
  if (authorization.startsWith("Bearer ")) return authorization.slice(7);
  if (!authorization.startsWith("Basic ")) return null;
  try {
    const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0 || decoded.slice(0, separator) !== "baton") return null;
    return decoded.slice(separator + 1);
  } catch { return null; }
}

export function checkBrowserRpc(method, input, capabilities) {
  if (typeof method !== "string" || !Object.hasOwn(browserMethods, method)) {
    throw Object.assign(new Error("网页不支持此操作"), {code:"unknown_method"});
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("请求参数无效");
  function requireFeature(key) {
    if (key && !capabilities[key]) {
      throw Object.assign(new Error("当前 Agent 不支持这项操作"), {code:"unsupported_capability"});
    }
  }
  requireFeature(browserMethods[method]);
  if (method === "thread/delete" && capabilities.confirmNativeDelete &&
      (!input.threadId || input.confirmDelete !== input.threadId)) {
    throw new Error("请在会话菜单中再次确认永久删除");
  }
  if (method === "thread/list" && input.archived) requireFeature("archive");
  if (method === "host/queue" && input.action === "insert") requireFeature("steer");
  // Validate a queued turn before adding it, not when a previous turn ends.
  const turn = method === "host/queue" ? input.turn : input;
  // 旧网页的重试字段也必须经过同一权限和队列检查。
  if (turn?.branchRetry || turn?.[legacyRetryField]) {
    requireFeature("nativeTree");
    if (method !== "turn/start") throw new Error("切换版本只能直接发送，不能排队或插入");
  }
  if (turn?.collaborationMode?.mode === "plan") {
    requireFeature("plan");
    if (method === "turn/steer") throw new Error("计划消息必须单独执行");
  }
  if (Array.isArray(turn?.input) && turn.input.some(item => item?.type === "skill")) requireFeature("skills");
  if (turn?.permissions || turn?.sandbox || turn?.sandboxPolicy || turn?.approvalPolicy || turn?.approvalsReviewer) {
    requireFeature("permissions");
  }
  // Already-open pages from before the protocol rename can finish a retry.
  if (input[legacyRetryField]) {
    const {[legacyRetryField]:branchRetry, ...params} = input;
    return {...params, branchRetry};
  }
  return input;
}

export function isRequestAuthorized({ remoteAddress, hostHeader, authorization, accessToken, cookie = null, origin = null, fetchSite = null, forwardedFor = null, forwarded = null, realIp = null, allowLoopback = true, team = false, agent, now = Date.now() }) {
  if (fetchSite === "cross-site" || !isSameOrigin(origin, hostHeader)) return false;
  const proxied = Boolean(forwardedFor || forwarded || realIp);
  if (!team && allowLoopback && !proxied && isLoopbackAddress(remoteAddress) && isLoopbackHost(hostHeader)) return true;
  if (accessToken) {
    const candidate = team ? null : suppliedToken(authorization);
    if (candidate != null && safeEqual(candidate, accessToken)) return true;
    const session = parseCookieHeader(cookie)[(team ? TEAM_SESSION_COOKIE : PASSWORD_SESSION_COOKIE) + "_" + agent];
    return verifyPasswordSession(session, accessToken, { now });
  }
  return false;
}

export function resolveSafeRegularFile(root, relativePath) {
  try {
    const canonicalRoot = realpathSync(root);
    const candidate = resolve(root, relativePath);
    if (!inside(candidate, resolve(root))) return null;
    const metadata = lstatSync(candidate);
    if (metadata.isSymbolicLink() || !metadata.isFile()) return null;
    const canonicalFile = realpathSync(candidate);
    if (!inside(canonicalFile, canonicalRoot) || !statSync(canonicalFile).isFile()) return null;
    return canonicalFile;
  } catch { return null; }
}

export function resolvePublicAsset(pathname, publicDir) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch { return null; }
  if (decoded === "/") decoded = "/index.html";
  if (!decoded.startsWith("/") || decoded.includes("\\") || decoded.split("/").some(part => part.startsWith("."))) return null;
  // Only regular files at their exact path, with no symlink in any public/ component.
  try {
    const root = realpathSync.native(publicDir);
    const file = resolve(root, "." + decoded);
    if (!inside(file, root) || realpathSync.native(file) !== file) return null;
    const metadata = lstatSync(file);
    if (metadata.isFile()) return {file, metadata};
  } catch {}
  return null;
}

export function unauthorizedResponse(res) {
  res.writeHead(401, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "www-authenticate": 'Basic realm="EasyTell UI", charset="UTF-8"',
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify({ error: "Authentication required" }));
}

export function isAuthorizedHttpRequest(req, accessToken, allowLoopback = true, team = false) {
  return isRequestAuthorized({
    remoteAddress: req.socket.remoteAddress,
    hostHeader: req.headers.host,
    authorization: req.headers.authorization,
    cookie: req.headers.cookie,
    accessToken,
    origin: req.headers.origin,
    fetchSite: req.headers["sec-fetch-site"],
    forwardedFor: req.headers["x-forwarded-for"],
    forwarded: req.headers.forwarded,
    realIp: req.headers["x-real-ip"],
    allowLoopback,
    agent:req.agent,
    team,
  });
}
