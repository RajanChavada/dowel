import fs from "node:fs";
import path from "node:path";
import { ContextConfig, getContextDir } from "../core/config.js";
import { loadAllChecks } from "../engine/check-generator.js";
import { minedH2Window, runHistoricalBacktest } from "./backtest.js";
import { loadSplit } from "./harness.js";
import {
  AgentTaskRunner,
  claudeCliReplayRunner,
  loadReplayTasks,
  PairedReplayResult,
  runHeldOutPrReplay,
} from "./replay.js";
import { ReplayRunRecord } from "../core/schemas.js";

export interface ImprovementIterationReport {
  iteration: number;
  startedAt: string;
  finishedAt: string;
  stageABacktest: {
    promotedChecks: string[];
    rejectedChecks: string[];
  };
  stageBReplay: ReplayRunRecord;
  pairs: PairedReplayResult[];
  notes: string[];
}

export interface ContinuousImprovementResult {
  repo: string;
  model: string;
  iterationsCompleted: number;
  /** Gate status of every iteration, in order. No "best of": repeated looks at the same held-out set are not independent evidence. */
  gateStatuses: Array<ReplayRunRecord["gateStatus"]>;
  history: ImprovementIterationReport[];
}

/**
 * Stage A + Stage B over a fixed split, repeated `iterations` times:
 * 1. Gates all .context/checks/ via the Stage A ($0 LLM) backtest over the split's H2 window.
 * 2. Runs the paired Stage B replay (baseline vs. with-layer) on the oracle-eligible H2 PRs.
 * 3. Persists per-iteration checkpoints to .context/evals/improve-history.json.
 * It never stops early on a passing gate and never reports the best iteration, since both would
 * turn noise into a pass.
 */
export async function runContinuousImprovementLoop(options: {
  repoRoot: string;
  config: ContextConfig;
  splitPath: string;
  iterations?: number;
  concurrency?: number;
  prLimit?: number;
  model?: string;
  maxTurns?: number;
  runner?: AgentTaskRunner;
  onProgress?: (msg: string) => void;
}): Promise<ContinuousImprovementResult> {
  const { repoRoot, config, splitPath } = options;
  const iterations = options.iterations ?? 1;
  const concurrency = options.concurrency ?? 4;
  const model = options.model ?? "fable";
  const runner = options.runner ?? claudeCliReplayRunner;

  const { split, harness, name } = loadSplit(splitPath);
  const tasks = loadReplayTasks(splitPath).slice(0, options.prLimit);

  const history: ImprovementIterationReport[] = [];
  const historyPath = path.join(getContextDir(repoRoot), "evals", "improve-history.json");

  for (let iter = 1; iter <= iterations; iter++) {
    const startedAt = new Date().toISOString();
    const notes: string[] = [];
    options.onProgress?.(`\n=== Iteration ${iter}/${iterations} (model=${model}, concurrency=${concurrency}) ===`);

    // 1. Stage A safety gate across all active checks
    const checks = loadAllChecks(repoRoot);
    const promotedChecks: string[] = [];
    const rejectedChecks: string[] = [];

    if (checks.length > 0) {
      const backtestRes = runHistoricalBacktest({
        repoRoot,
        history: minedH2Window(repoRoot, split),
        checks,
        trainRatio: 0,
        maxFalsePositives: config.promotion.max_false_positives_on_main,
      });
      for (const r of backtestRes.reports) {
        if (r.verdict === "PROMOTE") promotedChecks.push(r.checkId);
        if (r.verdict === "REJECT_NOISY") rejectedChecks.push(r.checkId);
      }
      notes.push(
        `Stage A gated ${checks.length} checks over ${backtestRes.evaluated} PRs (${backtestRes.skipped.length} skipped): ${promotedChecks.length} promoted, ${rejectedChecks.length} noisy.`,
      );
    }

    // 2. Parallel Stage B Replay
    const { pairs, record } = await runHeldOutPrReplay({
      repoRoot,
      config,
      harness,
      depsRoot: path.join(path.dirname(splitPath), ".deps", name),
      tasks,
      agentName: `claude-code-${model}`,
      runner,
      model,
      maxTurns: options.maxTurns,
      concurrency,
      writeScorecard: true,
      onProgress: options.onProgress,
    });

    history.push({
      iteration: iter,
      startedAt,
      finishedAt: new Date().toISOString(),
      stageABacktest: { promotedChecks, rejectedChecks },
      stageBReplay: record,
      pairs,
      notes,
    });

    fs.mkdirSync(path.dirname(historyPath), { recursive: true });
    fs.writeFileSync(historyPath, JSON.stringify(history, null, 2) + "\n", "utf8");
    options.onProgress?.(`Iteration ${iter}: gate ${record.gateStatus}.`);
  }

  return {
    repo: config.repo,
    model,
    iterationsCompleted: history.length,
    gateStatuses: history.map((h) => h.stageBReplay.gateStatus),
    history,
  };
}
