import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import picomatch from "picomatch";
import { CheckViolation, DeclarativeCheck } from "../core/schemas.js";
import { MinedPr } from "../capture/github-pr.js";
import { evaluateChecksOnFiles } from "../engine/check-runner.js";
import { SplitManifest, defaultBranchRef, describeSplitPr, git } from "./harness.js";

export interface BacktestPrTrace {
  prNumber: number;
  title: string;
  commitSha: string;
  classification:
    | "true_positive_revert"
    | "true_positive_review"
    | "true_positive_defect_removed"
    | "false_positive_introduced"
    | "clean_pass";
  violations: CheckViolation[];
}

export interface BacktestCheckReport {
  checkId: string;
  lessonId: string;
  heldOutCount: number;
  /** Held-out PRs that changed at least one file inside this check's scope. 0 means "FP = 0" is vacuous. */
  inScopePrs: number;
  truePositives: number;
  falsePositivesOnCleanMain: number;
  legacyDebtAtHead: number;
  /** TP / (TP + FP), or null when the check never fired in the window (0/0 is unmeasured, not 100%). */
  precision: number | null;
  verdict: "PROMOTE" | "REJECT_NOISY" | "NO_SIGNAL";
  traces: BacktestPrTrace[];
}

export interface BacktestSummary {
  trainCutoffCount: number;
  heldOutCount: number;
  evaluated: number;
  skipped: Array<{ prNumber: number; commitSha: string; reason: string }>;
  reports: BacktestCheckReport[];
}

/** Builds backtest records for the H2 window of a fixed split manifest, from the local clone only. */
export function minedPrsFromSplit(repoRoot: string, split: SplitManifest): MinedPr[] {
  const prs = split.h2Candidates.map((cand): MinedPr => {
    const record: MinedPr = {
      number: cand.number,
      title: "",
      body: "",
      mergedAt: cand.mergedAt,
      baseSha: "",
      headSha: cand.mergeCommitSha,
      mergeCommitSha: cand.mergeCommitSha,
      changedFiles: [],
      testFiles: [],
      reviewComments: [],
      wasReverted: false,
    };
    try {
      const pr = describeSplitPr(repoRoot, cand);
      return { ...record, title: pr.title, baseSha: pr.baseSha, changedFiles: pr.changedFiles, testFiles: pr.testFiles };
    } catch {
      return record; // commit missing from the clone: the backtest reports it as skipped
    }
  });
  for (const pr of prs) {
    pr.wasReverted = prs.some(
      (later) =>
        Date.parse(later.mergedAt) > Date.parse(pr.mergedAt) &&
        /^revert\b/i.test(later.title) &&
        (later.title.includes(`#${pr.number}`) || (pr.title.length > 6 && later.title.includes(pr.title))),
    );
  }
  return prs;
}

/**
 * The whole H2 window: every first-parent commit on the default branch after h1HeadSha (PR merges
 * and direct pushes alike), plus any manifest PR that is not among them. Backtesting only the
 * manifest PRs would miss violations that landed some other way.
 */
