import { createRequire } from "node:module";
import path from "node:path";

const loaded = new Map<string, typeof import("typescript")>();

/**
 * The typescript that `fromDir` resolves (the project's own), else the copy dowel was installed with.
 * Loaded on first use, so commands that never parse code do not pay for importing it.
 */
export function requireTypeScript(fromDir: string = process.cwd()): typeof import("typescript") {
  const resolved = resolveTypeScript(path.join(path.resolve(fromDir), "noop.js")) ?? resolveTypeScript(import.meta.url);
  if (!resolved) throw new Error(`typescript is not installed in ${fromDir} or alongside dowel`);
  let ts = loaded.get(resolved);
  if (!ts) {
    ts = createRequire(import.meta.url)(resolved) as typeof import("typescript");
    loaded.set(resolved, ts);
  }
  return ts;
}

function resolveTypeScript(from: string): string | null {
  try {
    return createRequire(from).resolve("typescript");
  } catch {
    return null;
  }
}
