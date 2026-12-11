import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import type { EnforceableFinding } from "./audit.js";
import type { Language, RuleDraft } from "./audit-rules.js";
import { evaluateChecksOnFiles, SKIPPED_DIRS } from "./check-runner.js";

// A user's grep config must not change the output format grepStream parses.
const PLAIN_GREP = ["-c", "grep.lineNumber=false", "-c", "grep.column=false", "-c", "grep.fullName=false", "-c", "color.grep=never"];

export const inSkippedDir = (file: string): boolean => file.split("/").some((s) => SKIPPED_DIRS.has(s));

export interface Draft extends Omit<RuleDraft, "id" | "rule"> {
  finding: EnforceableFinding;
  lang: Language;
}

/**
 * Head debt as `dowel check` would find it on a clean checkout of HEAD, stopping at each candidate's first violating
 * file: clean or not is all --write needs, and counting every `any` of a large repo means parsing thousands of files.
 */
export async function measureHeadDebt(root: string, drafts: Draft[], git: boolean, checked: string[]): Promise<void> {
  const matchers = new Map(drafts.map((d) => [d, { inScope: picomatch(d.finding.candidate.scope, { dot: true }), excluded: picomatch(d.finding.candidate.exclude, { dot: true }) }]));
  const applies = (d: Draft, file: string): boolean => {
    const m = matchers.get(d)!;
    return m.inScope(file) && !m.excluded(file) && !inSkippedDir(file);
  };
  const read = (file: string): string => {
    try {
      return fs.readFileSync(path.join(root, file), "utf8");
    } catch {
      return ""; // tracked but deleted from the work tree: nothing on disk to violate
    }
  };
  /** Whether running `d` on `file` settles its debt: a violation, or an AST rule with no typescript to run it. */
  const settles = (d: Draft, file: string, source: () => string): boolean => {
    if (!d.prefilter.test(source())) return false;
    let skipped = false;
    const violations = evaluateChecksOnFiles(root, [d.finding.candidate], [file], () => (skipped = true));
    if (skipped) {
      d.finding.headDebt = undefined; // unknown debt is never zero
      return true;
    }
    if (violations.length === 0) return false;
    d.finding.headDebt = violations.length;
    d.finding.firstViolation = `${file}:${violations[0].line}`;
    return true;
  };

  let sortedFiles: string[] | undefined;
  const sorted = (): string[] => (sortedFiles ??= [...checked].sort());

  for (const d of drafts) d.finding.headDebt = 0;
  // One git process for all needles of a language: concurrent per-needle greps contend for the cores parsing needs.
  for (const lang of new Set(drafts.map((d) => d.lang))) {
    let open = drafts.filter((d) => d.lang === lang);
    const step = (file: string, needles: ReadonlySet<string>): boolean => {
      let source: string | undefined;
      const once = (): string => (source ??= read(file));
      open = open.filter((d) => !(needles.has(d.needle) && applies(d, file) && settles(d, file, once)));
      return open.length === 0;
    };
    const needles = [...new Set(open.map((d) => d.needle))];
    if (git && (await grepStream(root, lang, needles, step))) continue;
    const all = new Set(needles);
    for (const file of sorted()) if (step(file, all)) break;
  }
  // A clean AST rule may never have parsed a file; without typescript `dowel check` could not run it either.
  for (const d of drafts) {
    const sample = d.finding.headDebt === 0 ? sorted().find((f) => applies(d, f)) : undefined;
    if (sample) evaluateChecksOnFiles(root, [d.finding.candidate], [sample], () => (d.finding.headDebt = undefined));
  }
}

/** Whether a match `git grep -o` printed can hide an occurrence of `needle`: they contain or overlap each other. */
function overlaps(printed: string, needle: string): boolean {
  if (printed.includes(needle) || needle.includes(printed)) return true;
  for (let k = 1; k < Math.min(printed.length, needle.length); k++) {
    if (printed.endsWith(needle.slice(0, k)) || needle.endsWith(printed.slice(0, k))) return true;
  }
  return false;
}

/**
 * Streams one `git grep` over the tracked files of `lang`, in path order, calling `onFile` once per file with the
 * needles it may contain until `onFile` returns true. Resolves false when git cannot answer.
 * `-o` prints only the leftmost-longest match, so a needle overlapping a printed match is credited with its file too.
 */
function grepStream(root: string, lang: Language, needles: string[], onFile: (file: string, needles: ReadonlySet<string>) => boolean): Promise<boolean> {
  const pathspecs = [...lang.extensions.map((e) => `:(glob)**/*.${e}`), ...lang.exclude.map((x) => `:(exclude,glob)${x}`)];
  const args = [...PLAIN_GREP, "grep", "-o", "-z", "-a", "-F", ...needles.flatMap((n) => ["-e", n]), "--", ...pathspecs];
  const credited = new Map(needles.map((p) => [p, needles.filter((n) => overlaps(p, n))]));
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: root, stdio: ["ignore", "pipe", "ignore"] });
    let pending = "";
    let file: string | null = null;
    let found = new Set<string>();
    let done = false;
    /** Takes one `path\0match` line; true once `onFile` has everything it needs. */
    const take = (line: string): boolean => {
      const sep = line.indexOf("\0");
      if (sep === -1) return false;
      const next = line.slice(0, sep);
      if (next !== file) {
        if (file !== null && onFile(file, found)) return true;
        file = next;
        found = new Set();
      }
      for (const n of credited.get(line.slice(sep + 1)) ?? needles) found.add(n);
      return false;
    };
    const finish = (err?: unknown): void => {
      done = true;
      child.kill();
      if (err) reject(err);
      else resolve(true);
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (done) return;
      const lines = (pending + chunk).split("\n");
      pending = lines.pop()!;
      try {
        if (lines.some((l) => take(l))) finish();
      } catch (err) {
        finish(err);
      }
    });
    child.once("error", () => resolve(false));
    child.once("close", (code) => {
      if (done) return;
      if (code !== 0 && code !== 1) return resolve(false);
      try {
        if (!take(pending) && file !== null) onFile(file, found);
        resolve(true);
      } catch (err) {
        reject(err);
      }
    });
  });
}
