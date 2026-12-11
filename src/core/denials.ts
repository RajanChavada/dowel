import fs from "node:fs";
import path from "node:path";
import { ContextConfig, getLocalHomeDir, loadConfig } from "./config.js";
import { resolveSwarmContext } from "./worktree-swarm.js";

export type DenialSource = "check" | "stop-check" | "shell-workaround" | "rule-integrity";

export interface DenialRecord {
  /** `observed`: a warning check that would have denied. It never opens a denial. */
  kind: "denied" | "resolved" | "observed";
  /** ISO time. */
  at: string;
  sessionId?: string;
  agent?: string;
  source: DenialSource;
  ruleId: string;
  /** Repo-relative, posix. */
  path: string;
  tool?: string;
  /** Denied records: 1 + the denials of this rule on this path since it was last resolved. */
  attempt?: number;
  detail?: string;
  /** sha256 of the file's bytes when denied. Absent when the file did not exist, and on records written before it was kept. */
  sha?: string;
}

export type DenialMeta = Pick<DenialRecord, "at" | "source" | "sessionId" | "agent" | "tool">;

export const denialKey = (ruleId: string, filePath: string): string => `${ruleId}\0${filePath}`;

/** `denials.jsonl` next to the swarm blackboard, so every agent in a swarm shares it; else in the local per-repo home. */
export function denialLedgerPath(repoRoot: string, config?: ContextConfig): string {
  const board = resolveSwarmContext(repoRoot).blackboardPath;
  return path.join(board ? path.dirname(board) : getLocalHomeDir(repoRoot, config ?? loadConfig(repoRoot)), "denials.jsonl");
}

/** Append-only JSONL log of hook denials and their resolutions. */
export class DenialLedger {
  constructor(readonly file: string) {}

  read(kinds: ReadonlyArray<DenialRecord["kind"]> = ["denied", "resolved"]): DenialRecord[] {
    if (!fs.existsSync(this.file)) return [];
    return fs
      .readFileSync(this.file, "utf8")
      .split("\n")
      .flatMap((line) => {
        try {
          const r = JSON.parse(line) as DenialRecord;
          return kinds.includes(r.kind) && typeof r.ruleId === "string" && typeof r.path === "string" ? [r] : [];
        } catch {
          return []; // a torn or blank line is skipped
        }
      });
  }

  observe(rec: Omit<DenialRecord, "kind" | "attempt">): void {
    this.append({ ...rec, kind: "observed" });
  }

  append(rec: DenialRecord): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, JSON.stringify(rec) + "\n");
  }

  /** The denials of each rule+path since it was last resolved, oldest first. */
  private openRuns(): Map<string, DenialRecord[]> {
    const runs = new Map<string, DenialRecord[]>();
    for (const r of this.read()) {
      const k = denialKey(r.ruleId, r.path);
      if (r.kind === "resolved") runs.delete(k);
      else runs.set(k, [...(runs.get(k) ?? []), r]);
    }
    return runs;
  }

  recordDenial(rec: Omit<DenialRecord, "kind" | "attempt">): { attempt: number; firstAt: string } {
    const prior = this.openRuns().get(denialKey(rec.ruleId, rec.path)) ?? [];
    const attempt = prior.length + 1;
    this.append({ ...rec, kind: "denied", attempt });
    return { attempt, firstAt: prior[0]?.at ?? rec.at };
  }

  /** The latest unresolved denial of each rule+path, optionally only for one path. */
  openDenials(filePath?: string): DenialRecord[] {
    return [...this.openRuns().values()].map((run) => run[run.length - 1]).filter((d) => !filePath || d.path === filePath);
  }

  resolve(denial: Pick<DenialRecord, "ruleId" | "path">, meta: DenialMeta): void {
    this.append({ kind: "resolved", ruleId: denial.ruleId, path: denial.path, ...meta });
  }
}

interface ShellSegment {
  words: string[];
  /** Targets of `>` / `>>`. */
  redirects: string[];
}

/** Splits a command into simple commands of unquoted words. Handles quotes, escapes, `;` `&` `|` newlines and `>`; not a full shell parser. */
function splitShell(command: string): ShellSegment[] {
  const segments: ShellSegment[] = [];
  let seg: ShellSegment = { words: [], redirects: [] };
  let word = "";
  let inWord = false;
  let quote = "";
  let redirect = false;
  const endWord = (): void => {
    if (!inWord) return;
    (redirect ? seg.redirects : seg.words).push(word);
    word = "";
    inWord = false;
    redirect = false;
  };
  const endSegment = (): void => {
    endWord();
    if (seg.words.length > 0 || seg.redirects.length > 0) segments.push(seg);
    seg = { words: [], redirects: [] };
    redirect = false;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < command.length) {
      word += command[++i];
      inWord = true;
    } else if (c === ">") {
      endWord();
      if (command[i + 1] === ">") i++;
      redirect = true;
    } else if (c === ";" || c === "&" || c === "|" || c === "\n") {
      endSegment();
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word += c;
      inWord = true;
    }
  }
  endSegment();
  return segments;
}

