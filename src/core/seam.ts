import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { isFile, safeFileStem, writeFileAtomic } from "./files.js";
import { changedFiles, committableEnvFiles, resolveHeadSha } from "./git.js";
import { ownerOf, ownsPath, readJson, readRoster, type SwarmRoster } from "./roster.js";
import { parseTypecheckErrors, type SeamError } from "./seam-errors.js";
import { requireTypeScript } from "./typescript.js";

export { joinRoster, ownerOf, readRoster, type SwarmRoster } from "./roster.js";
export { parseSeamErrors, parseTypecheckErrors, type SeamError } from "./seam-errors.js";

/**
 * Seam check for swarm runs. Agents work in separate checkouts, so a signature one agent changed
 * and another relies on is only seen to disagree after the merge. When an agent finishes, it waits
 * for the others' first pass, typechecks a shadow merge of everyone's work, and gets back only the
 * compiler errors in its own files, each with the lines of the other agent's file the error points at.
 */

const CLASH_CODES = new Set(["CTX_SEAM_COLLISION", "CTX_SEAM_OWNERSHIP", "CTX_SEAM_MIGRATION_DUP"]);
/** A check on the merge that failed with nothing the parser could place on a file: a missing binary, a crash, a timeout. */
const CHECK_FAIL = "CTX_SEAM_CHECK_FAIL";
const MIGRATION_DIR = /^migrations?$/i;
const MIGRATION_NUMBER = /^(\d+)[_-]/;
const LINKED_DEPS = new Set(["node_modules", ".venv", "venv"]);
const SKIP_CACHE = new Set(["__pycache__", ".pytest_cache", ".mypy_cache"]);
const ENV_FILE = /^\.env(?:$|\.)/;
const ENV_TEMPLATE = /\.(?:example|sample|template)$/;
const SEAM_HEADERS = {
  clash:
    "[dowel] Before anything was typechecked, the files each agent changed were compared, and yours clash " +
    "with other agents' work. Resolve each clash below in your own work before you finish.\n\n",
  clashAfterCompile:
    "[dowel] The merged work was typechecked, and the file clashes below are still unresolved. " +
    "Resolve each clash below in your own work before you finish.\n\n",
  unplaced:
    "[dowel] A check on the merged work of all agents failed without naming a file, so the merge is not proven " +
    "to work. Read its output below. If the check could not run (a missing tool, a crash, a timeout), fix that if " +
    "you can, and otherwise say in your reply that the merged work was not checked. If it ran and failed, fix the " +
    "cause in your own files. This is your one repair round.\n\n",
  compile:
    "[dowel] The work of all agents was merged and typechecked, and it does not compile in your files. " +
    "Fix only the errors below, in your own files, so they match what the other agents actually wrote " +
    "(shown under each error). Change nothing else. This is your one repair round.\n\n",
} as const;

const SOURCE_REF = /([\w@./-]+\.[cm]?[jt]sx?)[(:](\d+)[,:]\d+/g; // a JS/TS file position inside a follow-up line
const PY_SOURCE_REF = /([\w./-]+\.py)[(:](\d+)/g; // a Python file position inside a follow-up line
const MODULE_REF = /['"](\.{1,2}\/[^'"]+)['"]/g; // a relative JS/TS import the message names
const PY_MODULE_REF = /(?:from|module(?: named)?)\s+['"]([a-zA-Z_][\w.]*)['"]/g; // e.g. from 'warrantgen.infer'
const TYPE_REF = /(?:does not exist (?:on|in) type|required in type) '([A-Za-z_$][\w$]*)'/g; // the named type a property error is about
const NAMED_IMPORT = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"]+)['"]/g;
const MAX_DECLARATION_LINES = 12;


export interface SeamSnippet {
  file: string;
  owner: string | null;
  lines: Array<{ n: number; text: string }>;
}

export interface RoutedSeamError extends SeamError {
  snippets: SeamSnippet[];
}


/** The relative module that `source` imports `name` from, read off its named imports. */
function importSourceOf(source: string, name: string): string | null {
  for (const m of source.matchAll(NAMED_IMPORT)) {
    const names = m[1].split(",").map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]);
    if (names.includes(name)) return m[2];
  }
  return null;
}

