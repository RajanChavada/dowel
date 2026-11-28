import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { describe, it, expect, afterEach } from "vitest";
import { mineLocalGitCommits } from "../src/capture/github-pr.js";
import { minedPrsFromSplit, runHistoricalBacktest } from "../src/eval/backtest.js";
import { computePairedBootstrapCI95 } from "../src/eval/replay.js";
import { DeclarativeCheck } from "../src/core/schemas.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Dev",
      GIT_AUTHOR_EMAIL: "dev@example.com",
      GIT_COMMITTER_NAME: "Test Dev",
      GIT_COMMITTER_EMAIL: "dev@example.com",
    },
  }).trim();
}

describe("Stage A historical commit backtest & Stage B bootstrap CI", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("promotes a high-precision check that catches a reverted bug and rejects a noisy rule", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-backtest-repo-"));
    dirs.push(repo);

    git(repo, ["init", "-b", "main"]);
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });

    // Train commit 1: clean initial helper
    fs.writeFileSync(path.join(repo, "src", "app.ts"), "export const formatCents = (n: number) => `$${(n / 100).toFixed(2)}`;\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "feat: initial billing formatter"]);

    // Train commit 2: clean addition
    fs.writeFileSync(path.join(repo, "src", "billing.ts"), "export async function withTxPay(tx: any) { return tx.run(); }\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "feat: add withTxPay"]);

    // Held-out commit 3: buggy nested pool.begin() that will be reverted!
    fs.writeFileSync(
      path.join(repo, "src", "refunds.ts"),
      "export async function withTxRefund(pool: any) { return pool.begin(); }\n",
    );
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "feat: add refund handler"]);
    const badSha = git(repo, ["rev-parse", "--short", "HEAD"]);

    // Held-out commit 4: revert of commit 3
    fs.rmSync(path.join(repo, "src", "refunds.ts"));
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "Revert \"feat: add refund handler\"", "-m", `Reverts ${badSha} due to deadlock.`]);

    // Held-out commit 5: clean fix
    fs.writeFileSync(
      path.join(repo, "src", "refunds.ts"),
      "export async function withTxRefund(tx: any) { return tx.run(); }\n",
    );
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "fix: reuse tx handle in refunds"]);

    const history = mineLocalGitCommits(repo, 20);
    expect(history).toHaveLength(5);
    expect(history[2].wasReverted).toBe(true);

    const goodCheck: DeclarativeCheck = {
      id: "no-nested-tx",
      lessonId: "billing-nested-tx",
      scope: ["src/**/*.ts"],
      exclude: ["**/*.test.ts"],
      severity: "error",
      description: "No pool.begin() inside withTx functions",
      rule: {
        type: "ast_forbid_call",
        callee: "pool.begin",
        insideFunctionMatching: "^withTx",
        message: "Nested pool.begin() causes pool deadlock",
      },
    };

    const noisyCheck: DeclarativeCheck = {
      id: "noisy-ban-export",
      lessonId: "noisy-rule",
      scope: ["src/**/*.ts"],
      exclude: [],
      severity: "error",
      description: "Overly broad rule that flags clean main code",
      rule: {
        type: "regex_forbid",
        pattern: "export\\s+async\\s+function",
        flags: "g",
        message: "Noisy false positive",
      },
    };

    const summary = runHistoricalBacktest({
      repoRoot: repo,
      history,
      checks: [goodCheck, noisyCheck],
      trainRatio: 0.4,
      maxFalsePositives: 0,
    });

    const goodReport = summary.reports.find((r) => r.checkId === "no-nested-tx")!;
    const noisyReport = summary.reports.find((r) => r.checkId === "noisy-ban-export")!;

    expect(goodReport.truePositives).toBe(1);
    expect(goodReport.falsePositivesOnCleanMain).toBe(0);
    expect(goodReport.verdict).toBe("PROMOTE");

    expect(noisyReport.falsePositivesOnCleanMain).toBeGreaterThan(0);
    expect(noisyReport.verdict).toBe("REJECT_NOISY");
  });

  it("computes positive 95% CI when layer consistently improves paired pass rate", () => {
    const diffs = [1, 1, 1, 0, 1, 0, 1, 1, 0, 1];
    const [lo, hi] = computePairedBootstrapCI95(diffs);
    expect(lo).toBeGreaterThan(0);
    expect(hi).toBeLessThanOrEqual(1);
  });
});