const COMMAND_WRAPPERS = new Set(["sudo", "env", "command", "exec", "nohup", "time"]);
const ENV_ASSIGNMENT = /^[A-Za-z_]\w*=/;

/** The index of the word a simple command runs, past wrappers (`sudo`, `env`) and `NAME=value` assignments; -1 for none. */
const commandStart = (words: string[]): number => words.findIndex((w) => !COMMAND_WRAPPERS.has(w) && !ENV_ASSIGNMENT.test(w));

const INTERPRETERS = new Set(["python", "node", "ruby", "perl", "bun", "deno"]);
const COPIERS = new Set(["cp", "mv", "install", "rsync", "ln"]);
const WRITE_CALL = /write|append|open\([^)]*,\s*['"][wax>+]/i;

/**
 * The first of `paths` (repo-relative, posix) that `command` writes: a `>`/`>>` target, a `tee` operand, an in-place
 * `sed`/`perl` operand, the destination of `cp`/`mv`/`install`/`rsync`/`ln`, or a path named in an inline
 * python/node/ruby/perl script that makes a write call. Reads (`cat`, `grep`, `git diff`) are not writes.
 * Words resolve against `cwd` (default `repoRoot`).
 */
export function detectShellWrite(command: string, paths: string[], opts: { repoRoot: string; cwd?: string }): string | null {
  // ponytail: static word scan; a `cd` inside the command, variables, `git apply` or `patch` are missed and left to the Stop check.
  const cwd = opts.cwd ?? opts.repoRoot;
  const toRepoPath = (word: string): string => path.relative(opts.repoRoot, path.resolve(cwd, word)).split(path.sep).join("/");
  const firstHit = (words: string[]): string | null => words.map(toRepoPath).find((p) => paths.includes(p)) ?? null;

  for (const { words, redirects } of splitShell(command)) {
    const redirected = firstHit(redirects);
    if (redirected) return redirected;

    const start = commandStart(words);
    if (start < 0) continue;
    const name = path.basename(words[start]);
    const args = words.slice(start + 1);
    const operands = args.filter((a) => !a.startsWith("-"));
    const inPlace = args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith("--in-place"));

    let hit: string | null = null;
    if (name === "tee") hit = firstHit(operands);
    else if ((name === "sed" || name === "perl") && inPlace) hit = firstHit(operands);
    else if (COPIERS.has(name)) hit = firstHit(operands.slice(-1));
    if (hit) return hit;

    if (INTERPRETERS.has(name.replace(/[\d.]+$/, ""))) {
      const scripts = args.filter((a) => WRITE_CALL.test(a));
      const named = paths.find((p) => {
        const forms = [p, path.relative(cwd, path.join(opts.repoRoot, p)).split(path.sep).join("/")];
        return scripts.some((s) => forms.some((f) => s.includes(f)));
      });
      if (named) return named;
    }
  }
  return null;
}

/** Global git options whose value is the next word. */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"]);
/** Subcommands that write or apply the stash stack. A bare `git stash`, or one followed by an option, is `push`. */
const MUTATING_STASH = new Set(["push", "save", "pop", "apply", "drop", "clear", "branch", "store"]);

/**
 * The directories whose repository each `git stash` in `command` writes or applies the stash stack of: `cwd`, moved by
 * each `-C <path>` before `stash` in turn. Empty when none does; `list`, `show` and `create` only read.
 */
export function mutatingGitStashTargets(command: string, cwd: string): string[] {
  // ponytail: same word scan as detectShellWrite, so `(git stash)`, `sh -c "git stash"` and a `cd` before it are missed
  return splitShell(command).flatMap(({ words }) => {
    let i = commandStart(words);
    if (i < 0 || path.basename(words[i]) !== "git") return [];
    let dir = cwd;
    for (i++; words[i]?.startsWith("-"); i++) {
      if (words[i] === "-C" && words[i + 1] !== undefined) dir = path.resolve(dir, words[i + 1]);
      if (GIT_VALUE_OPTIONS.has(words[i])) i++;
    }
    const sub = words[i + 1];
    return words[i] === "stash" && (sub === undefined || sub.startsWith("-") || MUTATING_STASH.has(sub)) ? [dir] : [];
  });
}
