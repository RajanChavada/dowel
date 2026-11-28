import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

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

export function ownerOf(roster: SwarmRoster, file: string): string | null {
  const hit = Object.entries(roster.agents).find(([, a]) => a.owns.some((p) => file === p || file.startsWith(p)));
  return hit ? hit[0] : null;
}

const PLAIN = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/; // file(12,3): error TS2322: ...
const PRETTY = /^(.+?):(\d+):\d+ - error (TS\d+): (.*)$/; // file:12:3 - error TS2322: ...

/** Reads `tsc` output in either format. Paths under `root` are made relative to it. */
export function parseTypecheckErrors(output: string, root?: string): SeamError[] {
  const errors: SeamError[] = [];
  let current: SeamError | null = null;
  for (const line of output.split("\n")) {
    const m = PLAIN.exec(line) ?? PRETTY.exec(line);
    if (m) {
      const file = root && path.isAbsolute(m[1]) ? path.relative(root, m[1]) : m[1];
      current = { file: file.replace(/\\/g, "/").replace(/^\.\//, ""), line: Number(m[2]), code: m[3], message: m[4], detail: [] };
      errors.push(current);
    } else if (current && /^\s+\S/.test(line)) {
      current.detail.push(line.trimEnd());
    } else {
      current = null;
    }
  }
  return errors;
}

const SOURCE_REF = /([\w@./-]+\.[cm]?[jt]sx?)[(:](\d+)[,:]\d+/g; // a file position inside a follow-up line
const MODULE_REF = /['"](\.{1,2}\/[^'"]+)['"]/g; // a relative import the message names

/** Up to two places in another agent's files that an error points at, five lines each. */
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
  for (const m of error.message.matchAll(MODULE_REF)) {
    const base = path.posix.join(path.posix.dirname(error.file), m[1]);
    const stem = base.replace(/\.[cm]?js$/, "");
    const file = [base, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`].find((f) => readFile(f) !== null);
    // a module with a missing or renamed export: show what it does export
    if (file) add(file, (lines) => lines.flatMap((l, i) => (/^\s*export\b/.test(l) ? [i + 1] : [])).slice(0, 5));
  }
  return [...found.values()];
}

/** The errors located in `agent`'s own files. Errors in other agents' files are theirs to fix. */
export function routeSeamErrors(
  errors: SeamError[],
  roster: SwarmRoster,
  agent: string,
  readFile: (file: string) => string | null,
): RoutedSeamError[] {
  return errors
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
    "[context-layer] The work of all agents was merged and typechecked, and it does not compile in your files. " +
    "Fix only the errors below, in your own files, so they match what the other agents actually wrote " +
    "(shown under each error). Change nothing else. This is your one repair round.\n\n" +
    blocks.join("\n\n") +
    more +
    "\n"
  );
}

const notDeps = (src: string): boolean => path.basename(src) !== "node_modules";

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
 * node_modules directories are linked, not copied.
 */
export function buildShadowTree(ws: string, seamDir: string, roster: SwarmRoster, agent: string): string {
  const shadow = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-seam-"));
  const deps: string[] = [];
  fs.cpSync(ws, shadow, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => notDeps(src) || (deps.push(path.relative(ws, src)), false),
  });
  for (const rel of deps) fs.symlinkSync(path.join(ws, rel), path.join(shadow, rel));
  for (const [peer, { owns }] of Object.entries(roster.agents)) {
    if (peer === agent) continue;
    for (const owned of owns) {
      fs.rmSync(path.join(shadow, owned), { recursive: true, force: true });
      const published = path.join(seamDir, peer, owned);
      if (fs.existsSync(published)) fs.cpSync(published, path.join(shadow, owned), { recursive: true });
    }
  }
  return shadow;
}

/**
 * Runs once per agent and swarm run, at the agent's first finish: publish, wait for the others,
 * typecheck the shadow merge, return this agent's errors. `checked` is false when the check did
 * not run (already done, not in the roster, or the others did not finish in time): the agent may stop.
 */
export async function seamRepairRound(opts: {
  ws: string;
  rosterPath: string;
  agent: string;
  command: string;
  waitSeconds: number;
}): Promise<{ checked: boolean; errors: RoutedSeamError[] }> {
  const { ws, rosterPath, agent, command } = opts;
  const roster = JSON.parse(fs.readFileSync(rosterPath, "utf8")) as SwarmRoster;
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

  // ponytail: each agent typechecks its own shadow tree, so a swarm of N runs the command N times.
  // Cache the result by snapshot digest if the typecheck is slow.
  const shadow = buildShadowTree(ws, seamDir, roster, agent);
  try {
    const run = spawnSync(command, { cwd: shadow, shell: true, encoding: "utf8", timeout: 10 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    if (run.status === 0) return { checked: true, errors: [] };
    const readFile = (file: string): string | null => {
      const full = path.join(shadow, file);
      return fs.existsSync(full) && fs.statSync(full).isFile() ? fs.readFileSync(full, "utf8") : null;
    };
    return { checked: true, errors: routeSeamErrors(parseTypecheckErrors(`${run.stdout}\n${run.stderr}`, shadow), roster, agent, readFile) };
  } finally {
    fs.rmSync(shadow, { recursive: true, force: true });
  }
}
