#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import type { MinedPr } from "../capture/github-pr.js";
import type { HotBlackboardNote } from "../core/store.js";
import type { ReplayOptions } from "../eval/replay.js";
import { logHookEvent } from "../runtime/hook-log.js";
import type { ClaudeHookPayload, HookExecutionResult } from "../runtime/hooks.js";
import { VERSION } from "../version.js";

// Every command imports what it needs inside its action: hooks run on each tool call, so startup is their cost.

const program = new Command();

program
  .name("dowel")
  .description("Keep parallel coding agents aligned before they merge — seam checks, Baton test-count guards, enforced rules & shared MCP memory (alias: ctx)")
  .version(VERSION);

program
  .command("init")
  .description("Onboard a repository: scaffold .context/, wire Claude Code hooks and MCP config, build local SQLite index")
  .option("-r, --repo <path>", "Repository path", ".")
  .option("--ci", "Also create .github/workflows/dowel-gate.yml", false)
  .option("--provider <provider>", "LLM provider: none | api | claude-cli | codex-cli", "none")
  .action(async (opts) => {
    const { initRepository } = await import("./onboarding.js");
    const rep = await initRepository(opts.repo, { withCi: opts.ci, provider: opts.provider });
    console.log(`Initialized dowel in ${rep.repoRoot}`);
    console.log(`  Detected agents : ${rep.detectedAgents.join(", ") || "none"}`);
    console.log(`  Files created   : ${rep.filesCreated.join(", ") || "(existing)"}`);
    console.log(`  Hooks & MCP     : hooks=${rep.hooksConfigured}, mcp=${rep.mcpConfigured}`);
    console.log(`  Indexed         : ${rep.indexedLessons} lessons, ${rep.indexedSummaries} summaries`);
  });

program
  .command("join")
  .description("Zero-config onboarding for teammates joining a repo that already has .context/config.yaml")
  .option("-r, --repo <path>", "Repository path", ".")
  .action(async (opts) => {
    const { joinRepository } = await import("./onboarding.js");
    const rep = await joinRepository(opts.repo);
    console.log(`Joined dowel for ${rep.repoRoot}`);
    console.log(`  Hooks & MCP wired; indexed ${rep.indexedLessons} lessons and ${rep.indexedSummaries} summaries.`);
  });

program
  .command("capture")
  .description("Read Claude Code, Codex, and Cursor disk transcripts, redact secrets locally, and write verbatim Warm summaries")
  .option("-r, --repo <path>", "Repository path", ".")
  .option("-a, --agent <agent>", "Agent source: all | claude | codex | cursor", "all")
  .option("-f, --file <transcript>", "Explicit transcript file to capture")
  .option("-n, --limit <count>", "Max transcripts per agent to ingest", "10")
  .action(async (opts) => {
    const { loadConfig, getRepoSlug } = await import("../core/config.js");
    const { ContextIndexDb } = await import("../core/index-db.js");
    const { createWarmStore } = await import("../core/store.js");
    const { discoverClaudeTranscripts, parseClaudeTranscriptFile } = await import("../capture/claude-transcript.js");
    const { discoverCodexTranscripts, parseCodexTranscriptFile } = await import("../capture/codex-transcript.js");
    const { discoverCursorTranscripts, parseCursorTranscriptFile } = await import("../capture/cursor-transcript.js");
    const repoRoot = path.resolve(opts.repo);
    const config = loadConfig(repoRoot);
    const slug = getRepoSlug(repoRoot, config.repo);
    const warm = createWarmStore(repoRoot, config);
    const limit = Number(opts.limit);

    let captured = 0;
    let redactions = 0;

    if (opts.file) {
      const f = path.resolve(opts.file);
      const summary =
        opts.agent === "codex"
          ? parseCodexTranscriptFile(f, repoRoot, slug)
          : opts.agent === "cursor"
            ? parseCursorTranscriptFile(f, repoRoot, slug)
            : parseClaudeTranscriptFile(f, repoRoot, slug);
      redactions += summary.redactionsApplied;
      await warm.writeSummary(summary);
      captured = 1;
    } else {
      const sources = opts.agent === "all" ? ["claude", "codex", "cursor"] : [opts.agent];
      for (const src of sources) {
        if (src === "claude") {
          for (const f of discoverClaudeTranscripts(repoRoot, limit)) {
            const s = parseClaudeTranscriptFile(f, repoRoot, slug);
            redactions += s.redactionsApplied;
            await warm.writeSummary(s);
            captured++;
          }
        } else if (src === "codex") {
          for (const f of discoverCodexTranscripts(repoRoot, limit)) {
            const s = parseCodexTranscriptFile(f, repoRoot, slug);
            redactions += s.redactionsApplied;
            await warm.writeSummary(s);
            captured++;
          }
        } else if (src === "cursor") {
          for (const f of discoverCursorTranscripts(repoRoot, limit)) {
            const s = parseCursorTranscriptFile(f, repoRoot, slug);
            redactions += s.redactionsApplied;
            await warm.writeSummary(s);
            captured++;
          }
        }
      }
    }

    const db = new ContextIndexDb(repoRoot, config);
    try {
      await db.syncFromDisk(repoRoot, config);
    } finally {
      db.close();
    }
    console.log(`Captured ${captured} transcript(s) (${redactions} secrets redacted locally).`);
  });

