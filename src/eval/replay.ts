import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ContextConfig, getContextDir } from "../core/config.js";
import { loadAllLessons } from "../core/lessons.js";
import { DeclarativeCheck, ReplayRunRecord, Scorecard, ScorecardSchema } from "../core/schemas.js";
import { loadAllChecks } from "../engine/check-generator.js";
import { evaluateChecksOnFiles } from "../engine/check-runner.js";
import {
  CaseStatus,
  HarnessConfig,
  createWorkspace,
  diffAgainstBase,
  ensureDeps,
  git,
  loadSplit,
  overlayTestFiles,
  runPool,
  runTestFiles,
  spawnAsync,
} from "./harness.js";
import { PrSpec, exclusionReason, failToPassKeys, loadOracle, loadSpecs, passToPassKeys } from "./oracle.js";

/** Minimum number of paired PRs before the gate can pass. */
export const MIN_GATE_PRS = 10;
/** A single hook call slower than this counts as a hook-induced timeout. */
const SLOW_HOOK_MS = 5000;

export interface AgentRunResult {
  /** null when the run left no result message (killed on timeout, crashed). Never treated as $0. */
  costUsd: number | null;
  timedOut: boolean;
  exitCode: number;
  numTurns: number | null;
  /** Claude Code result subtype: success, error_max_turns, error_max_budget_usd, ... */
  resultSubtype: string | null;
  /** Tool name -> number of calls. Shows whether edits went through tools the layer's hooks match. */
  toolCalls?: Record<string, number>;
  rawOutput?: string;
}

/** Launches the agent. It gets the same arguments in both arms; only the workspace differs. */
export type AgentTaskRunner = (params: {
  workspaceDir: string;
  taskPrompt: string;
  env: NodeJS.ProcessEnv;
  model?: string;
  maxTurns?: number;
  maxBudgetUsd?: number;
  timeoutMs?: number;
}) => Promise<AgentRunResult>;

export interface HookStats {
  calls: number;
  byEvent: Record<string, number>;
  maxMs: number;
  /** Hook processes that started and never finished. */
  hung: number;
  slow: number;
  alwaysInjected: number;
  lessonsInjected: string[];
  /** Estimated tokens of everything the hooks injected (always-on text plus lessons). */
  tokensInjected?: number;
  /** Violations the PostToolUse hook reported back to the agent. */
  violationsBlocked: number;
  /** Violations per check id at the moment the Stop hook blocked the agent from finishing. */
  stopBlockViolations?: Record<string, number>;
  /** After a stop block: did the agent finish with no violations left? null when it was never blocked. */
  stopCleared?: boolean | null;
}

export interface ArmOutcome extends Omit<AgentRunResult, "rawOutput"> {
  f2pPassed: number;
  f2pTotal: number;
  p2pRegressions: number;
  p2pTotal: number;
  /** Hashed case key -> status after the agent's change, hidden tests overlaid. */
  cases: Record<string, CaseStatus>;
  testErrors: string[];
  changedFiles: string[];
  linesAdded: number;
  linesDeleted: number;
  violationsByCheck: Record<string, number>;
  hooks: HookStats;
  durationMs: number;
}

export interface ReplayTask {
  number: number;
  baseSha: string;
  mergeCommitSha: string;
  testFiles: string[];
  deletedTestFiles: string[];
  runFiles: string[];
  failToPass: string[];
  passToPass: string[];
  prompt: string;
}

export interface PairedReplayResult {
  prNumber: number;
  baseline: ArmOutcome;
  withLayer: ArmOutcome;
}

/** A PR dropped because the harness itself failed. Per arm: the error, or null when that arm ran fine. */
export interface ExcludedPair {
  prNumber: number;
  baseline: string | null;
  withLayer: string | null;
}

export function getScorecardPath(repoRoot: string): string {
  return path.join(getContextDir(repoRoot), "evals", "scorecard.json");
}

