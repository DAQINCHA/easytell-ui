import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isStoredPassword, storedPasswordSessionSecret } from "./server-security.js";

// Keep only one source of administrator authority. Reuse the existing
// primary credential in place and never accept a second password as an alias.
export function createAdminLogin(root, enabled) {
  const shared = join(root, "login.json");
  const existing = enabled.map(engine => join(root, engine.id, "login.json")).find(file => existsSync(file));
  const prefix = "BATON_" + enabled[0].id.toUpperCase() + "_";
  const configured = Boolean(process.env.BATON_PASSWORD || process.env.BATON_ACCESS_TOKEN);
  const environmentPassword = process.env.BATON_PASSWORD || (!configured && process.env[prefix + "PASSWORD"]) || null;
  const accessToken = process.env.BATON_ACCESS_TOKEN || (!configured && process.env[prefix + "ACCESS_TOKEN"]) || null;
  const managedPasswordPath = existsSync(shared) ? shared : existing || shared;
  const managedPassword = environmentPassword || accessToken ? null : loadStoredPassword(managedPasswordPath);
  const teamChecks = new Set();
  return {
    environmentPassword, accessToken, managedPasswordPath, managedPassword, teamChecks,
    secret:environmentPassword || accessToken || storedPasswordSessionSecret(managedPassword),
  };
}

export function loadStoredPassword(path) {
  let raw;
  try { raw = readFileSync(path, "utf8"); }
  catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const credential = JSON.parse(raw);
  if (!isStoredPassword(credential)) throw new Error(`Invalid Easy Baton password store: ${path}`);
  return credential;
}

export function saveStoredPassword(path, credential) {
  if (!isStoredPassword(credential)) throw new Error("Invalid stored password credential");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(credential, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
  chmodSync(path, 0o600);
}