program
  .command("distill")
  .description("Distill redacted summaries & optional GitHub PR reviews into path-scoped lessons + candidate checks")
  .option("-r, --repo <path>", "Repository path", ".")
  .option("--github <owner/repo>", "Mine merged PR review comments from GitHub")
  .option("--pr-limit <count>", "Max merged PRs to mine", "25")
  .option("--merged-before <iso-date>", "Only mine PRs merged (and comments created) strictly before this date")
  .option("--promote", "Generate deterministic checks for lessons meeting recurrence threshold", false)
  .action(async (opts) => {
    const { loadConfig } = await import("../core/config.js");
    const { ContextIndexDb } = await import("../core/index-db.js");
    const { createWarmStore } = await import("../core/store.js");
    const { mineGithubPrs } = await import("../capture/github-pr.js");
    const { createLlmProvider } = await import("../llm/provider.js");
    const { runDistill } = await import("../engine/distill.js");
    const { generateCheckFromLesson, markLessonPromoted, writeDeclarativeCheck } = await import("../engine/check-generator.js");
    const { evaluateChecksOnFiles } = await import("../engine/check-runner.js");
    const repoRoot = path.resolve(opts.repo);
    const config = loadConfig(repoRoot);
    const warm = createWarmStore(repoRoot, config);
    const summaries = await warm.listSummaries(200);
    const prs = opts.github
      ? await mineGithubPrs(opts.github, { limit: Number(opts.prLimit), mergedBefore: opts.mergedBefore })
      : [];
    const llm = createLlmProvider(config);

    const res = await runDistill({ repoRoot, config, summaries, prs, llm });
    console.log(
      `Distill complete: +${res.created.length} created, ~${res.updated.length} updated, -${res.expiredPruned.length} expired, ${res.readyForEnforcement.length} ready for enforcement.`,
    );

    if (opts.promote) {
      for (const lesson of res.readyForEnforcement) {
        const check = await generateCheckFromLesson(lesson, llm);
        // A check that already fires on the current tree is debt, not a guard: never promote it.
        const headDebt = check ? evaluateChecksOnFiles(repoRoot, [check]).length : 0;
        if (check && headDebt > 0) {
          console.log(`  Skipped lesson "${lesson.id}": generated check has ${headDebt} violation(s) on the current tree.`);
        } else if (check) {
          const checkPath = writeDeclarativeCheck(repoRoot, check);
          markLessonPromoted(repoRoot, lesson, path.relative(repoRoot, checkPath));
          console.log(`  Promoted lesson "${lesson.id}" -> ${path.relative(repoRoot, checkPath)}`);
        }
      }
    }

    const db = new ContextIndexDb(repoRoot, config);
    try {
      await db.syncFromDisk(repoRoot, config);
    } finally {
      db.close();
    }
  });

program
  .command("check")
  .description("Run deterministic .context/checks/ rules (zero LLM calls)")
  .option("-r, --repo <path>", "Repository path", ".")
  .argument("[files...]", "Optional specific file paths to check")
  .action(async (files: string[], opts) => {
    const { runRepoChecks } = await import("../engine/check-runner.js");
    const repoRoot = path.resolve(opts.repo);
    const violations = runRepoChecks(repoRoot, files.length > 0 ? files : undefined);
    if (violations.length === 0) {
      console.log("PASS: 0 context check violations.");
      return;
    }
    for (const v of violations) {
      console.error(`FAIL [${v.checkId}] ${v.file}:${v.line} — ${v.message}`);
      if (v.fixHint) console.error(`  Fix: ${v.fixHint}`);
    }
    process.exitCode = 1;
  });

