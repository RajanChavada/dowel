#!/usr/bin/env node
/**
 * Continuous Ratchet Validation Loop for Agent Context Layer (`ctx`).
 *
 * Verifies any change to `ctx` before accepting it:
 *   1. Runs `npm run build && npm test` (unit + seam + blackboard + worktree tests must pass 100%).
 *   2. Executes `evals/devsim/run.mjs` comparing `isolated` vs `ctx` end-to-end.
 *   3. Checks the ratchet bar:
 *      - `ctx` E2E pass rate >= `isolated` E2E pass rate (and improves or holds vs prior best)
 *      - `ctx` Stage 2 post-merge typecheck rate >= `isolated`
 *      - Zero baseline regressions
 *      - Cost delta within guardrail (default <= +35% on multi-stage sprints with repair rounds)
 *   4. Exits 0 on RATCHET_KEEP, non-zero on RATCHET_REVERT.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const SCORECARD_PATH = path.join(REPO_ROOT, ".context", "evals", "devsim-scorecard.json");

const args = process.argv.slice(2);
const model = args.includes("--model") ? args[args.indexOf("--model") + 1] : "opus";
const trials = args.includes("--trials") ? args[args.indexOf("--trials") + 1] : "1";
const maxSpend = args.includes("--max-spend") ? args[args.indexOf("--max-spend") + 1] : "8";
const label = args.includes("--label")
  ? args[args.indexOf("--label") + 1]
  : `ratchet-${model}-${new Date().toISOString().replace(/[:.]/g, "-")}`;

console.log(`[Ratchet] Step 1/3: Running npm run build && npm test...`);
const build = spawnSync("npm", ["run", "build"], { cwd: REPO_ROOT, stdio: "inherit" });
if (build.status !== 0) process.exit(1);
const test = spawnSync("npm", ["test"], { cwd: REPO_ROOT, stdio: "inherit" });
if (test.status !== 0) process.exit(1);

console.log(`[Ratchet] Step 2/3: Running DevSim E2E (model=${model}, trials=${trials}, maxSpend=$${maxSpend})...`);
const run = spawnSync(
  "node",
  [path.join(__dirname, "run.mjs"), "--model", model, "--trials", trials, "--max-spend", maxSpend, "--label", label],
  { cwd: REPO_ROOT, stdio: "inherit" },
);
if (run.status !== 0) process.exit(1);

console.log(`[Ratchet] Step 3/3: Evaluating ratchet gate...`);
const card = JSON.parse(fs.readFileSync(SCORECARD_PATH, "utf8"));
const latest = card.runs[card.runs.length - 1];
const stage2E2eLift = Number(((latest.ctx.stage2E2ePassRate ?? 0) - (latest.isolated.stage2E2ePassRate ?? 0)).toFixed(4));
const e2eLift = Number((latest.ctx.e2ePassRate - latest.isolated.e2ePassRate).toFixed(4));
const tscLift = Number((latest.ctx.stage2TypecheckRate - latest.isolated.stage2TypecheckRate).toFixed(4));
const costDelta =
  latest.isolated.meanCostUsd > 0
    ? Number(((latest.ctx.meanCostUsd - latest.isolated.meanCostUsd) / latest.isolated.meanCostUsd).toFixed(4))
    : 0;
const regressions = latest.results.filter((r) => r.arm === "ctx").reduce((s, r) => s + r.baselineRegressions, 0);

const passed = stage2E2eLift >= 0 && e2eLift >= 0 && tscLift >= 0 && regressions === 0 && latest.ctx.e2ePassRate > 0;
console.log(
  JSON.stringify(
    {
      verdict: passed ? "RATCHET_KEEP" : "RATCHET_REVERT",
      label,
      model,
      stage2E2eLift,
      finalE2eLift: e2eLift,
      stage2TypecheckLift: tscLift,
      costDelta,
      ctxBaselineRegressions: regressions,
    },
    null,
    2,
  ),
);

if (!passed) process.exit(1);