/**
 * The 1-based lines of `name`'s declaration, from its first line to its closing brace. A long
 * declaration is cut to its first line plus the members that mention `hint` (the property the error names).
 */
function declarationLines(lines: string[], name: string, hint?: string): number[] {
  const decl = new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?(?:interface|type|class|enum)\\s+${name.replace(/\$/g, "\\$")}\\b`);
  const start = lines.findIndex((l) => decl.test(l));
  if (start < 0) return [];
  let depth = 0;
  let opened = false;
  let end = start;
  for (let i = start; i < lines.length && i < start + 200; i++) {
    for (const ch of lines[i]) {
      if (ch === "{") {
        depth++;
        opened = true;
      } else if (ch === "}") depth--;
    }
    end = i;
    if (opened ? depth <= 0 : /;\s*$/.test(lines[i])) break;
  }
  const all = Array.from({ length: end - start + 1 }, (_, k) => start + 1 + k);
  if (all.length <= MAX_DECLARATION_LINES) return all;
  const related = hint ? all.slice(1).filter((n) => lines[n - 1].toLowerCase().includes(hint.toLowerCase())) : [];
  return related.length > 0 ? [all[0], ...related].slice(0, MAX_DECLARATION_LINES) : all.slice(0, MAX_DECLARATION_LINES);
}

/** Up to two places in another agent's files that an error points at, showing peer signatures/exports. */
function peerSnippets(error: SeamError, roster: SwarmRoster, agent: string, readFile: (file: string) => string | null): SeamSnippet[] {
  const text = [error.message, ...error.detail].join("\n");
  const found = new Map<string, SeamSnippet>();
  const add = (file: string, pick: (lines: string[]) => number[]): void => {
    const owner = ownerOf(roster, file);
    const source = owner === agent ? null : readFile(file);
    if (source === null || found.size >= 2) return;
    const lines = source.split("\n");
    const picked = pick(lines).filter((n) => n >= 1 && n <= lines.length);
    if (picked.length > 0) found.set(`${file}:${picked[0]}`, { file, owner, lines: picked.map((n) => ({ n, text: lines[n - 1] })) });
  };

  for (const m of text.matchAll(SOURCE_REF)) {
    const at = Number(m[2]);
    add(m[1].replace(/^\.\//, ""), () => [at - 2, at - 1, at, at + 1, at + 2]);
  }
  for (const m of text.matchAll(PY_SOURCE_REF)) {
    const at = Number(m[2]);
    add(m[1].replace(/^\.\//, ""), () => [at - 2, at - 1, at, at + 1, at + 2]);
  }
  for (const m of error.message.matchAll(MODULE_REF)) {
    const base = path.posix.join(path.posix.dirname(error.file), m[1]);
    const stem = base.replace(/\.[cm]?js$/, "");
    const file = [base, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`].find((f) => readFile(f) !== null);
    // a module with a missing or renamed export: show what it does export
    if (file) add(file, (lines) => lines.flatMap((l, i) => (/^\s*export\b/.test(l) ? [i + 1] : [])).slice(0, 5));
  }
  // a property missing from (or required by) a type this file imports from a peer: show how the peer declares that type now
  const ownSource = readFile(error.file);
  if (ownSource !== null) {
    const missing = /Property '([^']+)'/.exec(error.message)?.[1];
    for (const m of error.message.matchAll(TYPE_REF)) {
      const spec = importSourceOf(ownSource, m[1]);
      if (!spec) continue;
      const base = path.posix.join(path.posix.dirname(error.file), spec);
      const stem = base.replace(/\.[cm]?js$/, "");
      const file = [base, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`].find((f) => readFile(f) !== null);
      if (file) add(file, (lines) => declarationLines(lines, m[1], missing));
    }
  }
  for (const m of text.matchAll(PY_MODULE_REF)) {
    const dotted = m[1].replace(/\./g, "/");
    const candidates = [`src/${dotted}.py`, `src/${dotted}/__init__.py`, `${dotted}.py`, `${dotted}/__init__.py`];
    const file = candidates.find((f) => readFile(f) !== null);
    if (file) {
      add(file, (lines) => {
        const pub = lines.flatMap((l, i) => (/^(?:def [a-zA-Z]|class [a-zA-Z]|__all__\s*=)/.test(l) ? [i + 1] : []));
        const picked = pub.length > 0 ? pub : lines.flatMap((l, i) => (/^(?:def |class )/.test(l) ? [i + 1] : []));
        return picked.slice(0, 8);
      });
    }
  }
  return [...found.values()];
}

/**
 * Resolves a diagnostic file path against the roster, handling monorepo sub-package `cd <pkg> && tsc`
 * output (e.g. `src/foo.ts` -> `web/src/foo.ts` or `packages/api/src/foo.ts`) when uniquely matched.
 */
function resolveRosterFile(file: string, roster: SwarmRoster, readFile: (f: string) => string | null): string {
  if (ownerOf(roster, file)) return file;
  const prefixes = new Set<string>();
  for (const { owns } of Object.values(roster.agents)) {
    for (const p of owns) {
      const parts = p.split("/").filter(Boolean);
      for (let i = 1; i < parts.length; i++) prefixes.add(parts.slice(0, i).join("/") + "/");
    }
  }
  const matches: string[] = [];
  for (const pre of prefixes) {
    const candidate = `${pre}${file}`;
    if (ownerOf(roster, candidate) && readFile(candidate) !== null) matches.push(candidate);
  }
  return matches.length === 1 ? matches[0] : file;
}

/** The errors located in `agent`'s own files. Errors in other agents' files are theirs to fix. */
export function routeSeamErrors(
  errors: SeamError[],
  roster: SwarmRoster,
  agent: string,
  readFile: (file: string) => string | null,
): RoutedSeamError[] {
  return errors
    .map((e) => {
      const resolved = resolveRosterFile(e.file, roster, readFile);
      return resolved === e.file ? e : { ...e, file: resolved };
    })
    .filter((e) => ownerOf(roster, e.file) === agent)
    .map((e) => ({ ...e, snippets: peerSnippets(e, roster, agent, readFile) }));
}

/** The one repair message an agent gets. Capped so a cascade of errors cannot flood the session. */
export function formatSeamRepair(errors: RoutedSeamError[], max = 10, opts?: { compiled?: boolean }): string {
  const blocks = errors.slice(0, max).map((e) =>
    [
      `${e.file}(${e.line}): error ${e.code}: ${e.message}`,
      ...(e.code === CHECK_FAIL ? e.detail : e.detail.slice(0, 4)),
      ...e.snippets.flatMap((s) => [
        `  ${s.file}${s.owner ? ` (owned by the ${s.owner} agent)` : ""} currently reads:`,
        ...s.lines.map((l) => `    ${l.n} | ${l.text}`),
      ]),
    ].join("\n"),
  );
  const more = errors.length > max ? `\n(${errors.length - max} more error(s) not shown.)` : "";
  const kind =
    errors.length > 0 && errors.every((e) => CLASH_CODES.has(e.code))
      ? opts?.compiled
        ? "clashAfterCompile"
        : "clash"
      : errors.length > 0 && errors.every((e) => e.code === CHECK_FAIL)
        ? "unplaced"
        : "compile";
  return SEAM_HEADERS[kind] + blocks.join("\n\n") + more + "\n";
}

const notDeps = (src: string): boolean => {
  const base = path.basename(src);
  return !LINKED_DEPS.has(base) && !SKIP_CACHE.has(base);
};

/** True for an env file under `root` that git would not commit (outside git: any but a template). Such a file never leaves `root`. */
function secretEnvTest(root: string): (src: string) => boolean {
  const committable = committableEnvFiles(root);
  return (src) => {
    const name = path.basename(src);
    if (!ENV_FILE.test(name)) return false;
    return committable ? !committable.has(path.relative(root, src).split(path.sep).join("/")) : !ENV_TEMPLATE.test(name);
  };
}

/** Copies the agent's owned paths, less its secret env files, to the shared seam directory. The rename makes it appear all at once. */
export function publishSnapshot(ws: string, seamDir: string, agent: string, owns: string[]): void {
  const done = path.join(seamDir, agent);
  if (fs.existsSync(done)) return;
  const tmp = path.join(seamDir, `.${agent}.tmp`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const secret = secretEnvTest(ws);
  for (const owned of owns) {
    const src = path.join(ws, owned);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(tmp, owned), { recursive: true, filter: (f) => notDeps(f) && !secret(f) });
  }
  fs.renameSync(tmp, done);
}

/**
 * This agent's checkout with every other agent's owned paths replaced by what they published.
 * Dependency directories (`node_modules`, `.venv`, `venv`) are linked, not copied; Python caches and secret env files are skipped.
 */
export function buildShadowTree(ws: string, seamDir: string, roster: SwarmRoster, agent: string): string {
  const shadow = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-seam-"));
  const deps: string[] = [];
  const secret = secretEnvTest(ws);
  fs.cpSync(ws, shadow, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => {
      const base = path.basename(src);
      if (SKIP_CACHE.has(base) || secret(src)) return false;
      if (LINKED_DEPS.has(base)) {
        deps.push(path.relative(ws, src));
        return false;
      }
      return true;
    },
  });
  for (const rel of deps) fs.symlinkSync(path.join(ws, rel), path.join(shadow, rel));
  for (const [peer, { owns }] of Object.entries(roster.agents)) {
    if (peer === agent) continue;
    for (const owned of owns) {
      fs.rmSync(path.join(shadow, owned), { recursive: true, force: true });
      const published = path.join(seamDir, peer, owned);
      if (fs.existsSync(published)) fs.cpSync(published, path.join(shadow, owned), { recursive: true, filter: notDeps });
    }
  }
  return shadow;
}

/**
 * Inspects a TypeScript source file via Compiler API and returns exported class names
 * (e.g., custom Error classes like `RefundConflictError` or `SchemaValidationError`).
 */
export function extractExportedClassNames(filePath: string, source: string, fromDir: string): string[] {
  const ts = requireTypeScript(fromDir);
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  for (const stmt of sf.statements) {
    if (
      ts.isClassDeclaration(stmt) &&
      stmt.name &&
      stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      names.push(stmt.name.text);
    }
  }
  return names;
}

/**
 * Checks whether any newly added peer Error class (matching `*Error`) in peer-owned files
 * is missing from the repo's public barrel file (e.g., `src/index.ts`), and routes a clean
 * synthetic seam error to the barrel file's owner!
 */
export function findMissingBarrelExports(options: {
  shadowDir: string;
  baseWs: string;
  barrelFile: string;
  roster: SwarmRoster;
  agent: string;
}): RoutedSeamError[] {
  const { shadowDir, baseWs, barrelFile, roster, agent } = options;
  if (ownerOf(roster, barrelFile) !== agent) return [];

  const barrelFull = path.join(shadowDir, barrelFile);
  if (!fs.existsSync(barrelFull)) return [];
  const barrelSource = fs.readFileSync(barrelFull, "utf8");

  const errors: RoutedSeamError[] = [];

  for (const [peer, { owns }] of Object.entries(roster.agents)) {
    if (peer === agent) continue;
    for (const owned of owns) {
      const target = path.join(shadowDir, owned);
      if (!fs.existsSync(target)) continue;
      const files: string[] = [];
      const walk = (p: string): void => {
        const st = fs.statSync(p);
        if (st.isDirectory()) {
          for (const e of fs.readdirSync(p)) {
            if (e === "node_modules" || e === ".git") continue;
            walk(path.join(p, e));
          }
        } else if (/\.[cm]?tsx?$/.test(p) && !/\.test\.|\.spec\./.test(p)) {
          files.push(path.relative(shadowDir, p).replace(/\\/g, "/"));
        }
      };
      walk(target);

      for (const rel of files) {
        const shadowSrc = fs.readFileSync(path.join(shadowDir, rel), "utf8");
        const basePath = path.join(baseWs, rel);
        const baseClasses = new Set(
          fs.existsSync(basePath) ? extractExportedClassNames(rel, fs.readFileSync(basePath, "utf8"), baseWs) : [],
        );
        const newErrorClasses = extractExportedClassNames(rel, shadowSrc, baseWs).filter(
          (name) => name.endsWith("Error") && !baseClasses.has(name),
        );

        for (const cls of newErrorClasses) {
          const exportedRe = new RegExp(`\\b${cls}\\b`);
          if (!exportedRe.test(barrelSource)) {
            const lines = shadowSrc.split("\n");
            const declIdx = lines.findIndex((l) => l.includes(`class ${cls}`));
            const snippetLines =
              declIdx >= 0
                ? lines.slice(Math.max(0, declIdx), Math.min(lines.length, declIdx + 4)).map((text, idx) => ({
                    n: declIdx + idx + 1,
                    text,
                  }))
                : [];
            errors.push({
              file: barrelFile,
              line: 1,
              code: "CTX_MISSING_EXPORT",
              message: `Public barrel '${barrelFile}' does not re-export newly added error class '${cls}' from '${rel}'.`,
              detail: [`Re-export '${cls}' from '${barrelFile}' so external callers and tests can import it.`],
              snippets: snippetLines.length > 0 ? [{ file: rel, owner: peer, lines: snippetLines }] : [],
            });
          }
        }
      }
    }
  }

  return errors;
}

/** What one agent's checkout changed since it joined the swarm: `seam/<agent stem>.changed.json`. */
interface LaneChanges {
  agent: string;
  /** Repo-relative paths that differ from the base commit, untracked ones included, deletions not. */
  changed: string[];
  /** The files in `changed` under a migrations folder that the base commit does not have: the only new files a check reads. */
  added: string[];
  updatedAt: string;
}

/**
 * What `ws` changed since `baseSha` (HEAD when it joined), or since its HEAD now when that was not recorded or git
 * no longer knows it. Empty without a commit to compare against (outside git, no commits yet), where every file would count.
 */
async function laneChanges(ws: string, agent: string, baseSha: string | null | undefined): Promise<LaneChanges> {
  const lookup = startBatchCheck(ws); // started before the scan so that git's startup overlaps it
  let base = baseSha ?? null;
  let changed = base ? changedFiles(ws, base) : null;
  if (changed === null) {
    base = resolveHeadSha(ws);
    changed = base ? changedFiles(ws, base) : null;
  }
  const known = base !== null && changed !== null ? changed : [];
  const migrations = known.filter((f) => migrationSlot(f) !== null && !f.includes("\n"));
  const answers = await lookup(migrations.map((f) => `${base}:./${f}\n`).join(""));
  const added = migrations.filter((f, i) => answers[i] === `${base}:./${f} missing`);
  return { agent, changed: known, added, updatedAt: new Date().toISOString() };
}

/** Starts `git cat-file --batch-check` in `ws`. Feed it its queries once; it resolves its output lines, or none when git fails. */
function startBatchCheck(ws: string): (queries: string) => Promise<string[]> {
  const child = spawn("git", ["cat-file", "--batch-check=%(objectname)"], { cwd: ws, stdio: ["pipe", "pipe", "ignore"] });
  let out = "";
  const done = new Promise<string[]>((resolve) => {
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.once("error", () => resolve([]));
    child.once("close", (code) => resolve(code === 0 ? out.split("\n") : []));
  });
  child.stdin.on("error", () => undefined); // git already exited: its exit code answers
  return (queries) => {
    child.stdin.end(queries);
    return done;
  };
}

function changesFile(seamDir: string, agent: string): string {
  return path.join(seamDir, `${safeFileStem(agent)}.changed.json`);
}

function readLaneChanges(seamDir: string, agent: string): LaneChanges | null {
  const c = readJson(changesFile(seamDir, agent)) as Partial<LaneChanges> | null;
  const isPaths = (v: unknown): v is string[] => Array.isArray(v) && v.every((p) => typeof p === "string");
  return c?.agent === agent && isPaths(c.changed) && isPaths(c.added) ? (c as LaneChanges) : null;
}

/** For `db/migrations/0042_add.sql` or `prisma/migrations/0042_add/migration.sql`: the folder, the entry in it and its leading number. */
function migrationSlot(file: string): { dir: string; entry: string; number: string } | null {
  const parts = file.split("/");
  const at = parts.findLastIndex((part, i) => i < parts.length - 1 && MIGRATION_DIR.test(part));
  const number = at >= 0 ? MIGRATION_NUMBER.exec(parts[at + 1])?.[1] : undefined;
  return number === undefined ? null : { dir: parts.slice(0, at + 1).join("/"), entry: parts[at + 1], number };
}

const theAgents = (names: string[]): string =>
  names.length === 1 ? `the ${names[0]} agent` : `the ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} agents`;

/**
 * What the changed-file lists show before anything compiles: a file a peer also changed, a file a peer claimed with
 * `--owns` that this agent did not, and a new migration that takes the number of a peer's new migration in the same folder.
 * A peer with no changes file (published by an older dowel) is only checked for ownership.
 */
function findSeamClashes(roster: SwarmRoster, agent: string, mine: LaneChanges, peers: Map<string, LaneChanges | null>): RoutedSeamError[] {
  const clash = (file: string, code: string, message: string): RoutedSeamError => ({ file, line: 1, code, message, detail: [], snippets: [] });
  const myOwns = roster.agents[agent].owns;
  const changedBy = [...peers].flatMap(([peer, c]) => (c ? [{ peer, files: new Set(c.changed) }] : []));
  const owners = Object.entries(roster.agents).filter(([peer, a]) => peer !== agent && a.owns.length > 0);
  const errors: RoutedSeamError[] = [];

  for (const file of mine.changed) {
    const alsoChangedBy = changedBy.filter((c) => c.files.has(file)).map((c) => c.peer);
    if (alsoChangedBy.length > 0) errors.push(clash(file, "CTX_SEAM_COLLISION", `${file} is also changed by ${theAgents(alsoChangedBy)}.`));
    if (myOwns.some((p) => ownsPath(p, file))) continue;
    const ownedBy = owners.filter(([, a]) => a.owns.some((p) => ownsPath(p, file))).map(([peer]) => peer);
    if (ownedBy.length > 0) errors.push(clash(file, "CTX_SEAM_OWNERSHIP", `${file} is owned by ${theAgents(ownedBy)}.`));
  }

  const taken = new Map<string, Array<{ peer: string; entry: string }>>(); // keyed by folder and number
  for (const [peer, c] of peers) {
    for (const file of c?.added ?? []) {
      const slot = migrationSlot(file);
      if (!slot) continue;
      const key = `${slot.dir}\0${slot.number}`;
      const list = taken.get(key) ?? [];
      if (!list.some((t) => t.peer === peer && t.entry === slot.entry)) taken.set(key, [...list, { peer, entry: slot.entry }]);
    }
  }
  for (const file of mine.added) {
    const slot = migrationSlot(file);
    const others = slot ? (taken.get(`${slot.dir}\0${slot.number}`) ?? []).filter((t) => t.entry !== slot.entry) : [];
    if (slot && others.length > 0) {
      const named = others.map((t) => `${t.entry} from ${theAgents([t.peer])}`).join(", ");
      errors.push(clash(file, "CTX_SEAM_MIGRATION_DUP", `${file} takes migration number ${slot.number} in ${slot.dir}/, as does the new ${named}.`));
    }
  }
  return errors;
}

/** The roster with every agent that joined without `--owns` owning the files it changed. */
function effectiveRoster(roster: SwarmRoster, lanes: Map<string, LaneChanges | null>): SwarmRoster {
  const agents: SwarmRoster["agents"] = Object.create(null);
  for (const [name, { owns }] of Object.entries(roster.agents)) agents[name] = { owns: owns.length > 0 ? owns : (lanes.get(name)?.changed ?? []) };
  return { agents };
}

/** Waits until every peer is `ready` or the deadline passes, and returns the peers still not ready. */
async function waitForPeers(peers: string[], ready: (peer: string) => boolean, deadline: number): Promise<string[]> {
  for (;;) {
    const missing = peers.filter((p) => !ready(p));
    if (missing.length === 0 || Date.now() > deadline) return missing;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * What an agent's one seam round came to, kept in its marker: `started` until it ends, `waiting` while a peer has not
 * published (the next finish retries without waiting again), and `unproven` with what kept it from passing.
 */
type RoundMarker = { outcome: "started" | "passed" | "waiting"; detail?: string } | { outcome: "unproven"; detail: string };

function readMarker(file: string): RoundMarker {
  const m = readJson(file) as Partial<RoundMarker> | null;
  if (m?.outcome === "passed" || m?.outcome === "waiting") return { outcome: m.outcome };
  if (m?.outcome === "unproven" && typeof m.detail === "string") return { outcome: "unproven", detail: m.detail };
  return { outcome: "unproven", detail: m?.outcome === "started" ? "it did not finish" : "its outcome was not recorded" };
}

const errorSummary = (errors: RoutedSeamError[]): string =>
  `the merged check failed (${errors.length} error${errors.length === 1 ? "" : "s"}, first ${errors[0].code} in ${errors[0].file})`;

/**
 * Runs once per agent and swarm run, at the agent's first finish: record what this checkout changed, wait for the
 * others' records, report clashes between the changed-file lists, then publish, wait for the others' snapshots,
 * typecheck + optional extra checks + barrel export check on the shadow merge, and return this agent's errors.
 * The first clash report returns before anything is published or compiled and does not use up the round; a clash
 * still there on the next finish is reported with the compiler's errors. A round that waited out a peer is retried at
 * the next finish without waiting again. A later finish after a round that did not pass is told to `onSkip`.
 * A barrel check that cannot run (no typescript to parse with) is reported in `barrelSkipped`, never thrown,
 * so the compiler's errors still reach the agent.
 */
export async function seamRepairRound(opts: {
  ws: string;
  rosterPath: string;
  agent: string;
  command: string;
  extraCommands?: string[];
  barrelFile?: string;
  waitSeconds: number;
  /** HEAD when this checkout joined the swarm; its HEAD now when absent. */
  baseSha?: string | null;
  /** Told why the merge was not proven when no round runs, so a round that did not pass is never taken for one. */
  onSkip?: (reason: string) => void;
}): Promise<{ checked: boolean; errors: RoutedSeamError[]; compiled?: boolean; barrelSkipped?: string }> {
  const { ws, rosterPath, agent, command } = opts;
  const unchecked = () => ({ checked: false, errors: [] });
  const declared = readRoster(rosterPath);
  const seamDir = path.join(path.dirname(rosterPath), "seam");
  const marker = path.join(seamDir, `${agent}.checked`);
  if (!declared.agents[agent]) return unchecked();
  const prior = fs.existsSync(marker) ? readMarker(marker) : null;
  if (prior?.outcome === "unproven") opts.onSkip?.(`the one seam round ran at an earlier stop, where ${prior.detail}`);
  if (prior && prior.outcome !== "waiting") return unchecked();

  fs.mkdirSync(seamDir, { recursive: true });
  const record = (m: RoundMarker): void => writeFileAtomic(marker, JSON.stringify({ ...m, at: new Date().toISOString() }) + "\n");
  record({ outcome: "started" }); // written first: only a first clash report gives a second round
  const mine = await laneChanges(ws, agent, opts.baseSha);
  writeFileAtomic(changesFile(seamDir, agent), JSON.stringify(mine, null, 2) + "\n");

  const peers = Object.keys(declared.agents).filter((a) => a !== agent);
  const published = (peer: string): boolean => fs.existsSync(path.join(seamDir, peer));
  const recorded = (peer: string): boolean => published(peer) || fs.existsSync(changesFile(seamDir, peer));
  const deadline = Date.now() + (prior ? 0 : opts.waitSeconds * 1000);
  const skip = (missing: string[]) => {
    const still = missing.length === 1 ? "has still not published" : "have still not published";
    const reason = `${missing.join(", ")} ${prior ? still : `did not publish within ${opts.waitSeconds} s`}`;
    record({ outcome: "waiting", detail: reason });
    opts.onSkip?.(reason);
    return unchecked();
  };
  const unrecorded = await waitForPeers(peers, recorded, deadline);
  if (unrecorded.length > 0) return skip(unrecorded);

  const clashed = path.join(seamDir, `${safeFileStem(agent)}.clashed`);
  if (!fs.existsSync(clashed)) {
    const clashes = findSeamClashes(declared, agent, mine, new Map(peers.map((p) => [p, readLaneChanges(seamDir, p)])));
    if (clashes.length > 0) {
      fs.writeFileSync(clashed, new Date().toISOString());
      fs.rmSync(marker, { force: true });
      return { checked: true, errors: clashes };
    }
  }

  publishSnapshot(ws, seamDir, agent, declared.agents[agent].owns.length > 0 ? declared.agents[agent].owns : mine.changed);
  const unpublished = await waitForPeers(peers, published, deadline);
  if (unpublished.length > 0) return skip(unpublished);

  // read once every peer has published: a peer writes its changes file before its snapshot and never rewrites it after
  const peerChanges = new Map<string, LaneChanges | null>(peers.map((p) => [p, readLaneChanges(seamDir, p)]));
  const roster = effectiveRoster(declared, new Map<string, LaneChanges | null>([[agent, mine], ...peerChanges]));
  const finalClashes = findSeamClashes(declared, agent, mine, peerChanges);
  const shadow = buildShadowTree(ws, seamDir, roster, agent);
  try {
    const readFile = (file: string): string | null => {
      const full = path.join(shadow, file);
      return isFile(full) ? fs.readFileSync(full, "utf8") : null;
    };

    const routed: RoutedSeamError[] = [...finalClashes];
    const run = (cmd: string, timeout: number): SpawnSyncReturns<string> =>
      spawnSync(cmd, { cwd: shadow, shell: true, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
    /**
     * A failed check's errors in this agent's files; errors placed only in peer files are theirs to repair.
     * A failure the parser cannot place on any file (a missing binary, a crash, a timeout) is this agent's, never a pass.
     */
    const failures = (cmd: string, res: SpawnSyncReturns<string>): RoutedSeamError[] => {
      if (res.status === 0 && !res.error) return [];
      const output = `${res.stdout ?? ""}\n${res.stderr ?? ""}`; // null when the shell itself could not start
      const parsed = parseTypecheckErrors(output, shadow);
      if (parsed.length > 0) return routeSeamErrors(parsed, roster, agent, readFile);
      const how = res.error?.message ?? `exit ${res.status ?? res.signal}`;
      return [
        {
          file: roster.agents[agent].owns[0] ?? ".",
          line: 1,
          code: CHECK_FAIL,
          message: `Shadow-merge check \`${cmd}\` failed (${how}) after merging all agents' work.`,
          detail: output.split("\n").filter((l) => l.trim() !== "").slice(-6).map((l) => `  ${l.trim()}`),
          snippets: [],
        },
      ];
    };

    const typecheck = run(command, 10 * 60_000);
    routed.push(...failures(command, typecheck));

    // Public barrel completeness check (catches newly added Error classes omitted from src/index.ts)
    let barrelSkipped: string | undefined;
    if (opts.barrelFile) {
      try {
        routed.push(...findMissingBarrelExports({ shadowDir: shadow, baseWs: ws, barrelFile: opts.barrelFile, roster, agent }));
      } catch (err) {
        barrelSkipped = err instanceof Error ? err.message : String(err);
      }
    }

    // Optional extra shadow-merge commands (e.g., fast existing baseline tests) once the merge typechecks
    if (typecheck.status === 0) {
      for (const cmd of opts.extraCommands ?? []) routed.push(...failures(cmd, run(cmd, 5 * 60_000)));
    }

    if (routed.length > 0) record({ outcome: "unproven", detail: errorSummary(routed) });
    else if (barrelSkipped !== undefined) record({ outcome: "unproven", detail: "the barrel export check could not run" });
    else record({ outcome: "passed" });
    return {
      checked: true,
      errors: routed,
      ...(routed.length > 0 && { compiled: true }),
      ...(barrelSkipped !== undefined && { barrelSkipped }),
    };
  } finally {
    fs.rmSync(shadow, { recursive: true, force: true });
  }
}