program
  .command("oracle")
  .description("$0 LLM: validate each H2 PR of a split as a fail-to-pass replay task and cache the result")
  .option("-r, --repo <path>", "Repository path", ".")
  .requiredOption("--split <file>", "Fixed split manifest (bench/splits/<name>.json)")
  .option("--prs <numbers>", "Comma-separated PR numbers (default: every H2 candidate)")
  .option("--force", "Re-run PRs that already have a cached result", false)
  .option("-c, --concurrency <workers>", "Parallel workers", "4")
  .action(async (opts) => {
    const { exclusionReason, runOracle } = await import("../eval/oracle.js");
    const { siblingPath } = await import("../eval/harness.js");
    const splitPath = path.resolve(opts.split);
    const oracle = await runOracle({
      repoRoot: path.resolve(opts.repo),
      splitPath,
      force: opts.force,
      prNumbers: opts.prs ? String(opts.prs).split(",").map(Number) : undefined,
      concurrency: Number(opts.concurrency),
      onProgress: (m) => console.log(m),
    });

    const all = Object.values(oracle.prs);
    const reasons = new Map<string, number[]>();
    for (const o of all) {
      const reason = exclusionReason(o);
      if (reason === null) continue;
      const key = reason.replace(/\d+/g, "N");
      reasons.set(key, [...(reasons.get(key) ?? []), o.number]);
    }
    console.log(`\nOracle: ${all.filter((o) => exclusionReason(o) === null).length} eligible of ${all.length} H2 candidates (${siblingPath(splitPath, "oracle")})`);
    for (const [reason, prs] of reasons) console.log(`  excluded ${prs.length}: ${reason} [${prs.join(", ")}]`);
  });

program
  .command("backtest")
  .description("Stage A ($0 LLM): replay .context/checks/ over held-out historical commits/PRs to measure precision & noise")
  .option("-r, --repo <path>", "Repository path", ".")
  .option("--split <file>", "Fixed split manifest: backtest exactly its H2 window (recommended)")
  .option("--github <owner/repo>", "Without --split: use GitHub PR review metadata in addition to local git commits")
  .option("-n, --limit <count>", "Without --split: max historical commits/PRs to scan", "40")
  .option("--train-ratio <ratio>", "Without --split: chronological train/holdout split ratio", "0.6")
  .option("--json", "Print one machine-readable JSON object instead of text", false)
  .action(async (opts) => {
    const { loadConfig } = await import("../core/config.js");
    const { mineGithubPrs, mineLocalGitCommits } = await import("../capture/github-pr.js");
    const { loadAllChecks } = await import("../engine/check-generator.js");
    const { minedH2Window, minedPrsFromSplit, runHistoricalBacktest } = await import("../eval/backtest.js");
    const { loadSplitManifest } = await import("../eval/harness.js");
    const repoRoot = path.resolve(opts.repo);
    const config = loadConfig(repoRoot);
    const checks = loadAllChecks(repoRoot);
    if (checks.length === 0) {
      // nothing to evaluate is a failure, not a pass
      if (opts.json) console.log(JSON.stringify({ ok: false, error: "no checks in .context/checks/", evaluated: 0, skipped: 0, checks: [] }));
      else console.error("No checks found in .context/checks/. Add or promote a check first.");
      process.exitCode = 1;
      return;
    }

    let history: MinedPr[];
    let trainRatio = Number(opts.trainRatio);
    if (opts.split) {
      // the whole H2 window: every first-parent commit after h1HeadSha, not only the manifest PRs
      const split = loadSplitManifest(path.resolve(opts.split));
      history = split.h1HeadSha ? minedH2Window(repoRoot, split) : minedPrsFromSplit(repoRoot, split);
      trainRatio = 0;
    } else {
      history = opts.github
        ? await mineGithubPrs(opts.github, { limit: Number(opts.limit) })
        : mineLocalGitCommits(repoRoot, Number(opts.limit));
    }

    let summary: ReturnType<typeof runHistoricalBacktest>;
    try {
      summary = runHistoricalBacktest({
        repoRoot,
        history,
        checks,
        trainRatio,
        maxFalsePositives: config.promotion.max_false_positives_on_main,
      });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      if (opts.json) console.log(JSON.stringify({ ok: false, error, evaluated: 0, skipped: history.length, checks: [] }));
      else console.error(error);
      process.exitCode = 1;
      return;
    }

    if (opts.json) {
      const tracesWith = (r: (typeof summary.reports)[number], prefix: string) =>
        r.traces.filter((t) => t.classification.startsWith(prefix));
      console.log(
        JSON.stringify(
          {
            ok: true,
            repo: config.repo,
            split: opts.split ?? null,
            heldOut: summary.heldOutCount,
            evaluated: summary.evaluated,
            skipped: summary.skipped.length,
            skippedPrs: summary.skipped,
            checks: summary.reports.map((r) => ({
              checkId: r.checkId,
              lessonId: r.lessonId,
              verdict: r.verdict,
              TP: r.truePositives,
              FP_introduced: r.falsePositivesOnCleanMain,
              head_debt: r.legacyDebtAtHead,
              precision: r.precision,
              evaluated: summary.evaluated,
              skipped: summary.skipped.length,
              inScopePrs: r.inScopePrs,
              tpPrs: tracesWith(r, "true_positive").map((t) => t.prNumber),
              fpPrs: tracesWith(r, "false_positive").map((t) => t.prNumber),
              // prNumber 0 = commit pushed without a PR, so commits are listed too
              tpCommits: tracesWith(r, "true_positive").map((t) => t.commitSha),
              fpCommits: tracesWith(r, "false_positive").map((t) => t.commitSha),
            })),
          },
          null,
          2,
        ),
      );
      return;
    }

    console.log(
      `Stage A Backtest (${summary.trainCutoffCount} train / ${summary.heldOutCount} held-out, ${summary.evaluated} evaluated, ${summary.skipped.length} skipped):`,
    );
    for (const s of summary.skipped) console.log(`  SKIPPED #${s.prNumber} (${s.commitSha}): ${s.reason}`);
    for (const r of summary.reports) {
      console.log(
        `  [${r.verdict}] ${r.checkId}: TP=${r.truePositives}, FP_introduced=${r.falsePositivesOnCleanMain}, head_debt=${r.legacyDebtAtHead}, precision=${r.precision === null ? "n/a (0 hits)" : `${(r.precision * 100).toFixed(1)}%`}, in_scope_prs=${r.inScopePrs}`,
      );
      const notable = r.traces.filter((t) => t.classification !== "clean_pass").slice(0, 5);
      for (const t of notable) {
        console.log(`      -> (${t.classification}) #${t.prNumber} commit ${t.commitSha}: ${t.title}`);
      }
    }
  });

