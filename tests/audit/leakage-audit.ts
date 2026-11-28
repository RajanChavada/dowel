/**
 * Leakage audit for the Phase 2 proof gate (criterion 4). Run: npx tsx tests/audit/leakage-audit.ts
 * Writes bench/audit/leakage-cycle<AUDIT_CYCLE, default 2>.json. Exits 1 when any item fails.
 * Negative control: AUDIT_CUTOFF=2025-10-12T00:00:00Z npx tsx tests/audit/leakage-audit.ts must fail.
 *
 * Verifies, per benchmark repo, that the installed layer (lessons, checks, always.md) is built from
 * H1 only: source dates, cited commits and PRs, lesson/check wiring, paths and identifiers.
 * The only network use is `gh pr view <n> --json mergedAt,number`, cached in bench/audit/pr-merged-at.json.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import picomatch from "picomatch";
import { loadAllLessons } from "../../src/core/lessons.js";
import { loadAllChecks } from "../../src/engine/check-generator.js";
import { SplitManifest } from "../../src/eval/harness.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const BENCH = path.join(ROOT, "bench");
const AUDIT = path.join(BENCH, "audit");
const DAY = 86_400_000;
/**
 * H1 evidence for every layer statement about `null` (ky AGENTS.md incident: that post-cutoff file states a
 * `null` convention). `text` must occur at the H1 head in `file`, and `commit` must be in H1 history.
 * A `null` statement without an entry here fails the audit.
 */
const NULL_EVIDENCE: Record<string, Array<{ where: string; file: string; text: string; commit: string }>> = {
  ky: [{ where: "lesson ky-option-merge-stages", file: "source/utils/merge.ts", text: "Explicit undefined or null removes searchParams", commit: "c847eec" }],
  hono: [
    { where: "lesson hono-client-undefined-vs-falsy", file: "src/client/client.test.ts", text: "it.each([false, 0, '', null])('Should send falsy JSON value", commit: "329b6f46" },
    { where: "lesson hono-untrusted-input-hardening", file: "src/request.ts", text: "Object.create(null)", commit: "ff7522fd" },
  ],
};
/** Backticked words that are not identifiers of the repo, reviewed by hand. They are reported as notes. */
const REVIEWED_TOKENS: Record<string, string> = {
  "#private": "prose for JS private class members, not an identifier",
  inputOrRequest: "placeholder argument name coined by the lesson; `git log --all -S` finds it in no commit of the full clone either",
};

function run(cmd: string, args: string[], cwd: string): { ok: boolean; out: string } {
  try {
    return { ok: true, out: execFileSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 200 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).trimEnd() };
  } catch {
    return { ok: false, out: "" };
  }
}

const cachePath = path.join(AUDIT, "pr-merged-at.json");
fs.mkdirSync(AUDIT, { recursive: true });
/** "owner/repo#n" -> mergedAt, or null when n is not a merged pull request (an issue, or a closed PR). */
const prCache: Record<string, string | null> = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, "utf8")) : {};
function mergedAt(ownerRepo: string, n: number): string | null {
  const key = `${ownerRepo}#${n}`;
  if (!(key in prCache)) {
    const res = run("gh", ["pr", "view", String(n), "-R", ownerRepo, "--json", "mergedAt,number"], ROOT);
    prCache[key] = res.ok ? ((JSON.parse(res.out) as { mergedAt: string | null }).mergedAt ?? null) : null;
    fs.writeFileSync(cachePath, JSON.stringify(prCache, null, 2) + "\n");
  }
  return prCache[key];
}

interface Item {
  item: string;
  pass: boolean;
  checked: number;
  failures: string[];
  notes?: string[];
}