describe("Stage A over a fixed split manifest", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  const MISSING_SHA = "0123456789abcdef0123456789abcdef01234567";
  const noTodo: DeclarativeCheck = {
    id: "no-todo-call",
    lessonId: "no-todo",
    scope: ["src/**/*.ts"],
    exclude: [],
    severity: "error",
    description: "todo() must not ship",
    rule: { type: "ast_forbid_call", callee: "todo", message: "todo() must not ship" },
  };

  function newRepo(): string {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-split-repo-"));
    dirs.push(repo);
    git(repo, ["init", "-b", "main"]);
    return repo;
  }

  /** Writes (or deletes, for null) the files and commits. Returns the commit sha. */
  function commit(repo: string, files: Record<string, string | null>, message: string): string {
    for (const [file, content] of Object.entries(files)) {
      const full = path.join(repo, file);
      if (content === null) fs.rmSync(full);
      else {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
      }
    }
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-m", message]);
    return git(repo, ["rev-parse", "HEAD"]);
  }

  /** Backtests exactly the given merge commits as the H2 window, the way `ctx backtest --split` does. */
  function backtest(repo: string, mergeShas: string[]) {
    const history = minedPrsFromSplit(repo, {
      repo: "acme/demo",
      cutoff: "2026-01-01T00:00:00Z",
      h1HeadSha: "",
      h2Candidates: mergeShas.map((sha, i) => ({ number: 100 + i, mergedAt: `2026-02-0${i + 1}T00:00:00Z`, mergeCommitSha: sha })),
    });
    const summary = runHistoricalBacktest({ repoRoot: repo, history, checks: [noTodo], trainRatio: 0 });
    return { summary, report: summary.reports[0] };
  }

  it("reports evaluated and skipped PRs separately and counts only PRs that touch the check's scope", () => {
    const repo = newRepo();
    commit(repo, { "src/a.ts": "export const a = 1;\n" }, "base");
    const docs = commit(repo, { "readme.md": "docs\n" }, "docs only");
    const code = commit(repo, { "src/a.ts": "export const a = 2;\n" }, "change a");

    const { summary, report } = backtest(repo, [docs, MISSING_SHA, code]);

    expect(summary.heldOutCount).toBe(3);
    expect(summary.evaluated).toBe(2);
    expect(summary.skipped).toHaveLength(1);
    expect(summary.skipped[0].prNumber).toBe(101);
    expect(report.inScopePrs).toBe(1);
    expect(report.falsePositivesOnCleanMain).toBe(0);
    expect(report.verdict).toBe("NO_SIGNAL");
  });

  it("throws when no held-out PR can be evaluated, instead of reporting a clean pass", () => {
    const repo = newRepo();
    commit(repo, { "src/a.ts": "export const a = 1;\n" }, "base");

    expect(() => backtest(repo, [MISSING_SHA, MISSING_SHA.replace("0", "f")])).toThrow(/evaluated 0 of 2/);
  });

  it("counts a violation introduced by a merged PR as a false positive and rejects the check", () => {
    const repo = newRepo();
    commit(repo, { "src/a.ts": "export const a = 1;\n" }, "base");
    const pr = commit(repo, { "src/a.ts": "export const a = todo();\n" }, "ship a todo");
    commit(repo, { "src/a.ts": "export const a = 1;\n" }, "later cleanup, outside the window");

    const { report } = backtest(repo, [pr]);

    expect(report.falsePositivesOnCleanMain).toBe(1);
    expect(report.precision).toBe(0);
    expect(report.verdict).toBe("REJECT_NOISY");
  });

  it("does not blame a PR for violations that were already in the file it touched, but reports them as head debt", () => {
    const repo = newRepo();
    commit(repo, { "src/a.ts": "export const a = todo();\nexport const b = 1;\n" }, "base with legacy debt");
    const pr = commit(repo, { "src/a.ts": "export const a = todo();\nexport const b = 2;\n" }, "unrelated edit");

    const { report } = backtest(repo, [pr]);

    expect(report.falsePositivesOnCleanMain).toBe(0);
    expect(report.legacyDebtAtHead).toBe(1);
    expect(report.verdict).toBe("REJECT_NOISY");
  });

  it("counts a PR that removes the violation as a true positive", () => {
    const repo = newRepo();
    commit(repo, { "src/a.ts": "export const a = todo();\n" }, "base with the defect");
    const fix = commit(repo, { "src/a.ts": "export const a = 1;\n" }, "fix: remove todo");

    const { report } = backtest(repo, [fix]);

    expect(report.truePositives).toBe(1);
    expect(report.falsePositivesOnCleanMain).toBe(0);
    expect(report.verdict).toBe("PROMOTE");
  });

  it("`ctx backtest --split --json` exits 1 with ok:false when it evaluated nothing", () => {
    const repo = newRepo();
    commit(repo, { "src/a.ts": "export const a = 1;\n" }, "base");
    fs.mkdirSync(path.join(repo, ".context", "checks"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".context", "checks", "no-todo-call.check.json"), JSON.stringify(noTodo));
    const splitPath = path.join(repo, ".context", "split.json");
    fs.writeFileSync(
      splitPath,
      JSON.stringify({ repo: "acme/demo", cutoff: "2026-01-01T00:00:00Z", h1HeadSha: "", h2Candidates: [{ number: 1, mergedAt: "2026-02-01T00:00:00Z", mergeCommitSha: MISSING_SHA }] }),
    );
    fs.writeFileSync(splitPath.replace(/\.json$/, ".harness.json"), "{}");

    const root = path.resolve(import.meta.dirname, "..");
    const res = spawnSync(path.join(root, "node_modules", ".bin", "tsx"), [path.join(root, "src", "cli", "index.ts"), "backtest", "--repo", repo, "--split", splitPath, "--json"], { encoding: "utf8" });

    expect(res.status).toBe(1);
    expect(JSON.parse(res.stdout)).toMatchObject({ ok: false, evaluated: 0, skipped: 1, checks: [] });
  });

  // Regressions found in the cycle 1 audit (count delta, look-ahead laundering, 0/0 precision).

  it("counts a PR that removes one violation and adds a new one as introducing a violation, not as a clean pass", () => {
    const repo = newRepo();
    commit(repo, { "src/a.ts": "export const a = todo();\nexport const b = 1;\n" }, "base");
    const pr = commit(repo, { "src/a.ts": "export const a = 1;\nexport const b = todo();\n" }, "fix a, break b");

    const { report } = backtest(repo, [pr]);

    expect(report.falsePositivesOnCleanMain).toBe(1);
  });

  it("does not turn an earlier false positive into true positives when the file is later deleted", () => {
    const repo = newRepo();
    commit(repo, { "src/a.ts": "export const a = 1;\n" }, "base");
    const noisy = commit(repo, { "src/b.ts": "export const b = todo();\n" }, "merged, reviewed, fine");
    const removal = commit(repo, { "src/b.ts": null }, "remove unused module b");

    const { report } = backtest(repo, [noisy, removal]);

    expect(report.falsePositivesOnCleanMain).toBe(1);
    expect(report.verdict).not.toBe("PROMOTE");
  });

  it("reports no measured precision, not 100%, for a check that never fired", () => {
    const repo = newRepo();
    commit(repo, { "src/a.ts": "export const a = 1;\n" }, "base");
    const pr = commit(repo, { "src/a.ts": "export const a = 2;\n" }, "change a");

    const { report } = backtest(repo, [pr]);

    expect(report.truePositives + report.falsePositivesOnCleanMain).toBe(0);
    expect(report.precision).not.toBe(1);
  });
});
