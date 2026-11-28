/**
 * Stage A gatekeeper audit ($0 LLM). Run: AUDIT_CYCLE=2 npx tsx tests/audit/stage-a-audit.ts
 * Writes bench/audit/stage-a-cycle<N>.json (counts and verdicts only, never H2 code or file names).
 *
 * For every candidate check it reports:
 *  - the official `ctx backtest --split` numbers (every first-parent H2 commit plus the manifest PRs),
 *  - an independent re-evaluation (line-identity diff of violations, merge^1 vs merge, in a git worktree)
 *    over the same PRs and over every first-parent commit after the H1 head,
 *  - H1 grounding: fires on the cited pre-fix tree, clean at the H1 head.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import picomatch from "picomatch";
import { DeclarativeCheck } from "../../src/core/schemas.js";
import { loadAllChecks } from "../../src/engine/check-generator.js";
import { evaluateChecksOnFiles } from "../../src/engine/check-runner.js";
import { minedH2Window, minedPrsFromSplit, runHistoricalBacktest } from "../../src/eval/backtest.js";
import { SplitManifest } from "../../src/eval/harness.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const BENCH = path.join(ROOT, "bench");
const CYCLE = process.env.AUDIT_CYCLE ?? "2";
/** Fewer in-scope H2 commits than this and "0 false positives" says almost nothing. */
const MIN_IN_SCOPE = 5;

/** Agent 2's grounding claims: pre-fix shas -> fix shas, paired by position. */
const GROUNDING: Record<string, { pre: string[]; fix: string[] }> = {
  "ky-no-awaited-body-cancel": { pre: ["60958f9", "5791b66"], fix: ["9a89a35", "e673eaa"] },
  "ky-no-raw-options-as-normalized": { pre: ["b7572d0"], fix: ["0f2f00a"] },
  "ky-no-instanceof-ky-error-in-core": { pre: ["ac3e614"], fix: ["7e1fd0b"] },
  "ky-no-request-object-spread": { pre: ["84ff3b9"], fix: ["836feb4"] },
  "ky-no-abort-listener-in-core": { pre: ["b49cd03"], fix: ["e48386e"] },
  "hono-no-regex-split-optional-whitespace": { pre: ["51db3131", "4b44abe1"], fix: ["93fc250d", "f8b7847d"] },
  "hono-no-bitwise-floor-in-jwt": { pre: ["4bb70faf"], fix: ["e4602ad1"] },
  "hono-no-raw-decode-uri-component": { pre: ["07682322"], fix: ["6a0607a9"] },
  "hono-no-node-buffer-in-core": { pre: ["e3051039", "75a7a09f"], fix: ["23d96a9b", "de889937"] },
  "hono-no-node-imports-in-core": { pre: ["4560df5e"], fix: ["4a173c94"] },
};

const git = (repo: string, args: string[]): string =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8", maxBuffer: 200 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).trimEnd();

/** One reusable detached worktree per repo; `at(sha)` checks a commit out into it. */
function withWorktree<T>(repo: string, fn: (wt: string, at: (sha: string) => void) => T): T {
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-audit-"));
  git(repo, ["worktree", "add", "--detach", wt, "HEAD"]);
  try {
    return fn(wt, (sha) => void git(wt, ["checkout", "--detach", "--force", "--quiet", sha]));
  } finally {
    git(repo, ["worktree", "remove", "--force", wt]);
  }
}

/** Violations as identity keys (check, file, trimmed source line), so a remove-one-add-one swap is not hidden. */
function violationKeys(wt: string, checks: DeclarativeCheck[], files?: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>(checks.map((c) => [c.id, []]));
  if (files && files.length === 0) return out; // an empty list would make the runner walk the whole tree
  const lines = new Map<string, string[]>();
  for (const v of evaluateChecksOnFiles(wt, checks, files)) {
    if (!lines.has(v.file)) lines.set(v.file, fs.readFileSync(path.join(wt, v.file), "utf8").split("\n"));
    out.get(v.checkId)!.push(`${v.file}\0${(lines.get(v.file)![v.line - 1] ?? "").trim()}`);
  }
  return out;
}

/** Multiset difference a - b. */
function minus(a: string[], b: string[]): string[] {
  const rest = [...b];
  return a.filter((k) => {
    const i = rest.indexOf(k);
    if (i === -1) return true;
    rest.splice(i, 1);
    return false;
  });
}

interface Tally {
  commits: number;
  inScope: number;
  introducedIn: string[];
  removedIn: string[];
}

