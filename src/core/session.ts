import fs from "node:fs";
import path from "node:path";
import { isFile, safeFileStem, sha256, writeFileAtomic } from "./files.js";
import { FULL_SHA, resolveHeadSha } from "./git.js";

/** `<home>/sessions/<safe id>.json`, written once at a session's first hook event. */
export interface SessionBaseline {
  v: 1;
  sessionId: string;
  startedAt: string;
  /** HEAD at the session's first hook event; null outside git or on an unborn HEAD. */
  baseSha: string | null;
  /**
   * Repo-relative posix path -> sha256 of what it enforces: every file under `.context/checks/`,
   * `.context/config.yaml`, `.codex/hooks.json`, and only the `hooks` key of `.claude/settings.json`.
   */
  guarded: Record<string, string>;
}

export interface GuardDrift {
  path: string;
  change: "modified" | "removed";
}

const CHECKS_DIR = ".context/checks";
const CLAUDE_SETTINGS = ".claude/settings.json";
const GUARDED_FILES = [".context/config.yaml", CLAUDE_SETTINGS, ".codex/hooks.json"];
const UNPARSEABLE = Symbol("unparseable");
const SLEEPER = new Int32Array(new SharedArrayBuffer(4));

/**
 * The session's baseline, created by its first caller and returned unchanged to every later or concurrent one.
 * A file that is corrupt or from another schema is replaced.
 */
export function ensureSessionBaseline(repoRoot: string, home: string, sessionId: string): SessionBaseline {
  const file = baselinePath(home, sessionId);
  const existing = readBaseline(file, sessionId);
  if (existing) return existing;

  const baseline: SessionBaseline = {
    v: 1,
    sessionId,
    startedAt: new Date().toISOString(),
    baseSha: resolveHeadSha(repoRoot),
    guarded: snapshotGuarded(repoRoot),
  };
  const data = JSON.stringify(baseline, null, 2) + "\n";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let fd: number;
  try {
    fd = fs.openSync(file, "wx");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    waitWhileEmpty(file);
    const first = readBaseline(file, sessionId);
    if (first) return first;
    writeFileAtomic(file, data);
    return readBaseline(file, sessionId) ?? baseline;
  }
  try {
    fs.writeFileSync(fd, data, "utf8");
  } finally {
    fs.closeSync(fd);
  }
  return baseline;
}

/** Guarded paths that were removed or changed since the baseline. Paths added since are stricter, so not drift. */
export function guardDrift(repoRoot: string, baseline: SessionBaseline): GuardDrift[] {
  const drift: GuardDrift[] = [];
  for (const rel of Object.keys(baseline.guarded).sort()) {
    const now = guardHash(repoRoot, rel);
    if (now === null) drift.push({ path: rel, change: "removed" });
    else if (now !== baseline.guarded[rel]) drift.push({ path: rel, change: "modified" });
  }
  return drift;
}

/** A name that stays inside `sessions/`. */
function baselinePath(home: string, sessionId: string): string {
  return path.join(home, "sessions", `${safeFileStem(sessionId)}.json`);
}

function readBaseline(file: string, sessionId: string): SessionBaseline | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return isBaseline(parsed, sessionId) ? parsed : null;
  } catch {
    return null;
  }
}

function isBaseline(value: unknown, sessionId: string): value is SessionBaseline {
  const b = value as Partial<SessionBaseline> | null;
  return (
    typeof b === "object" &&
    b !== null &&
    b.v === 1 &&
    b.sessionId === sessionId &&
    typeof b.startedAt === "string" &&
    (b.baseSha === null || (typeof b.baseSha === "string" && FULL_SHA.test(b.baseSha))) &&
    typeof b.guarded === "object" &&
    b.guarded !== null &&
    !Array.isArray(b.guarded) &&
    Object.values(b.guarded).every((hash) => typeof hash === "string")
  );
}

/** A racing first caller creates the file empty and fills it a moment later; give it up to 200 ms. */
function waitWhileEmpty(file: string): void {
  for (let i = 0; i < 40; i++) {
    try {
      if (fs.statSync(file).size > 0) return;
    } catch {
      return;
    }
    Atomics.wait(SLEEPER, 0, 0, 5);
  }
}

function snapshotGuarded(repoRoot: string): Record<string, string> {
  const guarded: Record<string, string> = {};
  for (const rel of [...listChecks(repoRoot), ...GUARDED_FILES].sort()) {
    const hash = guardHash(repoRoot, rel);
    if (typeof hash === "string") guarded[rel] = hash;
  }
  return guarded;
}

function listChecks(repoRoot: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(path.join(repoRoot, CHECKS_DIR), { recursive: true, withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .map((e) => path.join(e.parentPath, e.name))
    .filter(isFile)
    .map((full) => path.relative(repoRoot, full).split(path.sep).join("/"));
}

/** Null when `rel` is gone or, for `.claude/settings.json`, has no `hooks` key. */
function guardHash(repoRoot: string, rel: string): string | null | typeof UNPARSEABLE {
  let raw: Buffer;
  try {
    raw = fs.readFileSync(path.join(repoRoot, rel));
  } catch {
    return null;
  }
  if (rel !== CLAUDE_SETTINGS) return sha256(raw);
  let settings: unknown;
  try {
    settings = JSON.parse(raw.toString("utf8"));
  } catch {
    return UNPARSEABLE;
  }
  const hooks = (settings as { hooks?: unknown } | null)?.hooks;
  return hooks === undefined ? null : sha256(canonicalJson(hooks));
}

/** JSON with object keys sorted at every depth, so formatting and key order never read as a change. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
