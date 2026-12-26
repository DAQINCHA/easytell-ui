// Keep existing installations working. A new setting takes precedence even when empty.
export function setting(name) {
  return process.env["EASYTELL_" + name] ?? process.env["BATON_" + name];
}