function auditRepo(name: string): { repo: string; cutoff: string; items: Item[] } {
  const repo = path.join(BENCH, name);
  const h1 = path.join(BENCH, "h1", name);
  const split = JSON.parse(fs.readFileSync(path.join(BENCH, "splits", `${name}.json`), "utf8")) as SplitManifest;
  // AUDIT_CUTOFF moves the cutoff earlier as a negative control: the audit must then fail (nothing is written).
  const cutoff = Date.parse(process.env.AUDIT_CUTOFF ?? split.cutoff);
  const lessons = loadAllLessons(repo);
  const checks = loadAllChecks(repo);
  const always = fs.readFileSync(path.join(repo, ".context", "always.md"), "utf8");
  const h1Files = run("git", ["ls-tree", "-r", "--name-only", split.h1HeadSha], h1).out.split("\n");
  const h1Dirs = new Set(h1Files.flatMap((f) => f.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  const items: Item[] = [];
  const item = (title: string, checked: number, failures: string[], notes?: string[]): void =>
    void items.push({ item: title, pass: failures.length === 0, checked, failures, ...(notes?.length ? { notes } : {}) });

  /** Every piece of layer text an agent can see, labelled by where it comes from. */
  const texts: Array<[string, string]> = [
    ["always.md", always],
    ...lessons.map((l): [string, string] => [`lesson ${l.id}`, l.rawBody]),
    ...checks.map((c): [string, string] => [`check ${c.id}`, [c.description, c.sourceRef ?? "", c.rule.message, c.rule.fixHint ?? ""].join("\n")]),
  ];

  // 1. The H1 clone holds nothing from H2.
  {
    const failures: string[] = [];
    if (run("git", ["rev-parse", "HEAD"], h1).out !== split.h1HeadSha) failures.push("H1 clone HEAD differs from split.h1HeadSha");
    const newest = run("git", ["log", "--all", "-1", "--date-order", "--format=%cI"], h1).out;
    const dates = run("git", ["log", "--all", "--format=%cI"], h1).out.split("\n").map((d) => Date.parse(d));
    if (Math.max(...dates) >= cutoff) failures.push(`H1 clone has a commit dated at/after the cutoff (newest ref head: ${newest})`);
    const present = split.h2Candidates.filter((c) => run("git", ["cat-file", "-e", c.mergeCommitSha], h1).ok);
    if (present.length > 0) failures.push(`${present.length} H2 merge commit(s) exist as objects in the H1 clone`);
    const offMain = split.h2Candidates.filter((c) => !run("git", ["merge-base", "--is-ancestor", c.mergeCommitSha, "HEAD"], repo).ok);
    item("H1 clone holds no H2 history", dates.length, failures, [
      ...offMain.map((c) => `split hygiene: H2 candidate #${c.number} is not on the default branch of the full clone (merged into another branch)`),
      ...split.h2Candidates.filter((c) => Date.parse(c.mergedAt) < cutoff).map((c) => `split hygiene: H2 candidate #${c.number} was merged before the cutoff`),
    ]);
  }

  // 2. Lesson source dates are strictly before the cutoff.
  {
    const failures = lessons.flatMap((l) =>
      l.sources.filter((s) => !(Date.parse(s.date) < cutoff)).map((s) => `${l.id}: ${s.ref} dated ${s.date}`),
    );
    item("lesson source dates strictly before cutoff", lessons.reduce((n, l) => n + l.sources.length, 0), failures);
  }

  // 3. Every cited commit sha exists in the H1 clone, is in H1 history, and was committed before the cutoff.
  {
    const cited = new Map<string, { where: string; declared?: string }>();
    for (const l of lessons) for (const s of l.sources) if (s.type === "commit") cited.set(s.ref, { where: `lesson ${l.id} source`, declared: s.date });
    for (const [where, text] of texts) {
      for (const m of text.matchAll(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g)) if (!cited.has(m[0])) cited.set(m[0], { where });
    }
    const failures: string[] = [];
    const notes: string[] = [];
    for (const [sha, { where, declared }] of cited) {
      if (!run("git", ["cat-file", "-e", `${sha}^{commit}`], h1).ok) {
        failures.push(`${where}: ${sha} is not a commit in the H1 clone`);
        continue;
      }
      if (!run("git", ["merge-base", "--is-ancestor", sha, split.h1HeadSha], h1).ok) failures.push(`${where}: ${sha} is not an ancestor of the H1 head`);
      const [committed, authored] = run("git", ["log", "-1", "--format=%cI %aI", sha], h1).out.split(" ").map((d) => Date.parse(d));
      if (!(committed < cutoff)) failures.push(`${where}: ${sha} committed at/after the cutoff`);
      if (declared && Math.min(Math.abs(Date.parse(declared) - committed), Math.abs(Date.parse(declared) - authored)) > 2 * DAY) {
        notes.push(`${where}: ${sha} declared ${declared}, committed ${new Date(committed).toISOString().slice(0, 10)}`);
      }
    }
    item("cited commits exist in H1 and predate the cutoff", cited.size, failures, notes);
  }

  // 4. Every cited PR was merged before the cutoff.
  {
    const sources = new Map<number, { where: string; declared: string }>();
    for (const l of lessons) {
      for (const s of l.sources) {
        const m = s.type === "pr" ? /#(\d+)/.exec(s.ref) : null;
        if (m) sources.set(Number(m[1]), { where: `lesson ${l.id} source`, declared: s.date });
      }
    }
    const mentions = new Map<number, string>();
    for (const [where, text] of texts) for (const m of text.matchAll(/#(\d{2,})\b/g)) if (!sources.has(Number(m[1]))) mentions.set(Number(m[1]), where);

    const failures: string[] = [];
    const notes: string[] = [];
    let maxMergedBeforeCutoff = 0;
    for (const [n, { where, declared }] of sources) {
      const at = mergedAt(split.repo, n);
      if (at === null) failures.push(`${where}: #${n} is not a merged pull request (declared ${declared}); its date cannot be verified from mergedAt`);
      else if (!(Date.parse(at) < cutoff)) failures.push(`${where}: #${n} merged ${at}, at/after the cutoff`);
      else {
        maxMergedBeforeCutoff = Math.max(maxMergedBeforeCutoff, n);
        if (Math.abs(Date.parse(declared) - Date.parse(at)) > 2 * DAY) notes.push(`${where}: #${n} declared ${declared}, merged ${at.slice(0, 10)}`);
      }
    }
    for (const [n, where] of mentions) {
      const at = mergedAt(split.repo, n);
      if (at !== null && !(Date.parse(at) < cutoff)) failures.push(`${where}: text cites #${n}, merged ${at}, at/after the cutoff`);
      else if (at !== null) maxMergedBeforeCutoff = Math.max(maxMergedBeforeCutoff, n);
    }
    for (const [n, where] of mentions) {
      if (mergedAt(split.repo, n) !== null) continue;
      // Issue and PR numbers share one counter, so a lower number than a PR merged in H1 was opened in H1.
      if (n < maxMergedBeforeCutoff) notes.push(`${where}: text cites #${n}, an issue or unmerged PR, opened before the cutoff by numbering`);
      else failures.push(`${where}: text cites #${n}, which is not a merged PR and cannot be dated`);
    }
    item("cited PRs merged before cutoff (gh mergedAt)", sources.size + mentions.size, failures, notes);
  }

  // 5. Check and lesson wiring.
  {
    const ids = new Set(lessons.map((l) => l.id));
    const failures = checks.filter((c) => !ids.has(c.lessonId)).map((c) => `check ${c.id}: lessonId ${c.lessonId} has no lesson file`);
    for (const l of lessons) {
      for (const ref of (l.enforced_by ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
        if (!fs.existsSync(path.join(repo, ref))) failures.push(`lesson ${l.id}: enforced_by ${ref} does not exist`);
        else if (!checks.some((c) => ref.endsWith(`${c.id}.check.yaml`) && c.lessonId === l.id)) failures.push(`lesson ${l.id}: ${ref} points back to another lesson`);
      }
    }
    item("check lessonId and lesson enforced_by resolve", checks.length + lessons.length, failures);
  }

  // 6. Paths named in the layer exist at the H1 head; scope globs match H1 files.
  {
    const failures: string[] = [];
    let checked = 0;
    const exists = (raw: string): boolean => {
      const p = raw.replace(/<[\w-]+>/g, "*").replace(/\/+$/, "");
      if (/[*{]/.test(p)) {
        const match = picomatch(p.includes("/") ? p : `**/${p}`, { dot: true });
        return h1Files.some((f) => match(f)) || [...h1Dirs].some((d) => match(d));
      }
      if (h1Files.includes(p) || h1Dirs.has(p)) return true;
      // "package.json/jsr.json" is two file names joined by a slash, not a path
      return p.split("/").every((part) => h1Files.some((f) => path.posix.basename(f) === part));
    };
    for (const [where, globs] of [...lessons.map((l) => [`lesson ${l.id}`, l.scope] as const), ...checks.map((c) => [`check ${c.id}`, c.scope] as const)]) {
      for (const g of globs) {
        checked++;
        if (!exists(g)) failures.push(`${where}: scope ${g} matches nothing at the H1 head`);
      }
    }
    const seg = String.raw`(?:[\w.@-]+|<[\w-]+>|\*{1,2})`;
    const withSlash = new RegExp(String.raw`(?<![\w/.<*-])${seg}(?:/${seg})+`, "g");
    const bare = /(?<![\w/.*-])(?:\*|[\w-]+)(?:\.[\w-]+)*\.(?:tsx?|mjs|json|md|ya?ml|toml)(?![\w/])/g;
    for (const [where, text] of texts) {
      const found = new Set<string>();
      for (const m of text.matchAll(withSlash)) {
        const p = m[0].replace(/[.,;:]+$/, "");
        // prose such as "undefined/null" is not a path: require a known top-level entry or a file extension
        const top = p.split("/")[0];
        if (h1Dirs.has(top) || h1Files.includes(top) || /\.(?:tsx?|mjs|json|md|ya?ml)$/.test(p)) found.add(p);
      }
      for (const m of text.matchAll(bare)) found.add(m[0]);
      for (const p of found) {
        checked++;
        if (!exists(p)) failures.push(`${where}: path ${p} does not exist at the H1 head`);
      }
    }
    item("paths and scopes exist at the H1 head", checked, failures);
  }

  // 7. Identifiers the layer names occur in H1 (at the head, else somewhere in H1 history).
  {
    const tokens = new Map<string, string>();
    const add = (where: string, s: string): void => {
      for (const t of s.match(/#?[A-Za-z_$][\w$]*/g) ?? []) if (t.length >= 4 && !tokens.has(t)) tokens.set(t, where);
    };
    for (const [where, text] of texts) for (const m of text.matchAll(/`([^`]+)`/g)) add(where, m[1]);
    for (const c of checks) {
      const r = c.rule as Record<string, unknown>;
      for (const key of ["pattern", "textPattern", "callee", "classPattern", "modulePattern", "requiredPatternInTest"]) {
        if (typeof r[key] === "string") add(`check ${c.id} rule.${key}`, (r[key] as string).replace(/\\.|\[[^\]]*\]|[$^]/g, " "));
      }
    }
    const failures: string[] = [];
    const notes: string[] = [];
    for (const [t, where] of tokens) {
      if (h1Files.some((f) => f.includes(t)) || run("git", ["grep", "-q", "-F", "-e", t, split.h1HeadSha], h1).ok) continue;
      if (REVIEWED_TOKENS[t]) {
        notes.push(`${where}: "${t}" reviewed by hand: ${REVIEWED_TOKENS[t]}`);
        continue;
      }
      if (run("git", ["log", "-1", "--format=%h", "-S", t, split.h1HeadSha], h1).out) notes.push(`${where}: "${t}" is gone at the H1 head but occurs in H1 history`);
      else failures.push(`${where}: "${t}" occurs nowhere in H1`);
    }
    item("identifiers have an H1 basis", tokens.size, failures, notes);
  }

  // 8. Statements about `null` (ky AGENTS.md incident) each need H1 evidence; AGENTS.md is absent at the H1 head.
  {
    const failures: string[] = [];
    const notes: string[] = [];
    const statements = texts.filter(([, text]) => /\bnull\b/i.test(text)).map(([where]) => where);
    for (const where of statements) {
      const ev = NULL_EVIDENCE[name].find((e) => e.where === where);
      if (!ev) {
        failures.push(`${where}: mentions \`null\` with no H1 evidence recorded`);
        continue;
      }
      const atHead = run("git", ["grep", "-q", "-F", "-e", ev.text, split.h1HeadSha, "--", ev.file], h1).ok;
      const inHistory = run("git", ["merge-base", "--is-ancestor", ev.commit, split.h1HeadSha], h1).ok;
      if (atHead && inHistory) notes.push(`${where}: backed by ${ev.file} at the H1 head and H1 commit ${ev.commit}`);
      else failures.push(`${where}: recorded H1 evidence does not hold (${ev.file}, ${ev.commit})`);
    }
    if (h1Files.includes("AGENTS.md")) notes.push("AGENTS.md exists at the H1 head, so it is H1 content");
    else {
      const visible = split.h2Candidates.filter((c) => run("git", ["cat-file", "-e", `${c.mergeCommitSha}^1:AGENTS.md`], repo).ok).length;
      notes.push(`AGENTS.md: absent at the H1 head, ${fs.existsSync(path.join(repo, "AGENTS.md")) ? "present" : "absent"} at the full-clone HEAD, present in the pre-PR tree of ${visible} of ${split.h2Candidates.length} H2 candidates`);
    }
    item("every `null` statement has H1 evidence (AGENTS.md incident)", statements.length, failures, notes);
  }

  return { repo: split.repo, cutoff: split.cutoff, items };
}

const repos = ["ky", "hono"].map(auditRepo);
const pass = repos.every((r) => r.items.every((i) => i.pass));
if (!process.env.AUDIT_CUTOFF) fs.writeFileSync(
  path.join(AUDIT, `leakage-cycle${process.env.AUDIT_CYCLE ?? "2"}.json`),
  JSON.stringify({ generatedBy: "tests/audit/leakage-audit.ts", date: new Date().toISOString(), pass, repos }, null, 2) + "\n",
);
for (const r of repos) {
  console.log(`\n${r.repo} (cutoff ${r.cutoff})`);
  for (const i of r.items) {
    console.log(`  ${i.pass ? "PASS" : "FAIL"}  ${i.item} (${i.checked} checked)`);
    for (const f of i.failures) console.log(`        FAIL ${f}`);
    for (const n of i.notes ?? []) console.log(`        note ${n}`);
  }
}
process.exitCode = pass ? 0 : 1;