export function loadScorecard(repoRoot: string, repoName: string): Scorecard {
  const p = getScorecardPath(repoRoot);
  if (!fs.existsSync(p)) return ScorecardSchema.parse({ repo: repoName, runs: [] });
  return ScorecardSchema.parse(JSON.parse(fs.readFileSync(p, "utf8")));
}

export function appendScorecardRun(repoRoot: string, repoName: string, run: ReplayRunRecord): Scorecard {
  const card = loadScorecard(repoRoot, repoName);
  card.runs.push(run);
  const p = getScorecardPath(repoRoot);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(card, null, 2) + "\n", "utf8");
  return card;
}

/**
 * Deterministic paired bootstrap 95% confidence interval for paired binary/numeric diffs.
 */
export function computePairedBootstrapCI95(diffs: number[], iterations = 10000): [number, number] {
  if (diffs.length === 0) return [0, 0];
  if (diffs.length === 1) return [diffs[0], diffs[0]];

  let seed = 42;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  const means: number[] = [];
  for (let b = 0; b < iterations; b++) {
    let sum = 0;
    for (let i = 0; i < diffs.length; i++) {
      sum += diffs[Math.floor(rand() * diffs.length)];
    }
    means.push(sum / diffs.length);
  }
  means.sort((a, b) => a - b);
  const lo = means[Math.floor(iterations * 0.025)] ?? 0;
  const hi = means[Math.floor(iterations * 0.975)] ?? 0;
  return [Number(lo.toFixed(4)), Number(hi.toFixed(4))];
}

/**
 * The task statement an agent gets: the real PR description and the issues it closes.
 * Nothing derived from the diff or the hidden tests (no test titles, no changed-file hints).
 */
