import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import {
  ArmOutcome,
  PairedReplayResult,
  computePairedBootstrapCI95,
  readHookStats,
  summarizeReplay,
} from "../src/eval/replay.js";

/** One arm of one PR: `passed` of 4 fail-to-pass cases pass. */
function arm(passed: number, over: Partial<ArmOutcome> = {}): ArmOutcome {
  return {
    costUsd: 1,
    timedOut: false,
    exitCode: 0,
    numTurns: 10,
    resultSubtype: "success",
    f2pPassed: passed,
    f2pTotal: 4,
    p2pRegressions: 0,
    p2pTotal: 5,
    cases: {},
    testErrors: [],
    changedFiles: ["src/a.ts"],
    linesAdded: 10,
    linesDeleted: 2,
    violationsByCheck: {},
    hooks: { calls: 3, byEvent: {}, maxMs: 40, hung: 0, slow: 0, alwaysInjected: 1, lessonsInjected: ["l"], violationsBlocked: 0 },
    durationMs: 1000,
    ...over,
  };
}

/** Paired results: [baseline passed, with-layer passed] per PR, with optional with-layer overrides. */
function pairs(scores: Array<[number, number]>, layer: Partial<ArmOutcome> = {}): PairedReplayResult[] {
  return scores.map(([b, w], i) => ({ prNumber: i + 1, baseline: arm(b), withLayer: arm(w, layer) }));
}

const summarize = (p: PairedReplayResult[]) => summarizeReplay(p, { agentName: "test", commit: "abc", maxCostDeltaPct: 10 });

/** Ten PRs where the layer solves eight the baseline cannot: a clear, cheap win. */
const clearWin: Array<[number, number]> = [[0, 4], [0, 4], [0, 4], [0, 4], [0, 4], [0, 4], [0, 4], [0, 4], [2, 2], [4, 4]];

describe("Phase 2 replay gate", () => {
  it("passes when the lift is clear, cost is flat, no hook timed out and there are 10 PRs", () => {
    const record = summarize(pairs(clearWin));
    expect(record.gateStatus).toBe("PASS");
    expect(record.metrics.pairedDiff).toBe(0.8);
    expect(record.metrics.ci95[0]).toBeGreaterThan(0);
  });

  it("fails when the with-layer rate is higher but the CI lower bound is not above zero", () => {
    // three PRs better, two worse: mean lift is positive, the evidence is not
    const record = summarize(pairs([[0, 4], [0, 4], [0, 4], [4, 0], [4, 0], [2, 2], [2, 2], [2, 2], [2, 2], [2, 2]]));
    expect(record.metrics.testCasePassWithLayer).toBeGreaterThan(record.metrics.testCasePassBaseline!);
    expect(record.metrics.ci95[0]).toBeLessThanOrEqual(0);
    expect(record.gate?.ciLowerBoundAboveZero).toBe(false);
    expect(record.gateStatus).toBe("FAIL");
  });

  it("fails when the layer makes no difference at all", () => {
    const record = summarize(pairs(Array.from({ length: 12 }, (): [number, number] => [4, 4])));
    expect(record.metrics.ci95).toEqual([0, 0]);
    expect(record.gateStatus).toBe("FAIL");
  });

  it("fails when the with-layer arm costs more than 10% extra", () => {
    const record = summarize(pairs(clearWin, { costUsd: 1.11 }));
    expect(record.gate?.costDeltaWithinLimit).toBe(false);
    expect(record.gateStatus).toBe("FAIL");
    expect(summarize(pairs(clearWin, { costUsd: 1.09 })).gateStatus).toBe("PASS");
  });

  it("fails when a with-layer cost is unknown, rather than treating it as free", () => {
    const p = pairs(clearWin);
    p[0].withLayer.costUsd = null;
    const record = summarize(p);
    expect(record.gate?.costDeltaWithinLimit).toBe(false);
    expect(record.gateStatus).toBe("FAIL");
  });

  it.each([
    ["a hook process that never finished", { hung: 1 }],
    ["a hook call slower than the limit", { slow: 1 }],
  ])("fails on %s", (_name, hookOver) => {
    const p = pairs(clearWin);
    p[3].withLayer.hooks = { ...p[3].withLayer.hooks, ...hookOver };
    const record = summarize(p);
    expect(record.metrics.hookInducedTimeouts).toBe(1);
    expect(record.gateStatus).toBe("FAIL");
  });

  it("fails when only the with-layer arm hit the wall-clock timeout", () => {
    const p = pairs(clearWin);
    p[0].withLayer.timedOut = true;
    expect(summarize(p).gateStatus).toBe("FAIL");
  });

  it("does not pass with fewer than 10 PRs, however large the lift", () => {
    const record = summarize(pairs(Array.from({ length: 9 }, (): [number, number] => [0, 4])));
    expect(record.metrics.ci95[0]).toBeGreaterThan(0);
    expect(record.gate?.enoughPrs).toBe(false);
    expect(record.gateStatus).not.toBe("PASS");
  });

  it("does not pass on zero PRs", () => {
    expect(summarize([]).gateStatus).not.toBe("PASS");
  });
});

