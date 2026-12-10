import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { requireTypeScript } from "./typescript.js";

/**
 * Seam check for swarm runs. Agents work in separate checkouts, so a signature one agent changed
 * and another relies on is only seen to disagree after the merge. When an agent finishes, it waits
 * for the others' first pass, typechecks a shadow merge of everyone's work, and gets back only the
 * compiler errors in its own files, each with the lines of the other agent's file the error points at.
 */

/** Who is in a swarm run and which paths each agent owns. $CTX_SWARM_ROSTER names the JSON file. */
export interface SwarmRoster {
  agents: Record<string, { owns: string[] }>;
}

/** One file per agent in `roster.d/` beside the roster path, so concurrent joins never overwrite each other. */
interface RosterEntry {
  agent: string;
  owns: string[];
  joinedAt: string;
}

const ROSTER_DIR = "roster.d";

/** `roster.json` as dowel writes it: a snapshot of `roster.d/` for readers of the file, never read back. */
interface DerivedRoster extends SwarmRoster {
  _derived: true;
}

const isRosterEntry = (e: unknown): e is RosterEntry => {
  const entry = e as Partial<RosterEntry> | null;
  return (
    typeof entry?.agent === "string" &&
    typeof entry.joinedAt === "string" &&
    Array.isArray(entry.owns) &&
    entry.owns.every((p) => typeof p === "string")
  );
};

/**
 * The roster at `rosterPath`: every `roster.d/` entry over a hand-written or legacy `roster.json`.
 * An agent listed in both keeps its `roster.d` entry. A `roster.json` dowel derived is ignored,
 * so removing an entry file removes that agent.
 */
export function readRoster(rosterPath: string): SwarmRoster {
  // no prototype: an agent named "__proto__" or "constructor" is an ordinary key
  const agents: SwarmRoster["agents"] = Object.create(null);
  const file = readJson(rosterPath) as Partial<DerivedRoster> | null;
  if (!file?._derived) {
    for (const [agent, entry] of Object.entries(file?.agents ?? {})) {
      if (Array.isArray(entry?.owns)) agents[agent] = { owns: entry.owns };
    }
  }
  const dir = path.join(path.dirname(rosterPath), ROSTER_DIR);
  const entries = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((name) => name.endsWith(".json"))
    .map((name) => readJson(path.join(dir, name)))
    .filter(isRosterEntry)
    .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt) || a.agent.localeCompare(b.agent));
  for (const e of entries) agents[e.agent] = { owns: e.owns };
  return { agents };
}

/**
 * Adds `agent` by writing only its own entry. A missing or derived `roster.json` is then replaced by a fresh
 * snapshot, which a racing join can leave one agent behind; a hand-written one is left as written.
 */
export function joinRoster(rosterPath: string, agent: string, owns: string[]): void {
  const dir = path.join(path.dirname(rosterPath), ROSTER_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const entry: RosterEntry = { agent, owns, joinedAt: new Date().toISOString() };
  writeFileAtomic(path.join(dir, rosterEntryFile(agent)), JSON.stringify(entry, null, 2) + "\n");
  if (fs.existsSync(rosterPath) && (readJson(rosterPath) as Partial<DerivedRoster> | null)?._derived !== true) return;
  const snapshot: DerivedRoster = { ...readRoster(rosterPath), _derived: true };
  writeFileAtomic(rosterPath, JSON.stringify(snapshot, null, 2) + "\n");
}

/** A name that stays inside `roster.d/`; the hash of the exact agent keeps distinct agents apart, even on case-insensitive disks. */
function rosterEntryFile(agent: string): string {
  const slug = agent.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 64);
  return `${slug}-${createHash("sha256").update(agent).digest("hex").slice(0, 16)}.json`;
}

function writeFileAtomic(file: string, data: string): void {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, data, "utf8");
  fs.renameSync(tmp, file);
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export interface SeamError {
  file: string;
  line: number;
  code: string;
  message: string;
  /** The compiler's indented follow-up lines: why the types differ, where a declaration lives. */
  detail: string[];
}