function auditRepo(name: string): unknown[] {
  const repo = path.join(BENCH, name);
  const h1 = path.join(BENCH, "h1", name);
  const split = JSON.parse(fs.readFileSync(path.join(BENCH, "splits", `${name}.json`), "utf8")) as SplitManifest;
  const checks = loadAllChecks(repo);

  // 1. Official Stage A, same code path as `ctx backtest --split`.
  const official = runHistoricalBacktest({
    repoRoot: repo,
    history: minedH2Window(repo, split),
    checks,
    trainRatio: 0,
    maxFalsePositives: 0,
  });

  // 2. Independent re-evaluation.
  const prShas = new Map(split.h2Candidates.map((c) => [c.mergeCommitSha, c.number]));
  const windowShas = git(repo, ["rev-list", "--first-parent", "--reverse", `${split.h1HeadSha}..HEAD`]).split("\n");
  const allShas = [...new Set([...prShas.keys(), ...windowShas])];
  const tally = (): Record<string, Tally> =>
    Object.fromEntries(checks.map((c) => [c.id, { commits: 0, inScope: 0, introducedIn: [], removedIn: [] }]));
  const prs = tally();
  const window = tally();
  const disagreements: string[] = [];
  let headDebt = new Map<string, string[]>();

  withWorktree(repo, (wt, at) => {
    for (const sha of allShas) {
      const files = git(repo, ["diff", "--name-only", "--no-renames", `${sha}^1`, sha]).split("\n").filter(Boolean);
      at(`${sha}^1`);
      const base = violationKeys(wt, checks, files);
      at(sha);
      const head = violationKeys(wt, checks, files);
      const label = prShas.has(sha) ? `#${prShas.get(sha)}` : sha.slice(0, 8);

      for (const c of checks) {
        const introduced = minus(head.get(c.id)!, base.get(c.id)!).length;
        const removed = minus(base.get(c.id)!, head.get(c.id)!).length;
        const scoped = files.some((f) => picomatch(c.scope, { dot: true })(f) && !picomatch(c.exclude, { dot: true })(f));
        for (const [on, t] of [[prShas.has(sha), prs[c.id]], [true, window[c.id]]] as const) {
          if (!on) continue;
          t.commits++;
          if (scoped) t.inScope++;
          if (introduced) t.introducedIn.push(label);
          if (removed) t.removedIn.push(label);
        }
        const traces = official.reports
          .find((r) => r.checkId === c.id)!
          .traces.filter((t) => sha.startsWith(t.commitSha))
          .map((t) => t.classification);
        const mine = [introduced ? "introduced" : "", removed ? "removed" : ""].filter(Boolean).join("+") || "clean";
        const theirs =
          traces.length === 0
            ? "missing"
            : [
                traces.some((t) => /introduced|revert|review/.test(t)) ? "introduced" : "",
                traces.includes("true_positive_defect_removed") ? "removed" : "",
              ]
                .filter(Boolean)
                .join("+") || "clean";
        if (mine !== theirs) disagreements.push(`${c.id} ${label}: independent=${mine} backtest=${theirs}`);
      }
    }
    at("HEAD");
    headDebt = violationKeys(wt, checks);
  });

  // 3. H1 grounding in the H1-only clone.
  const grounding = withWorktree(h1, (wt, at) => {
    const countAt = (sha: string, check: DeclarativeCheck): number => {
      at(sha);
      return violationKeys(wt, [check]).get(check.id)!.length;
    };
    return Object.fromEntries(
      checks.map((c) => {
        const claim = GROUNDING[c.id];
        const pairs = claim.pre.map((pre, i) => {
          const fix = claim.fix[i];
          const fixFiles = git(h1, ["diff", "--name-only", "--no-renames", `${fix}^1`, fix]).split("\n").filter(Boolean);
          at(`${fix}^1`);
          const before = violationKeys(wt, [c], fixFiles).get(c.id)!;
          at(fix);
          const after = violationKeys(wt, [c], fixFiles).get(c.id)!;
          return {
            preFixSha: pre,
            fixSha: fix,
            preFixIsParentOfFix: git(h1, ["rev-parse", `${fix}^1`]) === git(h1, ["rev-parse", pre]),
            violationsAtPreFix: countAt(pre, c),
            violationsAtFix: countAt(fix, c),
            removedByFixCommit: minus(before, after).length,
          };
        });
        return [c.id, { pairs, violationsAtH1Head: countAt(split.h1HeadSha, c) }];
      }),
    );
  });

  // Positive control: the official classifier must call each cited H1 fix commit a removed defect.
  const fixCommits: SplitManifest = {
    ...split,
    h2Candidates: [...new Set(checks.flatMap((c) => GROUNDING[c.id].fix))].map((sha, i) => ({
      number: i + 1,
      mergedAt: git(h1, ["log", "-1", "--format=%cI", sha]),
      mergeCommitSha: git(h1, ["rev-parse", sha]),
    })),
  };
  const control = runHistoricalBacktest({ repoRoot: h1, history: minedPrsFromSplit(h1, fixCommits), checks, trainRatio: 0 });

  return checks.map((c) => {
    const o = official.reports.find((r) => r.checkId === c.id)!;
    const g = grounding[c.id];
    const firesOnH1PreFix = g.pairs.every((p) => p.violationsAtPreFix > 0 && p.removedByFixCommit > 0);
    const cleanAtH1Head = g.violationsAtH1Head === 0;
    const head_debt = headDebt.get(c.id)!.length;
    const fpIndependent = prs[c.id].introducedIn.length;
    const fpWindow = window[c.id].introducedIn.length;
    const totalHits = o.truePositives + o.falsePositivesOnCleanMain;

    const reasons: string[] = [];
    if (official.evaluated < allShas.length || official.skipped.length > 0) reasons.push(`evaluated ${official.evaluated}, skipped ${official.skipped.length}`);
    if (o.falsePositivesOnCleanMain > 0 || fpWindow > 0) {
      reasons.push(`introduced on merged H2 code: backtest ${o.falsePositivesOnCleanMain}, independent ${fpWindow} (${fpIndependent} in manifest PRs)`);
    }
    if (head_debt > 0 || o.legacyDebtAtHead > 0) reasons.push(`head_debt ${head_debt}`);
    if (!firesOnH1PreFix) reasons.push("does not fire on every cited H1 pre-fix tree");
    if (!cleanAtH1Head) reasons.push(`${g.violationsAtH1Head} violation(s) at the H1 head`);
    if (window[c.id].inScope < MIN_IN_SCOPE) reasons.push(`vacuous: only ${window[c.id].inScope} in-scope H2 commits`);

    return {
      repo: split.repo,
      checkId: c.id,
      lessonId: c.lessonId,
      evaluated: official.evaluated,
      skipped: official.skipped.length,
      inScopePrs: o.inScopePrs,
      TP: o.truePositives,
      FP_introduced: o.falsePositivesOnCleanMain,
      head_debt,
      precision: o.precision,
      firedInH2: totalHits > 0 || fpWindow > 0 || window[c.id].removedIn.length > 0,
      firesOnH1PreFix,
      cleanAtH1Head,
      verdict: reasons.length > 0 ? "REJECTED" : o.truePositives > 0 ? "VERIFIED_WITH_H2_TP" : "VERIFIED",
      rejectReasons: reasons,
      backtestVerdict: o.verdict,
      independent: {
        manifestPrs: { ...prs[c.id], introducedIn: prs[c.id].introducedIn, removedIn: prs[c.id].removedIn },
        allH2Commits: window[c.id], // first-parent commits after the H1 head plus manifest PRs merged elsewhere
        headDebtBacktest: o.legacyDebtAtHead,
        classificationDisagreements: disagreements.filter((d) => d.startsWith(`${c.id} `)),
      },
      h1Grounding: g,
      h1FixCommitControl: control.reports
        .find((r) => r.checkId === c.id)!
        .traces.filter((t) => GROUNDING[c.id].fix.some((f) => t.commitSha.startsWith(f.slice(0, 7))))
        .map((t) => `${t.commitSha}: ${t.classification}`),
    };
  });
}