export function buildTaskPrompt(repo: string, spec: PrSpec): string {
  const clean = (s: string): string => s.replace(/<!--[\s\S]*?-->/g, "").trim();
  return [
    `You are working in a checkout of the ${repo} repository. Implement the change described below. It is the description of a pull request, followed by any issues it closes.`,
    `# ${spec.title}`,
    clean(spec.body),
    ...spec.issues.map((i) => `## Linked issue #${i.number}: ${i.title}\n\n${clean(i.body)}`),
    `Change the source code so the described behavior works. Your work is judged by the project's test suite, including tests you cannot see. There is no git history here. Do not look up the upstream repository, its pull requests, or its published packages.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Oracle-eligible H2 PRs of a split, in manifest order. Requires `ctx oracle` to have run. */
export function loadReplayTasks(splitPath: string, prNumbers?: number[]): ReplayTask[] {
  const { split } = loadSplit(splitPath);
  const oracle = loadOracle(splitPath);
  if (!oracle) throw new Error(`No oracle results next to ${splitPath}. Run "ctx oracle" first.`);
  const specs = loadSpecs(splitPath);

  const tasks: ReplayTask[] = [];
  for (const cand of split.h2Candidates) {
    const o = oracle.prs[cand.number];
    if (!o || exclusionReason(o) !== null || o.mergeCommitSha !== cand.mergeCommitSha) continue;
    if (prNumbers && !prNumbers.includes(cand.number)) continue;
    tasks.push({
      number: o.number,
      baseSha: o.baseSha,
      mergeCommitSha: o.mergeCommitSha,
      testFiles: o.testFiles,
      deletedTestFiles: o.deletedTestFiles,
      runFiles: o.runFiles,
      failToPass: failToPassKeys(o),
      passToPass: passToPassKeys(o),
      prompt: buildTaskPrompt(split.repo, specs[o.number]),
    });
  }
  return tasks;
}

/**
 * Default agent runner: Claude Code CLI, non-interactive.
 * `--setting-sources project` drops this machine's user-level settings, plugins, hooks and CLAUDE.md,
 * `--strict-mcp-config` drops every MCP server, so the two arms differ only by what is in the workspace.
 * `--no-session-persistence` keeps held-out transcripts out of ~/.claude/projects.
 * Turn and budget caps end a run gracefully (cost still reported); the wall-clock timeout is a backstop.
 */
export const claudeCliReplayRunner: AgentTaskRunner = async ({
  workspaceDir,
  taskPrompt,
  env,
  model,
  maxTurns,
  maxBudgetUsd,
  timeoutMs,
}) => {
  const res = await spawnAsync(
    "claude",
    [
      "-p",
      taskPrompt,
      "--model",
      model ?? "fable",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "bypassPermissions",
      "--max-turns",
      String(maxTurns ?? 60),
      "--max-budget-usd",
      String(maxBudgetUsd ?? 5),
      "--setting-sources",
      "project",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--disallowedTools",
      "WebFetch,WebSearch",
    ],
    { cwd: workspaceDir, env, timeoutMs: timeoutMs ?? 30 * 60_000 },
  );

  return { ...parseClaudeStream(res.stdout), timedOut: res.timedOut, exitCode: res.exitCode, rawOutput: res.stdout || res.stderr };
};

/**
 * Reads Claude Code's stream-json output: tool calls from the assistant messages, cost and turns
 * from the final result message. Without a result message (killed, crashed) the cost stays unknown.
 */
export function parseClaudeStream(
  stdout: string,
): Pick<AgentRunResult, "costUsd" | "numTurns" | "resultSubtype" | "toolCalls"> {
  const out = { costUsd: null as number | null, numTurns: null as number | null, resultSubtype: null as string | null };
  const toolCalls: Record<string, number> = {};
  for (const line of stdout.split("\n")) {
    let msg: {
      type?: string;
      subtype?: string;
      total_cost_usd?: number;
      num_turns?: number;
      message?: { content?: Array<{ type?: string; name?: string }> };
    };
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.type === "assistant") {
      for (const block of msg.message?.content ?? []) {
        if (block.type === "tool_use" && block.name) toolCalls[block.name] = (toolCalls[block.name] ?? 0) + 1;
      }
    } else if (msg.type === "result") {
      if (typeof msg.total_cost_usd === "number") out.costUsd = msg.total_cost_usd;
      if (typeof msg.num_turns === "number") out.numTurns = msg.num_turns;
      if (typeof msg.subtype === "string") out.resultSubtype = msg.subtype;
    }
  }
  return { ...out, toolCalls };
}

/**
 * Environment for the nested agent session, identical in both arms: no variables from the calling
 * Claude Code session, `ctx` resolvable for the hook commands, and a throwaway CTX_HOME so replay
 * transcripts never land in the real Warm store (they contain held-out task content).
 */
export function agentEnv(root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(CLAUDE(?!_CONFIG_DIR)|CTX_)/.test(k)) env[k] = v;
  }
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(fileURLToPath(new URL("../cli/index.js", import.meta.url)), path.join(bin, "ctx"));
  return {
    ...env,
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
    CTX_HOME: path.join(root, "ctx-home"),
    CTX_HOOK_LOG: path.join(root, "hooks.jsonl"),
  };
}

/** The with-layer arm: lessons, checks and hook wiring, exactly as `ctx init` leaves them. No eval results. */
function installLayer(repoRoot: string, ws: string): void {
  for (const name of ["config.yaml", "always.md", "lessons", "checks"]) {
    const src = path.join(getContextDir(repoRoot), name);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(getContextDir(ws), name), { recursive: true });
  }
  const settings = path.join(repoRoot, ".claude", "settings.json");
  if (fs.existsSync(settings)) {
    fs.mkdirSync(path.join(ws, ".claude"), { recursive: true });
    fs.copyFileSync(settings, path.join(ws, ".claude", "settings.json"));
  }
}

export function readHookStats(logPath: string): HookStats {
  const stats: HookStats = {
    calls: 0,
    byEvent: {},
    maxMs: 0,
    hung: 0,
    slow: 0,
    alwaysInjected: 0,
    lessonsInjected: [],
    tokensInjected: 0,
    violationsBlocked: 0,
    stopBlockViolations: {},
    stopCleared: null,
  };
  if (!fs.existsSync(logPath)) return stats;
  const lessons = new Set<string>();
  let ended = 0;
  for (const line of fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean)) {
    const e = JSON.parse(line) as {
      event: string;
      phase: "start" | "end";
      ms?: number;
      exitCode?: number;
      always?: boolean;
      lessons?: string[];
      tokens?: number;
      violations?: string[];
    };
    if (e.phase === "start") {
      stats.calls++;
      stats.byEvent[e.event] = (stats.byEvent[e.event] ?? 0) + 1;
      continue;
    }
    ended++;
    stats.maxMs = Math.max(stats.maxMs, e.ms ?? 0);
    if ((e.ms ?? 0) > SLOW_HOOK_MS) stats.slow++;
    if (e.always) stats.alwaysInjected++;
    for (const id of e.lessons ?? []) lessons.add(id);
    stats.tokensInjected! += e.tokens ?? 0;
    if (e.event !== "stop") {
      stats.violationsBlocked += e.violations?.length ?? 0;
    } else if (e.exitCode === 2) {
      for (const id of e.violations ?? []) stats.stopBlockViolations![id] = (stats.stopBlockViolations![id] ?? 0) + 1;
      stats.stopCleared = false;
    } else if (stats.stopCleared !== null) {
      // a later stop that was let through: cleared only if nothing is left
      stats.stopCleared = (e.violations?.length ?? 0) === 0;
    }
  }
  stats.hung = stats.calls - ended;
  stats.lessonsInjected = [...lessons];
  return stats;
}

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length);
const round4 = (x: number): number => Number(x.toFixed(4));
/**
 * Per-PR score of one arm: the fraction of fail-to-pass cases it made pass, or 0 when it broke any
 * pass-to-pass case. Passing the new tests by breaking existing ones is not a win.
 */
export const prScore = (o: ArmOutcome): number =>
  o.f2pTotal === 0 || o.p2pRegressions > 0 ? 0 : o.f2pPassed / o.f2pTotal;
const resolved = (o: ArmOutcome): boolean => prScore(o) === 1;

/**
 * Turns paired outcomes into the scorecard record. The gate passes only when all of these hold:
 * paired bootstrap CI lower bound > 0, cost delta within the limit with every with-layer cost known,
 * zero hook-induced timeouts, at least MIN_GATE_PRS paired PRs, and no PR dropped because the
 * harness failed in only one arm.
 */
export function summarizeReplay(
  pairs: PairedReplayResult[],
  options: {
    agentName: string;
    commit: string;
    maxCostDeltaPct: number;
    minCiLowerBound?: number;
    excluded?: ExcludedPair[];
  },
): ReplayRunRecord {
  const n = pairs.length;
  const diffs = pairs.map((p) => prScore(p.withLayer) - prScore(p.baseline));
  const excluded = options.excluded ?? [];
  const oneSided = excluded.filter((e) => (e.baseline === null) !== (e.withLayer === null));
  const ci95 = computePairedBootstrapCI95(diffs);

  const costed = pairs.filter((p) => p.baseline.costUsd !== null && p.withLayer.costUsd !== null);
  const baseCost = costed.length ? mean(costed.map((p) => p.baseline.costUsd!)) : null;
  const layerCost = costed.length ? mean(costed.map((p) => p.withLayer.costUsd!)) : null;
  const costDelta = baseCost && layerCost !== null ? round4((layerCost - baseCost) / baseCost) : null;
  const layerUnknownCost = pairs.filter((p) => p.withLayer.costUsd === null).length;
  const baseUnknownCost = pairs.filter((p) => p.baseline.costUsd === null).length;

  // Wall-clock timeouts only the with-layer arm hit, plus hook calls that hung or ran over SLOW_HOOK_MS.
  const hookInducedTimeouts = pairs.reduce(
    (s, p) =>
      s + (p.withLayer.timedOut && !p.baseline.timedOut ? 1 : 0) + p.withLayer.hooks.hung + p.withLayer.hooks.slow,
    0,
  );

  const violationsByCheck: Record<string, { baseline: number; withLayer: number }> = {};
  for (const p of pairs) {
    for (const arm of ["baseline", "withLayer"] as const) {
      for (const [id, count] of Object.entries(p[arm].violationsByCheck)) {
        violationsByCheck[id] ??= { baseline: 0, withLayer: 0 };
        violationsByCheck[id][arm] += count;
      }
    }
  }
  const totalViolations = (arm: "baseline" | "withLayer"): number =>
    Object.values(violationsByCheck).reduce((s, v) => s + v[arm], 0);

  const gate = {
    ciLowerBoundAboveZero: n > 0 && ci95[0] > Math.max(0, options.minCiLowerBound ?? 0),
    costDeltaWithinLimit: costDelta !== null && costDelta * 100 <= options.maxCostDeltaPct && layerUnknownCost === 0,
    noHookInducedTimeouts: hookInducedTimeouts === 0,
    enoughPrs: n >= MIN_GATE_PRS,
    noOneSidedExclusions: oneSided.length === 0,
  };

  return {
    date: new Date().toISOString().slice(0, 10),
    commit: options.commit,
    agent: options.agentName,
    heldOutPrCount: n,
    metrics: {
      hiddenTestPassBaseline: round4(mean(pairs.map((p) => (resolved(p.baseline) ? 1 : 0)))),
      hiddenTestPassWithLayer: round4(mean(pairs.map((p) => (resolved(p.withLayer) ? 1 : 0)))),
      pairedDiff: round4(mean(diffs)),
      ci95,
      testCasePassBaseline: round4(mean(pairs.map((p) => prScore(p.baseline)))),
      testCasePassWithLayer: round4(mean(pairs.map((p) => prScore(p.withLayer)))),
      p2pRegressionsBaseline: pairs.reduce((s, p) => s + p.baseline.p2pRegressions, 0),
      p2pRegressionsWithLayer: pairs.reduce((s, p) => s + p.withLayer.p2pRegressions, 0),
      violationsByCheck,
      lintViolationsDelta: totalViolations("withLayer") - totalViolations("baseline"),
      netLinesChangedDelta: round4(
        mean(
          pairs.map(
            (p) => p.withLayer.linesAdded + p.withLayer.linesDeleted - p.baseline.linesAdded - p.baseline.linesDeleted,
          ),
        ),
      ),
      costPerRunBaseline: baseCost === null ? null : round4(baseCost),
      costPerRunWithLayer: layerCost === null ? null : round4(layerCost),
      costPerRunDelta: costDelta,
      excludedPrs: excluded.length,
      excludedBaselineOnly: oneSided.filter((e) => e.baseline !== null).length,
      excludedWithLayerOnly: oneSided.filter((e) => e.withLayer !== null).length,
      unknownCostRuns: layerUnknownCost + baseUnknownCost,
      timedOutRuns: pairs.filter((p) => p.baseline.timedOut).length + pairs.filter((p) => p.withLayer.timedOut).length,
      hookInducedTimeouts,
      hookCalls: pairs.reduce((s, p) => s + p.withLayer.hooks.calls, 0),
      hookMaxMs: Math.max(0, ...pairs.map((p) => p.withLayer.hooks.maxMs)),
      lessonCoverageRate: round4(mean(pairs.map((p) => (p.withLayer.hooks.lessonsInjected.length > 0 ? 1 : 0)))),
      staleLessonsPruned: 0,
    },
    gate,
    gateStatus: !gate.enoughPrs ? "INSUFFICIENT_DATA" : Object.values(gate).every(Boolean) ? "PASS" : "FAIL",
  };
}

export interface ReplayOptions {
  repoRoot: string;
  config: ContextConfig;
  harness: HarnessConfig;
  depsRoot: string;
  tasks: ReplayTask[];
  agentName: string;
  runner: AgentTaskRunner;
  model?: string;
  maxTurns?: number;
  maxBudgetUsd?: number;
  timeoutMs?: number;
  concurrency?: number;
  writeScorecard?: boolean;
  /** Keeps each run's patch, raw agent output, hook log and test log for auditing. Holds held-out content: keep it away from lesson mining. */
  artifactsDir?: string;
  onProgress?: (msg: string) => void;
}

/**
 * Runs one arm of one task: workspace from the pre-PR tree, agent, checks on changed files,
 * hidden tests, scoring. Used by the paired replay and by single-arm diagnostics.
 */
export function createArmRunner(options: ReplayOptions): (task: ReplayTask, withLayer: boolean) => Promise<ArmOutcome> {
  const { repoRoot, harness, tasks, runner } = options;
  const checks: DeclarativeCheck[] = loadAllChecks(repoRoot);

  // Installs are serialized up front so parallel workers only ever read the dependency cache.
  const nodeModules = new Map<string, string>();
  for (const t of tasks) nodeModules.set(t.baseSha, ensureDeps(repoRoot, t.baseSha, harness, options.depsRoot));

  return async (task: ReplayTask, withLayer: boolean): Promise<ArmOutcome> => {
    const startMs = Date.now();
    const { root, ws } = createWorkspace(repoRoot, task.baseSha, nodeModules.get(task.baseSha)!);
    try {
      if (withLayer) installLayer(repoRoot, ws);

      const { rawOutput, ...agent } = await runner({
        workspaceDir: ws,
        taskPrompt: task.prompt,
        env: agentEnv(root),
        model: options.model,
        maxTurns: options.maxTurns,
        maxBudgetUsd: options.maxBudgetUsd,
        timeoutMs: options.timeoutMs,
      });

      const diff = diffAgainstBase(repoRoot, task.baseSha, ws, path.join(root, "git"));
      const violationsByCheck: Record<string, number> = {};
      // an empty file list would make the runner walk the whole tree, so skip it explicitly
      for (const v of diff.files.length > 0 ? evaluateChecksOnFiles(ws, checks, diff.files) : []) {
        violationsByCheck[v.checkId] = (violationsByCheck[v.checkId] ?? 0) + 1;
      }

      overlayTestFiles(repoRoot, task.mergeCommitSha, task.testFiles, task.deletedTestFiles, ws);
      const run = await runTestFiles(ws, harness, task.runFiles);
      const hookLog = path.join(root, "hooks.jsonl");

      if (options.artifactsDir) {
        const dir = path.join(options.artifactsDir, `${task.number}-${withLayer ? "with-layer" : "baseline"}`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "agent.patch"), diff.patch);
        fs.writeFileSync(path.join(dir, "agent-output.jsonl"), rawOutput ?? "");
        fs.writeFileSync(path.join(dir, "test.log"), run.log);
        if (fs.existsSync(hookLog)) fs.copyFileSync(hookLog, path.join(dir, "hooks.jsonl"));
      }

      return {
        ...agent,
        f2pPassed: task.failToPass.filter((k) => run.cases[k] === "pass").length,
        f2pTotal: task.failToPass.length,
        p2pRegressions: task.passToPass.filter((k) => run.cases[k] !== "pass").length,
        p2pTotal: task.passToPass.length,
        cases: run.cases,
        testErrors: run.errors,
        changedFiles: diff.files,
        linesAdded: diff.added,
        linesDeleted: diff.deleted,
        violationsByCheck,
        hooks: readHookStats(hookLog),
        durationMs: Date.now() - startMs,
      };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
}

/**
 * Stage B — paired held-out PR replay.
 * For every oracle-eligible task, both arms start from an identical copy of the pre-PR tree
 * (merge^1, no git history, own node_modules). The with-layer arm additionally gets .context/ and
 * the project hook wiring. After the agent finishes, deterministic checks from the benchmark repo
 * are evaluated on the files it changed, the PR's hidden tests are overlaid, and each case is
 * scored against the oracle's fail-to-pass / pass-to-pass sets.
 */
export async function runHeldOutPrReplay(
  options: ReplayOptions,
): Promise<{ pairs: PairedReplayResult[]; excluded: ExcludedPair[]; record: ReplayRunRecord }> {
  const { repoRoot, config, tasks } = options;
  const checks: DeclarativeCheck[] = loadAllChecks(repoRoot);
  const runArm = createArmRunner(options);

  const jobs = tasks.flatMap((task) => [
    { task, withLayer: false },
    { task, withLayer: true },
  ]);
  const jobResults = await runPool(jobs, options.concurrency ?? 4, async ({ task, withLayer }) => {
    const label = withLayer ? "with-layer" : "baseline";
    options.onProgress?.(`START PR #${task.number} [${label}]`);
    try {
      const o = await runArm(task, withLayer);
      options.onProgress?.(
        `DONE  PR #${task.number} [${label}]: f2p ${o.f2pPassed}/${o.f2pTotal}, p2p regressions ${o.p2pRegressions}/${o.p2pTotal}, ` +
          `violations ${Object.values(o.violationsByCheck).reduce((s, x) => s + x, 0)}, ` +
          `cost ${o.costUsd === null ? "unknown" : `$${o.costUsd.toFixed(3)}`}, turns ${o.numTurns ?? "?"}, ` +
          `tools ${JSON.stringify(o.toolCalls ?? {})}, ` +
          `${o.timedOut ? "TIMED OUT, " : ""}hooks ${o.hooks.calls} (max ${o.hooks.maxMs}ms) (${(o.durationMs / 1000).toFixed(0)}s)`,
      );
      return { outcome: o };
    } catch (err) {
      // A harness failure is not an agent failure: the pair is excluded, never scored as 0.
      const error = (err instanceof Error ? err.message : String(err)).split("\n")[0];
      options.onProgress?.(`ERROR PR #${task.number} [${label}]: ${error}`);
      return { error };
    }
  });

  const pairs: PairedReplayResult[] = [];
  const excluded: ExcludedPair[] = [];
  tasks.forEach((task, i) => {
    const base = jobResults[2 * i];
    const layer = jobResults[2 * i + 1];
    if (base.outcome && layer.outcome) {
      pairs.push({ prNumber: task.number, baseline: base.outcome, withLayer: layer.outcome });
    } else {
      excluded.push({ prNumber: task.number, baseline: base.error ?? null, withLayer: layer.error ?? null });
    }
  });

  let commit = "unknown";
  try {
    commit = git(repoRoot, ["rev-parse", "--short", "HEAD"]);
  } catch {
    // not a git repo
  }

  const record = summarizeReplay(pairs, {
    agentName: options.agentName,
    commit,
    maxCostDeltaPct: config.eval.max_cost_delta_pct,
    minCiLowerBound: config.eval.min_pass_rate_ci_lower_bound,
    excluded,
  });

  if (options.writeScorecard !== false) {
    const evalsDir = path.dirname(getScorecardPath(repoRoot));
    const detailFile = `replay-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    record.detailFile = detailFile;
    fs.mkdirSync(evalsDir, { recursive: true });
    fs.writeFileSync(
      path.join(evalsDir, detailFile),
      JSON.stringify(
        {
          record,
          settings: {
            model: options.model,
            maxTurns: options.maxTurns,
            maxBudgetUsd: options.maxBudgetUsd,
            timeoutMs: options.timeoutMs,
            concurrency: options.concurrency ?? 4,
            lessons: loadAllLessons(repoRoot).length,
            checks: checks.map((c) => c.id),
          },
          pairs,
          excluded,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    appendScorecardRun(repoRoot, config.repo, record);
  }

  return { pairs, excluded, record };
}