export interface SeamSnippet {
  file: string;
  owner: string | null;
  lines: Array<{ n: number; text: string }>;
}

export interface RoutedSeamError extends SeamError {
  snippets: SeamSnippet[];
}

/** `owned` covers itself and what sits under it as a path segment: `src/api` owns `src/api/x.ts`, not `src/api-client.ts`. */
function ownsPath(owned: string, file: string): boolean {
  const dir = relPath(owned).replace(/\/+$/, "");
  if (dir === "" || dir === ".") return true;
  const rel = relPath(file);
  return rel === dir || rel.startsWith(dir + "/");
}

export function ownerOf(roster: SwarmRoster, file: string): string | null {
  const hit = Object.entries(roster.agents).find(([, a]) => a.owns.some((p) => ownsPath(p, file)));
  return hit ? hit[0] : null;
}

const PLAIN = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/; // file(12,3): error TS2322: ...
const PRETTY = /^(.+?):(\d+):\d+ - error (TS\d+): (.*)$/; // file:12:3 - error TS2322: ...
// Python linters / typecheckers: mypy, pyright, ruff (`file.py:12:5: error: ...` or `  file.py:12:5 - error: ...`)
const PY_DIAG = /^\s*(.+?\.py):(\d+)(?::\d+)?(?:\s*-\s*|\s*:\s*)(?:error|Error)(?:\s*\[([^\]]+)\])?:\s*(.*)$/;
// Python traceback frames & exception lines (matches built-in & custom *Error/*Exception classes)
const PY_FRAME = /^\s*File "([^"]+)", line (\d+)(?:, in (.+))?$/;
const PY_EXC = /^((?:[a-zA-Z_][\w]*\.)*[A-Z][\w]*(?:Error|Exception|Warning))(?::\s*(.*))?$/;