describe("Phase 2 replay gate, integrity", () => {
  it("does not count passing the new cases by breaking existing hidden cases as a win", () => {
    const record = summarize(pairs(clearWin, { p2pRegressions: 5 }));
    expect(record.metrics.p2pRegressionsWithLayer).toBe(50);
    expect(record.metrics.hiddenTestPassWithLayer).toBe(0);
    expect(record.gateStatus).not.toBe("PASS");
  });

  const withExcluded = (excluded: Array<{ prNumber: number; baseline: string | null; withLayer: string | null }>) =>
    summarizeReplay(pairs(clearWin), { agentName: "test", commit: "abc", maxCostDeltaPct: 10, excluded });

  it.each([
    ["only the with-layer arm", { prNumber: 99, baseline: null, withLayer: "hook crashed" }],
    ["only the baseline arm", { prNumber: 99, baseline: "git failed", withLayer: null }],
  ])("fails when a PR was dropped because %s errored", (_name, excluded) => {
    const record = withExcluded([excluded]);
    expect(record.gate?.noOneSidedExclusions).toBe(false);
    expect(record.metrics.excludedPrs).toBe(1);
    expect(record.gateStatus).toBe("FAIL");
  });

  it("still passes when a PR was dropped because both arms hit the same harness error", () => {
    const record = withExcluded([{ prNumber: 99, baseline: "install failed", withLayer: "install failed" }]);
    expect(record.metrics.excludedPrs).toBe(1);
    expect(record.gateStatus).toBe("PASS");
  });
});

describe("hook audit log", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("counts a started hook with no end as hung and a slow one as slow", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-hooklog-"));
    dirs.push(dir);
    const log = path.join(dir, "hooks.jsonl");
    fs.writeFileSync(
      log,
      [
        { event: "session-start", phase: "start" },
        { event: "session-start", phase: "end", ms: 30, always: true },
        { event: "pre-tool", phase: "start" },
        { event: "pre-tool", phase: "end", ms: 6000, lessons: ["a", "b"] },
        { event: "post-tool", phase: "start" },
        { event: "post-tool", phase: "end", ms: 12, violations: ["c1"] },
        { event: "pre-tool", phase: "start" },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );

    const stats = readHookStats(log);
    expect(stats).toMatchObject({ calls: 4, hung: 1, slow: 1, maxMs: 6000, alwaysInjected: 1, violationsBlocked: 1 });
    expect(stats.lessonsInjected.sort()).toEqual(["a", "b"]);
  });

  it("reports no calls when the baseline arm wrote no log", () => {
    expect(readHookStats(path.join(os.tmpdir(), "ctx-no-such-hook-log.jsonl")).calls).toBe(0);
  });
});

describe("paired bootstrap 95% CI", () => {
  it("matches the binomial percentiles for 8 wins in 10 pairs, in any order", () => {
    // resampled wins ~ Binomial(10, 0.8): P(X<=4)=0.006, P(X<=5)=0.033 -> 2.5th percentile 5; P(X<=9)=0.893 -> 97.5th is 10
    expect(computePairedBootstrapCI95([1, 1, 1, 1, 1, 1, 1, 1, 0, 0])).toEqual([0.5, 1]);
    expect(computePairedBootstrapCI95([0, 1, 1, 0, 1, 1, 1, 1, 1, 1])).toEqual([0.5, 1]);
  });

  it("includes zero when wins and losses are mixed", () => {
    const [lo, hi] = computePairedBootstrapCI95([1, 1, 1, -1, -1, 0, 0, 0, 0, 0]);
    expect(lo).toBeLessThan(0);
    expect(hi).toBeGreaterThan(0);
  });

  it("does not exclude zero on a single win in ten pairs", () => {
    expect(computePairedBootstrapCI95([1, 0, 0, 0, 0, 0, 0, 0, 0, 0])[0]).toBe(0);
  });

  it("collapses to the constant when every pair has the same difference", () => {
    expect(computePairedBootstrapCI95(Array(12).fill(0.25))).toEqual([0.25, 0.25]);
  });

  it("is deterministic", () => {
    const diffs = [0.5, -0.25, 1, 0, 0.75, 0, 0.25, 1, -0.5, 0, 0.5];
    expect(computePairedBootstrapCI95(diffs)).toEqual(computePairedBootstrapCI95(diffs));
  });
});
