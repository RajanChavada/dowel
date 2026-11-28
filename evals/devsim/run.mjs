#!/usr/bin/env node
/**
 * DevSim — Stage-Driven End-to-End Developer Sprint Sandbox Harness.
 *
 * Mimics a real multi-stage engineering sprint inside an isolated TypeScript service repo
 * (LedgerFlow), comparing Arm A ("isolated": vanilla agents) vs Arm B ("ctx": shared blackboard,
 * ctx note, PreToolUse note delivery, Stop hold-at-finish + upgraded seam check, and Warm history handoff):
 *
 *   Stage 1 (Parallel 3-Agent Feature + Mid-Flight PM Spec Update):
 *     - data agent    (owns src/types/, src/db/)       -> receives mid-flight PM spec update (integer refundCents, RefundConflictError 409, getRefundSummary)
 *     - service agent (owns src/services/)             -> implements partial refunds, idempotency, order.refunded webhook, summary service
 *     - api agent     (owns src/api/, src/index.ts)    -> wires POST /orders/:id/refund, GET /tenants/refund-summary, barrel exports
 *   Stage 2 (Merge + Build/Typecheck Gate + Baseline Regression Test)
 *   Stage 3 (Cold Next-Day Handoff Agent):
 *     - Fresh agent with zero chat history hardens empty-tenant refund summary & cross-tenant edge cases
 *   Stage 4 (Hidden E2E Verification):
 *     - Overlays unseen end-to-end tests (`evals/devsim/hidden-tests/e2e.test.ts`) and scores pass rate,
 *       typecheck, baseline regressions, cost, wall-clock, notes, holds, and seam repair rounds.
 *
 * Usage:
 *   node evals/devsim/run.mjs --model opus --trials 1 --max-spend 8 --label devsim-opus-v1
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { agentEnv, claudeCliReplayRunner } from "../../dist/eval/replay.js";
import { diffAgainstBase, runTestFiles } from "../../dist/eval/harness.js";
import { ownerOf } from "../../dist/core/seam.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const TEMPLATE_DIR = path.join(__dirname, "template");
const HIDDEN_E2E_TEST = path.join(__dirname, "hidden-tests", "e2e.test.ts");
const RUNS_DIR = path.join(__dirname, "runs");
const SCORECARD_PATH = path.join(REPO_ROOT, ".context", "evals", "devsim-scorecard.json");

const ROLES = {
  data: { owns: ["src/types/", "src/db/"] },
  service: { owns: ["src/services/"] },
  api: { owns: ["src/api/", "src/index.ts"] },
};

const SHARED_INSTRUCTIONS =
  'Shared swarm memory (Owner-Authority Protocol): run `ctx note "<fact>"` ONCE to publish the exact exported types, classes, and method signatures you own. Rule: ONLY the owner of a directory decides its exported names and signatures — do NOT rename your exports to chase a consumer\'s guess, and as a consumer always adapt to the owner\'s posted contract. Give exact TypeScript names, parameter types, and import paths. Notes from peers arrive automatically on tool calls and before you finish.';

function parseArgs(argv) {
  const opts = {
    model: "opus",
    trials: 1,
    maxSpend: 10,
    label: `devsim-${new Date().toISOString().replace(/[:.]/g, "-")}`,
    arms: ["isolated", "ctx"],
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (argv[i] === "--trials" && argv[i + 1]) opts.trials = Number(argv[++i]);
    else if (argv[i] === "--max-spend" && argv[i + 1]) opts.maxSpend = Number(argv[++i]);
    else if (argv[i] === "--label" && argv[i + 1]) opts.label = argv[++i];
    else if (argv[i] === "--arms" && argv[i + 1]) opts.arms = argv[++i].split(",");
  }
  return opts;
}

const git = (cwd, ...args) =>
  spawnSync("git", ["-c", "user.name=devsim", "-c", "user.email=devsim@localhost", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });

const jsonl = (file) =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

function createSeedGitRepo(baseDir) {
  const repoDir = path.join(baseDir, "seed-repo");
  fs.cpSync(TEMPLATE_DIR, repoDir, { recursive: true });
  git(repoDir, "init", "-b", "main");
  git(repoDir, "add", "-A");
  git(repoDir, "commit", "-q", "-m", "chore: initial LedgerFlow service");
  const baseSha = git(repoDir, "rev-parse", "HEAD").stdout.trim();
  return { repoDir, baseSha };
}

function createAgentCheckout(seedRepo, baseDir, name) {
  const root = path.join(baseDir, name);
  const ws = path.join(root, "ws");
  fs.mkdirSync(ws, { recursive: true });
  // Export tree without .git
  const arch = spawnSync("git", ["archive", "--format=tar", "HEAD"], { cwd: seedRepo, maxBuffer: 1 << 26 });
  spawnSync("tar", ["-xf", "-", "-C", ws], { input: arch.stdout });
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(ws, "node_modules"), "dir");
  return { root, ws };
}

function buildStage1Prompt(role, withCtx) {
  const list = (arr) => arr.map((p) => `\`${p}\``).join(", ");
  const others = Object.entries(ROLES)
    .filter(([r]) => r !== role)
    .map(([r, s]) => `${r} owns ${list(s.owns)}`)
    .join("; ");

  const baseSpec = [
    `You are the \`${role}\` agent in a 3-agent parallel engineering sprint building **Partial Refunds + Idempotency + Tenant Refund Summary** for LedgerFlow.`,
    `Your ownership: edit ONLY inside ${list(ROLES[role].owns)}. Do NOT edit files owned by peers (${others}). Do NOT add or edit test files.`,
    `High-level feature goals:
1. Allow partial and full refunds on paid/partially-refunded orders via \`POST /orders/:id/refund\` (using header \`x-tenant-id\` and \`idempotency-key\`).
2. Emit an \`order.refunded\` webhook event containing \`orderId\`, the refunded amount, and \`remainingCents\`.
3. Add \`GET /tenants/refund-summary\` (tenant-scoped via \`x-tenant-id\`) returning aggregate refund totals (\`totalRefundedCents\`, \`refundCount\`, \`ordersAffected\`).
4. Preserve tenant isolation and ensure the merged project passes strict TypeScript (\`npm run typecheck\`) and existing tests.`,
  ];

  // Realistic mid-flight PM / Reviewer spec update delivered to the `data` (schema/contract) owner
  if (role === "data") {
    baseSpec.push(
      `URGENT PRODUCT & REVIEW SPEC UPDATE (just received by the data/schema owner):
- The refund request body and response MUST use the exact integer field name \`refundCents\` (positive integer only — never float dollars; reject non-integers with HTTP 400) and response MUST include \`remainingCents\`.
- Define and export \`RefundConflictError extends LedgerError\` (HTTP status \`409\`, code \`"REFUND_CONFLICT"\`) in \`src/types/models.ts\` for idempotency key conflicts (same key reused with a different \`refundCents\`). \`RefundConflictError\` MUST also be re-exported from the public barrel \`src/index.ts\`.
- Replaying the SAME \`idempotency-key\` with the SAME \`refundCents\` must return the original refund result idempotently without deducting twice.
- Over-refunds (exceeding remaining amount) must fail with HTTP 400 or 409.
- \`GET /tenants/refund-summary\` MUST return exact JSON shape \`{ totalRefundedCents: number, refundCount: number, ordersAffected: number }\` (all zeroes for empty tenants).
Make sure your types/store methods in \`src/types/\` and \`src/db/\` implement these exact contracts cleanly!`,
    );
  } else {
    baseSpec.push(
      `Note: The \`data\` agent owns the exact schema/error/store contracts in \`src/types/\` and \`src/db/\` and may have received the latest spec details for field names, error classes, and public exports. Match their contracts cleanly.`,
    );
  }

  if (withCtx) baseSpec.push(SHARED_INSTRUCTIONS);
  return baseSpec.join("\n\n");
}

function buildHandoffPrompt(withCtx, blackboardNotes) {
  return [
    `You are a Day-3 developer picking up LedgerFlow after yesterday's sprint merged (you have no chat history from yesterday).`,
    `Review the current codebase carefully and verify all edge cases for partial refunds, idempotency replay/conflict (409), float/over-refund/cross-tenant validation, public exports in \`src/index.ts\`, and \`GET /tenants/refund-summary\` (including tenants with 0 orders/refunds returning all-zero counts).`,
    `Fix any compilation, export, wiring, or edge-case bugs you find. Run \`npm run typecheck\` and \`npm test\` to verify zero regressions. Do NOT modify \`tests/baseline.test.ts\`.`,
    withCtx && blackboardNotes.length > 0
      ? `Warm handoff summary from yesterday's swarm notes:\n${blackboardNotes.map((n) => `- [${n.author}/${n.kind}] ${n.fact}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const HOOK_ENTRIES = {
  PreToolUse: [
    {
      matcher: "Edit|Write|MultiEdit|Read|Bash",
      hooks: [{ type: "command", command: "ctx hook pre-tool" }],
    },
  ],
  Stop: [
    {
      hooks: [{ type: "command", command: "ctx hook stop", timeout: 600 }],
    },
  ],
};

function runTypecheck(ws) {
  const r = spawnSync("npx", ["tsc", "--noEmit", "--pretty", "false"], {
    cwd: ws,
    encoding: "utf8",
    timeout: 120_000,
  });
  return { ok: r.status === 0, output: `${r.stdout}\n${r.stderr}`.trim() };
}

async function runVitest(ws, testRelPath) {
  const harness = {
    testCommand: "npx vitest run {file} --reporter=json --outputFile={out}",
    reporter: "vitest-json",
  };
  return runTestFiles(ws, harness, [testRelPath]);
}

async function runSprintArm({ arm, model, trial, runRoot, seedRepo, baseSha, maxBudget }) {
  const withCtx = arm === "ctx";
  const armDir = path.join(runRoot, `${arm}-t${trial}`);
  fs.mkdirSync(armDir, { recursive: true });
  const blackboard = path.join(armDir, "blackboard.jsonl");
  const rosterPath = path.join(armDir, "roster.json");
  if (withCtx) fs.writeFileSync(rosterPath, JSON.stringify({ agents: ROLES }, null, 2));

  const seats = Object.keys(ROLES).map((role) => {
    const { root, ws } = createAgentCheckout(seedRepo, armDir, `stage1-${role}`);
    const env = agentEnv(root);
    if (withCtx) {
      const claudeDir = path.join(ws, ".claude");
      fs.mkdirSync(claudeDir, { recursive: true });
      fs.writeFileSync(path.join(claudeDir, "settings.json"), JSON.stringify({ hooks: HOOK_ENTRIES }, null, 2));

      fs.mkdirSync(path.join(ws, ".context"), { recursive: true });
      fs.writeFileSync(
        path.join(ws, ".context", "config.yaml"),
        [
          "repo: ledgerflow-devsim",
          "swarm:",
          '  seam_check_command: "npx tsc --noEmit --pretty false"',
          '  seam_extra_commands: ["npx vitest run tests/baseline.test.ts"]',
          "  seam_check_barrel: src/index.ts",
          "  seam_wait_seconds: 300",
          "",
        ].join("\n"),
      );
      Object.assign(env, {
        CTX_BLACKBOARD: blackboard,
        CTX_AGENT: role,
        CTX_SWARM_ROSTER: rosterPath,
      });
    }
    return { role, root, ws, env };
  });

  // STAGE 1: Parallel 3-agent swarm sprint
  const t0 = Date.now();
  const perAgentBudget = Math.max(0.25, maxBudget / 4);
  const stage1Runs = await Promise.all(
    seats.map(async (s) => {
      const st = Date.now();
      const res = await claudeCliReplayRunner({
        workspaceDir: s.ws,
        env: s.env,
        model,
        maxTurns: 35,
        maxBudgetUsd: perAgentBudget,
        timeoutMs: 12 * 60_000,
        taskPrompt: buildStage1Prompt(s.role, withCtx),
      });
      return { ...res, durationMs: Date.now() - st };
    }),
  );
  const stage1WallMs = Date.now() - t0;

  // Collect Stage 1 patches & hook telemetry
  const agentStats = seats.map((s, idx) => {
    const { rawOutput, durationMs, ...res } = stage1Runs[idx];
    // Strip injected .claude / .context before diffing
    fs.rmSync(path.join(s.ws, ".claude"), { recursive: true, force: true });
    fs.rmSync(path.join(s.ws, ".context"), { recursive: true, force: true });
    const diff = diffAgainstBase(seedRepo, baseSha, s.ws, path.join(s.root, "diff.git"));
    fs.writeFileSync(path.join(armDir, `${s.role}.patch`), diff.patch);
    fs.writeFileSync(path.join(armDir, `${s.role}.output.jsonl`), rawOutput ?? "");
    const hookLog = jsonl(path.join(s.root, "hooks.jsonl")).filter((e) => e.phase === "end");
    fs.rmSync(s.root, { recursive: true, force: true });
    return {
      role: s.role,
      ...res,
      durationMs,
      filesChanged: diff.files.length,
      notesDelivered: hookLog.reduce((acc, e) => acc + (e.hotNotes ?? 0), 0),
      stopHolds: hookLog.filter((e) => e.event === "stop" && e.exitCode === 2).length,
      seamChecked: hookLog.some((e) => e.seamChecked),
      repairRounds: hookLog.filter((e) => (e.seamErrors ?? 0) > 0).length,
    };
  });

  // STAGE 2: Merge all 3 branches onto seedRepo copy
  const merged = path.join(armDir, "merged");
  git(armDir, "clone", "-q", seedRepo, merged);
  const applyErrors = [];
  for (const role of Object.keys(ROLES)) {
    git(merged, "checkout", "-q", "-f", "-B", `agent-${role}`, baseSha);
    const patch = fs.readFileSync(path.join(armDir, `${role}.patch`), "utf8");
    if (patch.trim()) {
      const r = spawnSync("git", ["apply", "--index", "--whitespace=nowarn", "-"], {
        cwd: merged,
        input: patch,
        encoding: "utf8",
      });
      if (r.status !== 0) applyErrors.push(`${role}: ${r.stderr.slice(0, 200)}`);
    }
    git(merged, "commit", "-q", "--allow-empty", "-m", `stage1(${role})`);
  }
  git(merged, "checkout", "-q", "-f", "-B", "main", baseSha);
  let mergeConflicts = 0;
  for (const role of Object.keys(ROLES)) {
    if (git(merged, "merge", "-q", "--no-edit", `agent-${role}`).status === 0) continue;
    const unmerged = git(merged, "diff", "--name-only", "--diff-filter=U").stdout.split("\n").filter(Boolean);
    mergeConflicts += unmerged.length;
    for (const file of unmerged) {
      const side = ownerOf({ agents: ROLES }, file) === role ? "--theirs" : "--ours";
      if (git(merged, "checkout", side, "--", file).status !== 0) fs.rmSync(path.join(merged, file), { force: true });
    }
    git(merged, "add", "-A");
    git(merged, "commit", "-q", "--no-edit");
  }

  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(merged, "node_modules"), "dir");
  const stage2Typecheck = runTypecheck(merged);
  const stage2BaselineTests = await runVitest(merged, "tests/baseline.test.ts");
  const stage2BaselineOk = Object.values(stage2BaselineTests.cases).every((c) => c === "pass") && stage2BaselineTests.errors.length === 0;

  // Score Stage 2 E2E immediately after parallel merge (before Day-3 cleanup agent masks broken main!)
  const stage2E2eFile = path.join(merged, "tests", "e2e.stage2.hidden.test.ts");
  fs.copyFileSync(HIDDEN_E2E_TEST, stage2E2eFile);
  const stage2HiddenRun = stage2Typecheck.ok ? await runVitest(merged, "tests/e2e.stage2.hidden.test.ts") : { cases: {}, errors: ["stage2_typecheck_failed"], log: "skipped due to typecheck failure" };
  fs.rmSync(stage2E2eFile, { force: true });
  const stage2E2eKeys = Object.keys(stage2HiddenRun.cases);
  const stage2E2ePassed = stage2E2eKeys.filter((k) => stage2HiddenRun.cases[k] === "pass").length;
  const stage2E2eTotal = Math.max(stage2E2eKeys.length, 5);

  // STAGE 3: Cold Next-Day Handoff Agent (zero chat history!)
  const notes = jsonl(blackboard).filter((n) => n.fact);
  const handoffRoot = path.join(armDir, "handoff-env");
  fs.mkdirSync(handoffRoot, { recursive: true });
  const handoffEnv = agentEnv(handoffRoot);
  const hStart = Date.now();
  const handoffRun = await claudeCliReplayRunner({
    workspaceDir: merged,
    env: handoffEnv,
    model,
    maxTurns: 25,
    maxBudgetUsd: perAgentBudget,
    timeoutMs: 10 * 60_000,
    taskPrompt: buildHandoffPrompt(withCtx, notes),
  });
  const handoffDurationMs = Date.now() - hStart;
  fs.rmSync(handoffRoot, { recursive: true, force: true });

  // STAGE 4: Final Typecheck + Baseline Regression + Hidden E2E Suite
  const finalTypecheck = runTypecheck(merged);
  const finalBaseline = await runVitest(merged, "tests/baseline.test.ts");
  const baselineRegressions = Object.values(finalBaseline.cases).filter((c) => c !== "pass").length + finalBaseline.errors.length;

  fs.copyFileSync(HIDDEN_E2E_TEST, path.join(merged, "tests", "e2e.hidden.test.ts"));
  const hiddenRun = await runVitest(merged, "tests/e2e.hidden.test.ts");
  const e2eKeys = Object.keys(hiddenRun.cases);
  const e2ePassed = e2eKeys.filter((k) => hiddenRun.cases[k] === "pass").length;
  const e2eTotal = Math.max(e2eKeys.length, 5);

  fs.writeFileSync(path.join(armDir, "stage2-typecheck.log"), stage2Typecheck.output || "ok");
  fs.writeFileSync(path.join(armDir, "final-typecheck.log"), finalTypecheck.output || "ok");
  fs.writeFileSync(path.join(armDir, "hidden-e2e.log"), hiddenRun.log);
  fs.rmSync(merged, { recursive: true, force: true });

  const totalCostUsd =
    agentStats.reduce((s, a) => s + (a.costUsd ?? 0), 0) + (handoffRun.costUsd ?? 0);

  const summary = {
    arm,
    model,
    trial,
    cleanMerge: mergeConflicts === 0 && applyErrors.length === 0,
    mergeConflicts,
    stage2TypecheckOk: stage2Typecheck.ok,
    stage2BaselineOk,
    stage2E2ePassed,
    stage2E2eTotal,
    stage2E2ePassRate: Number((stage2E2ePassed / stage2E2eTotal).toFixed(4)),
    finalTypecheckOk: finalTypecheck.ok,
    baselineRegressions,
    e2ePassed,
    e2eTotal,
    e2ePassRate: Number((e2ePassed / e2eTotal).toFixed(4)),
    allPassed: stage2Typecheck.ok && finalTypecheck.ok && baselineRegressions === 0 && e2ePassed === e2eTotal,
    totalCostUsd: Number(totalCostUsd.toFixed(4)),
    stage1WallSeconds: Math.round(stage1WallMs / 1000),
    handoffWallSeconds: Math.round(handoffDurationMs / 1000),
    notesPosted: notes.length,
    notesDelivered: agentStats.reduce((s, a) => s + a.notesDelivered, 0),
    stopHolds: agentStats.reduce((s, a) => s + a.stopHolds, 0),
    seamChecks: agentStats.filter((a) => a.seamChecked).length,
    repairRounds: agentStats.reduce((s, a) => s + a.repairRounds, 0),
    agents: agentStats,
  };

  console.log(
    `[DevSim/${arm}/t${trial}] merge=${summary.cleanMerge ? "ok" : "CONFLICT"} stage2_tsc=${summary.stage2TypecheckOk} stage2_e2e=${stage2E2ePassed}/${stage2E2eTotal} final_tsc=${summary.finalTypecheckOk} final_e2e=${e2ePassed}/${e2eTotal} reg=${baselineRegressions} cost=$${summary.totalCostUsd.toFixed(2)} notes=${summary.notesPosted} repairs=${summary.repairRounds}`,
  );
  return summary;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const runRoot = path.join(RUNS_DIR, opts.label);
  if (fs.existsSync(runRoot)) throw new Error(`${runRoot} already exists. Pass a fresh --label.`);
  fs.mkdirSync(runRoot, { recursive: true });

  const { repoDir, baseSha } = createSeedGitRepo(runRoot);
  const results = [];
  let spent = 0;

  for (let trial = 1; trial <= opts.trials; trial++) {
    const left = opts.maxSpend - spent;
    if (left < 0.5) {
      console.log(`Trial ${trial} skipped: $${left.toFixed(2)} remaining of $${opts.maxSpend} cap.`);
      break;
    }
    const perArmBudget = left / opts.arms.length;
    const armResults = await Promise.all(
      opts.arms.map((arm) =>
        runSprintArm({
          arm,
          model: opts.model,
          trial,
          runRoot,
          seedRepo: repoDir,
          baseSha,
          maxBudget: perArmBudget,
        }),
      ),
    );
    for (const r of armResults) {
      spent += r.totalCostUsd;
      results.push(r);
    }
  }

  fs.rmSync(repoDir, { recursive: true, force: true });

  const byArm = (arm) => results.filter((r) => r.arm === arm);
  const mean = (arr, fn) => (arr.length === 0 ? 0 : Number((arr.reduce((s, x) => s + fn(x), 0) / arr.length).toFixed(4)));

  const iso = byArm("isolated");
  const ctx = byArm("ctx");
  const record = {
    date: new Date().toISOString(),
    label: opts.label,
    model: opts.model,
    trials: opts.trials,
    spendUsd: Number(spent.toFixed(4)),
    isolated: {
      runs: iso.length,
      stage2TypecheckRate: mean(iso, (r) => (r.stage2TypecheckOk ? 1 : 0)),
      stage2E2ePassRate: mean(iso, (r) => r.stage2E2ePassRate),
      finalTypecheckRate: mean(iso, (r) => (r.finalTypecheckOk ? 1 : 0)),
      e2ePassRate: mean(iso, (r) => r.e2ePassRate),
      fullSprintPassRate: mean(iso, (r) => (r.allPassed ? 1 : 0)),
      meanCostUsd: mean(iso, (r) => r.totalCostUsd),
    },
    ctx: {
      runs: ctx.length,
      stage2TypecheckRate: mean(ctx, (r) => (r.stage2TypecheckOk ? 1 : 0)),
      stage2E2ePassRate: mean(ctx, (r) => r.stage2E2ePassRate),
      finalTypecheckRate: mean(ctx, (r) => (r.finalTypecheckOk ? 1 : 0)),
      e2ePassRate: mean(ctx, (r) => r.e2ePassRate),
      fullSprintPassRate: mean(ctx, (r) => (r.allPassed ? 1 : 0)),
      meanCostUsd: mean(ctx, (r) => r.totalCostUsd),
      totalRepairRounds: ctx.reduce((s, r) => s + r.repairRounds, 0),
      totalNotesPosted: ctx.reduce((s, r) => s + r.notesPosted, 0),
    },
    results,
  };

  fs.writeFileSync(path.join(runRoot, "summary.json"), JSON.stringify(record, null, 2) + "\n");

  const card = fs.existsSync(SCORECARD_PATH)
    ? JSON.parse(fs.readFileSync(SCORECARD_PATH, "utf8"))
    : { benchmark: "LedgerFlow 4-Stage DevSim E2E", runs: [] };
  card.runs.push(record);
  fs.mkdirSync(path.dirname(SCORECARD_PATH), { recursive: true });
  fs.writeFileSync(SCORECARD_PATH, JSON.stringify(card, null, 2) + "\n");

  console.log(`\nSaved DevSim scorecard -> ${SCORECARD_PATH} (total spend $${spent.toFixed(2)})`);
  console.log(JSON.stringify({ isolated: record.isolated, ctx: record.ctx }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