function relPath(raw: string, root?: string): string {
  let file = raw.trim();
  if (root && path.isAbsolute(file)) {
    const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
    if (file.startsWith(realRoot + path.sep)) file = path.relative(realRoot, file);
    else if (file.startsWith(root + path.sep)) file = path.relative(root, file);
  }
  return file.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

function isRepoPythonFrame(file: string): boolean {
  if (!file || file.startsWith("<") || path.isAbsolute(file)) return false;
  return !file.includes(".venv/") && !file.includes("site-packages/") && !file.startsWith("..");
}

/**
 * Parses compiler/typecheck/traceback diagnostics across TypeScript (`tsc`) and Python
 * (`mypy`, `pyright`, `ruff`, `py_compile`, `python` / `pytest` tracebacks).
 * Paths under `root` are normalized to repo-relative POSIX paths.
 */
export function parseTypecheckErrors(output: string, root?: string): SeamError[] {
  const errors: SeamError[] = [];
  let current: SeamError | null = null;
  let pyFrames: Array<{ file: string; line: number; codeLine?: string }> = [];

  for (const line of output.split("\n")) {
    const m = PLAIN.exec(line) ?? PRETTY.exec(line);
    if (m) {
      pyFrames = [];
      current = { file: relPath(m[1], root), line: Number(m[2]), code: m[3], message: m[4], detail: [] };
      errors.push(current);
      continue;
    }

    const pm = PY_DIAG.exec(line);
    if (pm) {
      pyFrames = [];
      current = { file: relPath(pm[1], root), line: Number(pm[2]), code: pm[3] || "PY_ERROR", message: pm[4], detail: [] };
      errors.push(current);
      continue;
    }

    const fm = PY_FRAME.exec(line);
    if (fm) {
      current = null;
      pyFrames.push({ file: relPath(fm[1], root), line: Number(fm[2]) });
      continue;
    }

    if (pyFrames.length > 0) {
      const em = PY_EXC.exec(line.trim());
      if (em) {
        const repoFrames = pyFrames.filter((f) => isRepoPythonFrame(f.file));
        const chosen = repoFrames[repoFrames.length - 1];
        if (chosen) {
          const detail: string[] = [];
          if (chosen.codeLine) detail.push(`  ${chosen.codeLine}`);
          if (repoFrames.length > 1) {
            for (const f of repoFrames.slice(0, -1).slice(-2)) {
              detail.push(`  called from ${f.file}:${f.line}${f.codeLine ? ` (${f.codeLine})` : ""}`);
            }
          }
          errors.push({
            file: chosen.file,
            line: chosen.line,
            code: em[1],
            message: em[2] ? `${em[1]}: ${em[2]}` : em[1],
            detail,
          });
        }
        pyFrames = [];
        continue;
      }
      if (/^\s+\S/.test(line) && !pyFrames[pyFrames.length - 1].codeLine && !/^\s*\^+\s*$/.test(line)) {
        pyFrames[pyFrames.length - 1].codeLine = line.trim();
        continue;
      }
      if (line.trim() === "" || line.startsWith("Traceback ")) {
        if (line.startsWith("Traceback ")) pyFrames = [];
        continue;
      }
    }

    if (current && /^\s+\S/.test(line)) {
      current.detail.push(line.trimEnd());
    } else {
      current = null;
    }
  }
  return errors;
}

export const parseSeamErrors = parseTypecheckErrors;

const SOURCE_REF = /([\w@./-]+\.[cm]?[jt]sx?)[(:](\d+)[,:]\d+/g; // a JS/TS file position inside a follow-up line
const PY_SOURCE_REF = /([\w./-]+\.py)[(:](\d+)/g; // a Python file position inside a follow-up line
const MODULE_REF = /['"](\.{1,2}\/[^'"]+)['"]/g; // a relative JS/TS import the message names
const PY_MODULE_REF = /(?:from|module(?: named)?)\s+['"]([a-zA-Z_][\w.]*)['"]/g; // e.g. from 'warrantgen.infer'
const TYPE_REF = /(?:does not exist (?:on|in) type|required in type) '([A-Za-z_$][\w$]*)'/g; // the named type a property error is about
const NAMED_IMPORT = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"]+)['"]/g;
const MAX_DECLARATION_LINES = 12;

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
export function formatSeamRepair(errors: RoutedSeamError[], max = 10): string {
  const blocks = errors.slice(0, max).map((e) =>
    [
      `${e.file}(${e.line}): error ${e.code}: ${e.message}`,
      ...e.detail.slice(0, 4),
      ...e.snippets.flatMap((s) => [
        `  ${s.file}${s.owner ? ` (owned by the ${s.owner} agent)` : ""} currently reads:`,
        ...s.lines.map((l) => `    ${l.n} | ${l.text}`),
      ]),
    ].join("\n"),
  );
  const more = errors.length > max ? `\n(${errors.length - max} more error(s) not shown.)` : "";
  return (
    "[dowel] The work of all agents was merged and typechecked, and it does not compile in your files. " +
    "Fix only the errors below, in your own files, so they match what the other agents actually wrote " +
    "(shown under each error). Change nothing else. This is your one repair round.\n\n" +
    blocks.join("\n\n") +
    more +
    "\n"
  );
}

const LINKED_DEPS = new Set(["node_modules", ".venv", "venv"]);
const SKIP_CACHE = new Set(["__pycache__", ".pytest_cache", ".mypy_cache"]);
const notDeps = (src: string): boolean => {
  const base = path.basename(src);
  return !LINKED_DEPS.has(base) && !SKIP_CACHE.has(base);
};

/** Copies the agent's owned paths to the shared seam directory. The rename makes it appear all at once. */
export function publishSnapshot(ws: string, seamDir: string, agent: string, owns: string[]): void {
  const done = path.join(seamDir, agent);
  if (fs.existsSync(done)) return;
  const tmp = path.join(seamDir, `.${agent}.tmp`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const owned of owns) {
    const src = path.join(ws, owned);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(tmp, owned), { recursive: true, filter: notDeps });
  }
  fs.renameSync(tmp, done);
}

/**
 * This agent's checkout with every other agent's owned paths replaced by what they published.
 * Dependency directories (`node_modules`, `.venv`, `venv`) are linked, not copied; Python caches are skipped.
 */
export function buildShadowTree(ws: string, seamDir: string, roster: SwarmRoster, agent: string): string {
  const shadow = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-seam-"));
  const deps: string[] = [];
  fs.cpSync(ws, shadow, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => {
      const base = path.basename(src);
      if (SKIP_CACHE.has(base)) return false;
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

/**
 * Runs once per agent and swarm run, at the agent's first finish: publish, wait for the others,
 * typecheck + optional extra checks + barrel export check on the shadow merge, return this agent's errors.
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
}): Promise<{ checked: boolean; errors: RoutedSeamError[]; barrelSkipped?: string }> {
  const { ws, rosterPath, agent, command } = opts;
  const roster = readRoster(rosterPath);
  const seamDir = path.join(path.dirname(rosterPath), "seam");
  const marker = path.join(seamDir, `${agent}.checked`);
  if (!roster.agents[agent] || fs.existsSync(marker)) return { checked: false, errors: [] };

  fs.mkdirSync(seamDir, { recursive: true });
  fs.writeFileSync(marker, new Date().toISOString()); // written first: whatever happens next, there is no second round
  publishSnapshot(ws, seamDir, agent, roster.agents[agent].owns);

  const peers = Object.keys(roster.agents).filter((a) => a !== agent);
  const deadline = Date.now() + opts.waitSeconds * 1000;
  while (!peers.every((p) => fs.existsSync(path.join(seamDir, p)))) {
    if (Date.now() > deadline) return { checked: false, errors: [] };
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const shadow = buildShadowTree(ws, seamDir, roster, agent);
  try {
    const readFile = (file: string): string | null => {
      const full = path.join(shadow, file);
      return fs.existsSync(full) && fs.statSync(full).isFile() ? fs.readFileSync(full, "utf8") : null;
    };

    const routed: RoutedSeamError[] = [];

    // 1. Primary typecheck command
    const run = spawnSync(command, { cwd: shadow, shell: true, encoding: "utf8", timeout: 10 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    if (run.status !== 0) {
      routed.push(...routeSeamErrors(parseTypecheckErrors(`${run.stdout}\n${run.stderr}`, shadow), roster, agent, readFile));
    }

    // 2. Public barrel completeness check (catches newly added Error classes omitted from src/index.ts)
    let barrelSkipped: string | undefined;
    if (opts.barrelFile) {
      try {
        routed.push(...findMissingBarrelExports({ shadowDir: shadow, baseWs: ws, barrelFile: opts.barrelFile, roster, agent }));
      } catch (err) {
        barrelSkipped = err instanceof Error ? err.message : String(err);
      }
    }

    // 3. Optional extra shadow-merge commands (e.g., fast existing baseline tests) if typecheck passed
    if (run.status === 0 && opts.extraCommands && opts.extraCommands.length > 0) {
      for (const extraCmd of opts.extraCommands) {
        const extraRun = spawnSync(extraCmd, { cwd: shadow, shell: true, encoding: "utf8", timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });
        if (extraRun.status !== 0) {
          const combined = `${extraRun.stdout}\n${extraRun.stderr}`;
          const allParsed = parseTypecheckErrors(combined, shadow);
          const routedToMe = routeSeamErrors(allParsed, roster, agent, readFile);
          if (routedToMe.length > 0) {
            routed.push(...routedToMe);
          } else if (allParsed.length === 0) {
            // Only fall back when the failing command produced no parseable file location.
            // If errors were located in peer-owned files, let those owners repair them without false-blaming this agent.
            const firstOwned = roster.agents[agent].owns[0] ?? ".";
            routed.push({
              file: firstOwned,
              line: 1,
              code: "CTX_SEAM_CHECK_FAIL",
              message: `Shadow-merge check \`${extraCmd}\` failed after merging all agents' work.`,
              detail: combined.trim().split("\n").slice(-6),
              snippets: [],
            });
          }
        }
      }
    }

    return { checked: true, errors: routed, ...(barrelSkipped !== undefined && { barrelSkipped }) };
  } finally {
    fs.rmSync(shadow, { recursive: true, force: true });
  }
}