program
  .command("replay")
  .description("Stage B: paired held-out PR replay (baseline vs with-layer) on the oracle-eligible H2 PRs of a split")
  .option("-r, --repo <path>", "Repository path", ".")
  .requiredOption("--split <file>", "Fixed split manifest (run `ctx oracle` on it first)")
  .option("--prs <numbers>", "Comma-separated PR numbers (default: every eligible PR)")
  .option("-n, --limit <count>", "Max eligible PRs to replay, in manifest order")
  .option("-c, --concurrency <workers>", "Parallel agent workers", "4")
  .option("-m, --model <model>", "Claude model alias or full ID (e.g. fable, sonnet, opus)", "fable")
  .option("--max-turns <count>", "Agent turn limit per run", "60")
  .option("--max-budget-usd <usd>", "Agent spend cap per run", "5")
  .option("--timeout-min <minutes>", "Wall-clock backstop per agent run", "30")
  .option("--artifacts <dir>", "Keep each run's patch, agent output, hook log and test log here (held-out content)")
  .option("--only-arm <arm>", "Diagnostic: run one arm only (baseline | with-layer), print outcomes, write no scorecard")
  .action(async (opts) => {
    const { loadConfig } = await import("../core/config.js");
    const { loadSplit } = await import("../eval/harness.js");
    const { claudeCliReplayRunner, createArmRunner, loadReplayTasks, runHeldOutPrReplay } = await import("../eval/replay.js");
    const repoRoot = path.resolve(opts.repo);
    const splitPath = path.resolve(opts.split);
    const { harness, name } = loadSplit(splitPath);
    const tasks = loadReplayTasks(splitPath, opts.prs ? String(opts.prs).split(",").map(Number) : undefined).slice(
      0,
      opts.limit ? Number(opts.limit) : undefined,
    );
    if (tasks.length === 0) throw new Error("No oracle-eligible PR matches. Nothing was replayed and no scorecard was written.");
    console.log(`Replaying ${tasks.length} oracle-eligible PR(s): ${tasks.map((t) => `#${t.number}`).join(", ")}`);

    const replayOptions: ReplayOptions = {
      repoRoot,
      config: loadConfig(repoRoot),
      harness,
      depsRoot: path.join(path.dirname(splitPath), ".deps", name),
      tasks,
      agentName: `claude-code-${opts.model}`,
      runner: claudeCliReplayRunner,
      model: opts.model,
      maxTurns: Number(opts.maxTurns),
      maxBudgetUsd: Number(opts.maxBudgetUsd),
      timeoutMs: Number(opts.timeoutMin) * 60_000,
      concurrency: Number(opts.concurrency),
      artifactsDir: opts.artifacts ? path.resolve(opts.artifacts) : undefined,
      onProgress: (m) => console.log(m),
    };

    if (opts.onlyArm) {
      if (!["baseline", "with-layer"].includes(opts.onlyArm)) throw new Error("--only-arm must be baseline or with-layer");
      const runArm = createArmRunner(replayOptions);
      for (const task of tasks) {
        // case-level results stay out of the terminal; everything else is the audit trail
        const { cases, ...outcome } = await runArm(task, opts.onlyArm === "with-layer");
        console.log(JSON.stringify({ prNumber: task.number, arm: opts.onlyArm, ...outcome }, null, 2));
      }
      return;
    }

    const { record, excluded } = await runHeldOutPrReplay(replayOptions);

    for (const e of excluded) {
      console.log(`EXCLUDED #${e.prNumber}: baseline ${e.baseline ?? "ok"} | with-layer ${e.withLayer ?? "ok"}`);
    }
    console.log(JSON.stringify(record, null, 2));
  });

program
  .command("improve")
  .description("Run Stage A + Stage B over a fixed split, with per-iteration checkpoints (no early stop, no best-of)")
  .option("-r, --repo <path>", "Repository path", ".")
  .requiredOption("--split <file>", "Fixed split manifest (run `ctx oracle` on it first)")
  .option("-i, --iterations <count>", "Iterations", "1")
  .option("-n, --limit <count>", "Max eligible PRs per iteration")
  .option("-c, --concurrency <workers>", "Parallel agent workers", "4")
  .option("-m, --model <model>", "Claude model alias or full ID", "fable")
  .action(async (opts) => {
    const { loadConfig } = await import("../core/config.js");
    const { runContinuousImprovementLoop } = await import("../eval/improve-loop.js");
    const repoRoot = path.resolve(opts.repo);
    const result = await runContinuousImprovementLoop({
      repoRoot,
      config: loadConfig(repoRoot),
      splitPath: path.resolve(opts.split),
      iterations: Number(opts.iterations),
      prLimit: opts.limit ? Number(opts.limit) : undefined,
      concurrency: Number(opts.concurrency),
      model: opts.model,
      onProgress: (m) => console.log(m),
    });

    console.log(JSON.stringify({
      repo: result.repo,
      model: result.model,
      iterationsCompleted: result.iterationsCompleted,
      gateStatuses: result.gateStatuses,
    }, null, 2));
  });

program
  .command("history")
  .description("Query Warm dated session summaries (progressive disclosure)")
  .option("-r, --repo <path>", "Repository path", ".")
  .option("-d, --depth <depth>", "index | timeline | detail", "index")
  .argument("[query]", "Search terms", "")
  .action(async (query: string, opts) => {
    const { loadConfig } = await import("../core/config.js");
    const { ContextIndexDb } = await import("../core/index-db.js");
    const repoRoot = path.resolve(opts.repo);
    const config = loadConfig(repoRoot);
    const db = new ContextIndexDb(repoRoot, config);
    try {
      const matches = db.searchHistory(query, 15);
      if (matches.length === 0) {
        console.log("No matching session summaries found.");
        return;
      }
      for (const m of matches) {
        if (opts.depth === "detail") {
          console.log(JSON.stringify(m, null, 2));
        } else if (opts.depth === "timeline") {
          console.log(`[${m.date}] ${m.id} (${m.branch ?? "-"}) — ${m.summary}`);
          console.log(`  files: ${m.touchedPaths.join(", ")}`);
        } else {
          console.log(`[${m.date}] (${m.id}) ${m.summary}`);
        }
      }
    } finally {
      db.close();
    }
  });

program
  .command("hook")
  .description("Internal entrypoint for Claude Code lifecycle hooks (reads JSON from stdin)")
  .argument("<event>", "pre-tool | post-tool | stop")
  .action(async (event: "pre-tool" | "post-tool" | "stop") => {
    logHookEvent({ event, phase: "start" });
    let res: HookExecutionResult;
    try {
      const { handleClaudeHook } = await import("../runtime/hooks.js");
      const raw = fs.readFileSync(0, "utf8").trim();
      res = await handleClaudeHook(event, raw ? (JSON.parse(raw) as ClaudeHookPayload) : {});
    } catch (err) {
      // Some hosts block every tool call on a non-zero hook exit, so a dowel fault must never stop the agent.
      const message = (err instanceof Error ? err.message : String(err)).replace(/\s*\n\s*/g, " ");
      res = { exitCode: 0, skipped: `hook skipped after an internal error: ${message}` };
    }
    if (res.stdout) process.stdout.write(res.stdout + "\n");
    if (res.stderr) process.stderr.write(res.stderr);
    if (res.skipped) process.stderr.write(`[dowel] ${res.skipped}\n`);
    process.exitCode = res.exitCode;
    // ms since process start, so node startup and module loading are part of the measured latency
    logHookEvent({
      event,
      phase: "end",
      ms: Math.round(process.uptime() * 1000),
      exitCode: res.exitCode,
      ...res.injected,
      ...(res.skipped && { skipped: res.skipped }),
    });
  });

program
  .command("note")
  .description("Swarm runs: post a note to the shared blackboard ($CTX_BLACKBOARD or active worktree swarm) for the other agents")
  .argument("<fact>", "What the other agents need to know, with exact names and units")
  .option("-k, --kind <kind>", "claim | interface_change | pitfall | handoff", "interface_change")
  .option("-r, --repo <path>", "Repository or worktree path", ".")
  .action(async (fact: string, opts) => {
    const { loadConfig } = await import("../core/config.js");
    const { FileHotBlackboard } = await import("../core/store.js");
    const { resolveSwarmContext } = await import("../core/worktree-swarm.js");
    const repoRoot = path.resolve(opts.repo);
    const swarmCtx = resolveSwarmContext(repoRoot);
    const file = swarmCtx.blackboardPath;
    if (!file) throw new Error("No active swarm found (set CTX_BLACKBOARD or run `dowel swarm join`).");
    if (!["claim", "interface_change", "pitfall", "handoff"].includes(opts.kind)) throw new Error(`Unknown kind: ${opts.kind}`);
    const ttlMs = loadConfig(repoRoot).storage.hot_blackboard.default_ttl_minutes * 60_000;
    const note = await new FileHotBlackboard(file).publish({
      swarmRun: swarmCtx.swarmId ?? path.basename(file),
      author: swarmCtx.agent ?? "unknown",
      paths: [],
      kind: opts.kind as HotBlackboardNote["kind"],
      fact,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    });
    console.log(`Posted note ${note.seq} to the other agents.`);
  });

const swarmCmd = program
  .command("swarm")
  .description("Manage live multi-worktree agent swarms sharing a blackboard and seam checks");

swarmCmd
  .command("join")
  .description("Register this worktree or plain directory into a shared swarm")
  .requiredOption("-n, --name <swarmId>", "Shared swarm name (same across participating agents)")
  .requiredOption("-a, --agent <role>", "This agent's role name (e.g. api, core, ui)")
  .requiredOption("-o, --owns <paths...>", "Owned file or directory prefixes for seam error routing")
  .option("--shared-state <dir>", "Optional shared directory for worktree-free swarms (SwarmPane, Glassmux, separate clones)")
  .option("-r, --repo <path>", "Worktree or workspace path", ".")
  .action(async (opts) => {
    const { joinWorktreeSwarm } = await import("../core/worktree-swarm.js");
    const { readRoster } = await import("../core/seam.js");
    const binding = joinWorktreeSwarm({
      repoRoot: opts.repo,
      swarmId: opts.name,
      agent: opts.agent,
      owns: opts.owns,
      sharedStateDir: opts.sharedState,
    });
    const agents = Object.keys(readRoster(binding.rosterPath).agents);
    console.log(`Joined swarm "${binding.swarmId}" as agent "${binding.agent}".`);
    console.log(`  Owns       : ${binding.owns.join(", ")}`);
    console.log(`  Agents     : ${agents.length} (${agents.join(", ")})`);
    console.log(`  Blackboard : ${binding.blackboardPath}`);
    console.log(`  Roster     : ${binding.rosterPath}`);
  });

swarmCmd
  .command("spawn")
  .description("Create a disk-light git worktree (symlinked node_modules/.venv) and auto-join the swarm")
  .argument("<agent>", "Agent role name (e.g. api, data, ui)")
  .requiredOption("-n, --name <swarmId>", "Shared swarm name")
  .requiredOption("-o, --owns <paths...>", "Owned file or directory prefixes")
  .option("-b, --branch <branch>", "Branch name (default: swarm/<name>/<agent>)")
  .option("--dir <worktreePath>", "Target directory for the new worktree")
  .option("-r, --repo <path>", "Main repository path", ".")
  .action(async (agent: string, opts) => {
    const { spawnDiskLightWorktree } = await import("../core/worktree-swarm.js");
    const res = spawnDiskLightWorktree({
      repoRoot: opts.repo,
      swarmId: opts.name,
      agent,
      owns: opts.owns,
      branch: opts.branch,
      worktreePath: opts.dir,
    });
    console.log(`Spawned disk-light worktree for "${agent}" at ${res.worktreePath} (branch ${res.branch})`);
    console.log(`  Symlinked deps : ${res.linkedDeps.join(", ") || "none"}`);
    console.log(`  Blackboard     : ${res.binding.blackboardPath}`);
  });

swarmCmd
  .command("status")
  .description("Show active worktree swarm binding, sibling git worktrees, and live notes")
  .option("-r, --repo <path>", "Worktree path", ".")
  .action(async (opts) => {
    const { discoverGitWorktrees, loadActiveSwarmBinding } = await import("../core/worktree-swarm.js");
    const repoRoot = path.resolve(opts.repo);
    const binding = loadActiveSwarmBinding(repoRoot);
    const worktrees = discoverGitWorktrees(repoRoot);
    console.log(`Git Worktrees (${worktrees.length}):`);
    for (const wt of worktrees) console.log(`  - ${wt.path} (${wt.branch ?? "detached"})`);
    if (!binding) {
      console.log("Active Swarm: none (run `dowel swarm join --name <id> --agent <role> --owns <paths...>`).");
      return;
    }
    const notes = fs.existsSync(binding.blackboardPath)
      ? fs.readFileSync(binding.blackboardPath, "utf8").split("\n").filter(Boolean)
      : [];
    console.log(`Active Swarm: ${binding.swarmId} (agent=${binding.agent}, owns=${binding.owns.join(", ")})`);
    console.log(`  Notes posted: ${notes.length}`);
  });

swarmCmd
  .command("leave")
  .description("Detach this worktree from its active swarm")
  .option("-r, --repo <path>", "Worktree path", ".")
  .action(async (opts) => {
    const { leaveWorktreeSwarm } = await import("../core/worktree-swarm.js");
    const removed = leaveWorktreeSwarm(opts.repo);
    console.log(removed ? "Left active worktree swarm." : "No active swarm binding in this worktree.");
  });

program
  .command("guard")
  .description("Baton-style pinned test-count regression guard: fails if passing tests drop or skipped tests increase")
  .option("-r, --repo <path>", "Repository path", ".")
  .option("-c, --command <cmd>", "Override pinned test command")
  .option("--update-baseline", "Force-update the saved test-count baseline after a passing run", false)
  .option("--allow-drop", "Allow passing count drops / skipped increases on this run", false)
  .action(async (opts) => {
    const { loadConfig } = await import("../core/config.js");
    const { formatTestGuardFailure, runTestCountGuard } = await import("../core/test-guard.js");
    const repoRoot = path.resolve(opts.repo);
    const config = loadConfig(repoRoot);
    const res = runTestCountGuard({
      repoRoot,
      config,
      command: opts.command,
      updateBaseline: opts.updateBaseline,
      allowDrop: opts.allowDrop,
    });
    if (!res.ok) {
      console.error(formatTestGuardFailure(res));
      process.exitCode = 1;
      return;
    }
    const c = res.counts;
    console.log(
      c
        ? `PASS (${c.runner}): ${c.passed} passed, ${c.failed} failed, ${c.skipped} skipped.`
        : `PASS: \`${res.command}\` exited 0 (no test counts parsed).`,
    );
  });

program
  .command("sync")
  .description("Sync locally-redacted Warm summaries with the configured shared team store (git_repo or s3) and rebuild index")
  .option("-r, --repo <path>", "Repository path", ".")
  .action(async (opts) => {
    const { loadConfig } = await import("../core/config.js");
    const { ContextIndexDb } = await import("../core/index-db.js");
    const { createWarmStore } = await import("../core/store.js");
    const repoRoot = path.resolve(opts.repo);
    const config = loadConfig(repoRoot);
    const warm = createWarmStore(repoRoot, config);
    const synced = warm.sync ? await warm.sync() : { pulled: 0, pushed: 0 };
    const db = new ContextIndexDb(repoRoot, config);
    let counts: { lessons: number; summaries: number };
    try {
      counts = await db.syncFromDisk(repoRoot, config);
    } finally {
      db.close();
    }
    console.log(
      `Synced (${config.storage.warm_adapter}): pulled ${synced.pulled}, pushed ${synced.pushed}; indexed ${counts.summaries} summaries & ${counts.lessons} lessons.`,
    );
  });

program
  .command("team")
  .description("Team view of committed .context/checks/, .context/lessons/, expiry, and latest ratchet score")
  .option("-r, --repo <path>", "Repository path", ".")
  .option("--markdown", "Render as GitHub-flavored Markdown (PR comment / CI summary)", false)
  .option("--html", "Render as standalone HTML report", false)
  .option("--json", "Render as JSON", false)
  .action(async (opts) => {
    const { loadConfig } = await import("../core/config.js");
    const { buildTeamReport, renderTeamReportHtml, renderTeamReportMarkdown, renderTeamReportText } = await import("../core/team-view.js");
    const repoRoot = path.resolve(opts.repo);
    const config = loadConfig(repoRoot);
    const report = buildTeamReport(repoRoot, config);
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else if (opts.markdown) console.log(renderTeamReportMarkdown(report));
    else if (opts.html) console.log(renderTeamReportHtml(report));
    else console.log(renderTeamReportText(report));
  });

program
  .command("mcp")
  .description("Start the Dowel MCP server (stdio for Claude Code/Cursor/Codex/Hermes, or --http for cloud Grok Bot)")
  .option("-r, --repo <path>", "Repository path", ".")
  .option("--http <port>", "Run lightweight HTTP JSON-RPC MCP server on this port (for Grok Bot / remote assistants)")
  .option("--host <host>", "Bind host for --http mode", "127.0.0.1")
  .option("--token <bearer>", "Bearer auth token, required with --http (or set DOWEL_MCP_TOKEN)")
  .action(async (opts) => {
    const { startMcpHttpServer, startMcpStdioServer } = await import("../runtime/mcp-server.js");
    const repoRoot = path.resolve(opts.repo);
    if (opts.http) {
      const handle = await startMcpHttpServer({
        repoRoot,
        port: Number(opts.http),
        host: opts.host,
        token: opts.token,
      });
      console.error(`[dowel] MCP HTTP bridge listening at ${handle.url} (health: http://${opts.host}:${handle.port}/health)`);
      // Keep process alive until SIGINT/SIGTERM
      await new Promise<void>((resolve) => {
        const stop = () => {
          void handle.close().finally(resolve);
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      return;
    }
    await startMcpStdioServer(repoRoot);
  });

program
  .command("status")
  .description("Show local index stats, active lessons, and checks")
  .option("-r, --repo <path>", "Repository path", ".")
  .action(async (opts) => {
    const { loadConfig } = await import("../core/config.js");
    const { ContextIndexDb } = await import("../core/index-db.js");
    const { loadAllChecks } = await import("../engine/check-generator.js");
    const repoRoot = path.resolve(opts.repo);
    const config = loadConfig(repoRoot);
    const db = new ContextIndexDb(repoRoot, config);
    try {
      await db.syncFromDisk(repoRoot, config);
      const stats = db.getStats();
      const checks = loadAllChecks(repoRoot);
      console.log(`dowel Status (${config.repo})`);
      console.log(`  Lessons   : ${stats.lessons} total (${stats.activeLessons} active, ${stats.promotedLessons} promoted)`);
      console.log(`  Checks    : ${checks.length} deterministic checks`);
      console.log(`  Summaries : ${stats.summaries} Warm episodic summaries indexed`);
      console.log(`  LLM Mode  : ${config.llm.provider}`);
    } finally {
      db.close();
    }
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(`[dowel] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