export function minedH2Window(repoRoot: string, split: SplitManifest): MinedPr[] {
  const inManifest = new Set(split.h2Candidates.map((c) => c.mergeCommitSha));
  const others = git(repoRoot, [
    "rev-list",
    "--first-parent",
    "--no-commit-header",
    "--format=%H%x09%cI",
    `${split.h1HeadSha}..${defaultBranchRef(repoRoot)}`,
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"))
    .filter(([sha]) => !inManifest.has(sha))
    .map(([sha, date]) => ({ number: 0, mergedAt: date, mergeCommitSha: sha }));

  const prs = minedPrsFromSplit(repoRoot, { ...split, h2Candidates: [...split.h2Candidates, ...others] });
  for (const pr of prs) {
    // commits outside the manifest: take the PR number from a squash-merge subject, 0 = direct push
    if (pr.number === 0) pr.number = Number(/\(#(\d+)\)\s*$/.exec(pr.title)?.[1] ?? 0);
  }
  return prs;
}

function hasCommit(repoRoot: string, rev: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], { cwd: repoRoot, stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

function withWorktreeAtCommit<T>(repoRoot: string, sha: string, fn: (worktreeDir: string) => T): T {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-backtest-"));
  try {
    execFileSync("git", ["worktree", "add", "--detach", tmpDir, sha], {
      cwd: repoRoot,
      stdio: "pipe",
    });
    return fn(tmpDir);
  } finally {
    try {
      execFileSync("git", ["worktree", "remove", "--force", tmpDir], {
        cwd: repoRoot,
        stdio: "pipe",
      });
    } catch {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

/**
 * Stage A — Zero-LLM Historical Commit & PR Backtest.
 * Splits history chronologically (no temporal leakage), replays candidate checks
 * over held-out commits in isolated git worktrees, and separates True Positives
 * (a violation removed by a later human edit, or introduced by a PR that was reverted or flagged
 * in review) from False Positives (violations introduced by clean merged code).
 * Each PR is evaluated as merge^1 (the real pre-PR tree) vs its merge commit. PRs that cannot be
 * evaluated are reported in `skipped`, and evaluating none at all throws.
 * Pass `trainRatio: 0` when `history` is already the held-out window (fixed split manifest).
 */
export function runHistoricalBacktest(options: {
  repoRoot: string;
  history: MinedPr[];
  checks: DeclarativeCheck[];
  trainRatio?: number;
  maxFalsePositives?: number;
}): BacktestSummary {
  const { repoRoot, history, checks } = options;
  const trainRatio = options.trainRatio ?? 0.6;
  const maxFp = options.maxFalsePositives ?? 0;

  const sorted = [...history].sort((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt));
  const cutoff = sorted.length <= 2 ? 0 : Math.floor(sorted.length * trainRatio);
  const heldOut = sorted.slice(cutoff);

  const reportMap = new Map<string, BacktestCheckReport>();
  for (const check of checks) {
    reportMap.set(check.id, {
      checkId: check.id,
      lessonId: check.lessonId,
      heldOutCount: heldOut.length,
      inScopePrs: 0,
      truePositives: 0,
      falsePositivesOnCleanMain: 0,
      legacyDebtAtHead: 0,
      precision: null,
      verdict: "NO_SIGNAL",
      traces: [],
    });
  }

  let evaluated = 0;
  const skipped: BacktestSummary["skipped"] = [];
  // These rules flag a whole file (line 1), so the line text is not part of the violation's identity.
  const fileLevelChecks = new Set(checks.filter((c) => c.rule.type === "paired_test_require").map((c) => c.id));

  for (const pr of heldOut) {
    const targetSha = pr.mergeCommitSha;
    const reviewPaths = new Set(pr.reviewComments.map((c) => c.path));
    const isRevertCommit = /^revert\b/i.test(pr.title);
    if (!hasCommit(repoRoot, targetSha)) {
      skipped.push({
        prNumber: pr.number,
        commitSha: targetSha.slice(0, 8),
        reason: `merge commit ${targetSha.slice(0, 8)} is not in the local clone`,
      });
      continue;
    }
    // A root commit has no parent: everything it contains counts as introduced.
    const parentSha = hasCommit(repoRoot, `${targetSha}^1`) ? `${targetSha}^1` : null;

    // A violation's identity is its file plus the text of the flagged line, so an edit elsewhere in
    // the file does not move it, and fixing one while adding another is seen as both.
    interface Hit {
      key: string;
      violation: CheckViolation;
    }
    const evalAtSha = (sha: string): { hits: Map<string, Hit[]>; present: Set<string> } =>
      withWorktreeAtCommit(repoRoot, sha, (wtDir) => {
        const fileLines = new Map<string, string[]>();
        const lineText = (file: string, line: number): string => {
          if (!fileLines.has(file)) fileLines.set(file, fs.readFileSync(path.join(wtDir, file), "utf8").split("\n"));
          return (fileLines.get(file)![line - 1] ?? "").trim();
        };
        const hits = new Map<string, Hit[]>();
        for (const v of evaluateChecksOnFiles(wtDir, checks, pr.changedFiles)) {
          const key = fileLevelChecks.has(v.checkId) ? v.file : `${v.file}\0${lineText(v.file, v.line)}`;
          hits.set(v.checkId, [...(hits.get(v.checkId) ?? []), { key, violation: v }]);
        }
        return { hits, present: new Set(pr.changedFiles.filter((f) => fs.existsSync(path.join(wtDir, f)))) };
      });

    let head: ReturnType<typeof evalAtSha> = { hits: new Map(), present: new Set() };
    let base: ReturnType<typeof evalAtSha> = { hits: new Map(), present: new Set() };
    try {
      // no changed files (e.g. an empty merge): nothing to evaluate, and an empty list would scan the whole tree
      if (pr.changedFiles.length > 0) {
        head = evalAtSha(targetSha);
        if (parentSha) base = evalAtSha(parentSha);
      }
    } catch (err) {
      skipped.push({
        prNumber: pr.number,
        commitSha: targetSha.slice(0, 8),
        reason: (err instanceof Error ? err.message : String(err)).split("\n")[0],
      });
      continue;
    }
    evaluated++;

    /** Multiset difference by identity: hits in `xs` with no counterpart in `ys`. */
    const unmatched = (xs: Hit[], ys: Hit[]): CheckViolation[] => {
      const pool = ys.map((y) => y.key);
      return xs
        .filter((x) => {
          const i = pool.indexOf(x.key);
          if (i >= 0) pool.splice(i, 1);
          return i < 0;
        })
        .map((x) => x.violation);
    };

    for (const check of checks) {
      const report = reportMap.get(check.id)!;
      const inScope = picomatch(check.scope, { dot: true });
      const excluded = check.exclude.length > 0 ? picomatch(check.exclude, { dot: true }) : () => false;
      if (pr.changedFiles.some((f) => inScope(f) && !excluded(f))) report.inScopePrs++;

      const headHits = head.hits.get(check.id) ?? [];
      const baseHits = base.hits.get(check.id) ?? [];
      const introduced = unmatched(headHits, baseHits);
      // Deleting a file is not evidence that the flagged code was a defect.
      const removed = unmatched(baseHits, headHits).filter((v) => head.present.has(v.file));
      const trace = (classification: BacktestPrTrace["classification"], violations: CheckViolation[]): void => {
        report.traces.push({ prNumber: pr.number, title: pr.title, commitSha: targetSha.slice(0, 8), classification, violations });
      };

      // A revert commit only restores an earlier state: it is neither a fix nor a new mistake.
      if (isRevertCommit || (introduced.length === 0 && removed.length === 0)) {
        trace("clean_pass", []);
        continue;
      }

      if (removed.length > 0) {
        // Human explicitly removed violations flagged by this check!
        report.truePositives++;
        trace("true_positive_defect_removed", removed);
      }

      if (introduced.length > 0) {
        if (pr.wasReverted) {
          report.truePositives++;
          trace("true_positive_revert", introduced);
        } else if (introduced.some((h) => reviewPaths.has(h.file))) {
          report.truePositives++;
          trace("true_positive_review", introduced);
        } else {
          report.falsePositivesOnCleanMain++;
          trace("false_positive_introduced", introduced);
        }
      }
    }
  }

  if (evaluated === 0) {
    throw new Error(
      `Stage A evaluated 0 of ${heldOut.length} held-out PRs (${skipped.length} skipped${skipped[0] ? `, e.g. ${skipped[0].reason}` : ""}). A backtest over nothing proves nothing.`,
    );
  }

  // Also measure remaining legacy debt on current HEAD so Auto-PR knows if main is clean
  const currentHeadViolations = evaluateChecksOnFiles(repoRoot, checks);
  for (const v of currentHeadViolations) {
    const rep = reportMap.get(v.checkId);
    if (rep) rep.legacyDebtAtHead++;
  }

  const reports: BacktestCheckReport[] = [];
  for (const r of reportMap.values()) {
    const totalHits = r.truePositives + r.falsePositivesOnCleanMain;
    r.precision = totalHits === 0 ? null : Number((r.truePositives / totalHits).toFixed(3));
    if (r.falsePositivesOnCleanMain > maxFp || r.legacyDebtAtHead > maxFp) {
      r.verdict = "REJECT_NOISY";
    } else if (r.truePositives > 0) {
      r.verdict = "PROMOTE";
    } else {
      r.verdict = "NO_SIGNAL";
    }
    reports.push(r);
  }

  return {
    trainCutoffCount: cutoff,
    heldOutCount: heldOut.length,
    evaluated,
    skipped,
    reports,
  };
}