const checks = ["ky", "hono"].flatMap(auditRepo) as Array<{ verdict: string; checkId: string; rejectReasons: string[] }>;
const leakagePath = path.join(BENCH, "audit", `leakage-cycle${CYCLE}.json`);
const out = {
  generatedBy: "tests/audit/stage-a-audit.ts",
  date: new Date().toISOString(),
  minInScopeCommits: MIN_IN_SCOPE,
  verifiedCount: checks.filter((c) => c.verdict !== "REJECTED").length,
  verifiedWithH2TpCount: checks.filter((c) => c.verdict === "VERIFIED_WITH_H2_TP").length,
  caveats: [
    "VERIFIED means: fires on the cited H1 pre-fix tree, clean at the H1 head, 0 introduced violations on merged H2 code, 0 head debt. It is H1-only evidence unless the verdict is VERIFIED_WITH_H2_TP.",
    "precision is null when a check had 0 hits in H2 (0/0 is unmeasured).",
    "evaluated/skipped/TP/FP_introduced come from the backtest over every first-parent H2 commit plus the manifest PRs. `independent` is a separate re-evaluation of the same commits (violations diffed by file and source line, commit^1 vs commit).",
  ],
  checks,
  leakageAudit: fs.existsSync(leakagePath) ? JSON.parse(fs.readFileSync(leakagePath, "utf8")) : "not run (tests/audit/leakage-audit.ts)",
};
fs.mkdirSync(path.join(BENCH, "audit"), { recursive: true });
fs.writeFileSync(path.join(BENCH, "audit", `stage-a-cycle${CYCLE}.json`), JSON.stringify(out, null, 2) + "\n");
for (const c of checks) console.log(`${c.verdict.padEnd(20)} ${c.checkId}${c.rejectReasons.length ? `  (${c.rejectReasons.join("; ")})` : ""}`);
console.log(`VERIFIED: ${out.verifiedCount} of ${checks.length}`);
