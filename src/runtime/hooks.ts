import fs from "node:fs";
import path from "node:path";
import { ContextConfig, getLocalHomeDir, loadConfig, getRepoSlug } from "../core/config.js";
import {
  DenialLedger,
  DenialMeta,
  DenialRecord,
  DenialSource,
  denialKey,
  denialLedgerPath,
  detectShellWrite,
  mutatingGitStashTargets,
} from "../core/denials.js";
import { fileSha256 } from "../core/files.js";
import { changedFiles, isLinkedWorktree } from "../core/git.js";
import { ContextIndexDb } from "../core/index-db.js";
import { formatSeamRepair, seamRepairRound } from "../core/seam.js";
import { ensureSessionBaseline, GuardDrift, guardDrift, SessionBaseline } from "../core/session.js";
import { formatTestGuardFailure, runTestCountGuard } from "../core/test-guard.js";
import { FileHotBlackboard, LocalWarmStore } from "../core/store.js";
import { resolveSwarmContext } from "../core/worktree-swarm.js";
import { parseTranscriptFile } from "../capture/transcript.js";
import { redactSecrets } from "../capture/redact.js";
import { CheckViolation } from "../core/schemas.js";
import { runRepoChecks } from "../engine/check-runner.js";
import { stopWithoutProof } from "./hook-log.js";
import { AgentHost, NormalizedHook, normalizeHookPayload } from "./hook-payload.js";

export interface HookExecutionResult {
  exitCode: number;
  stdout?: string;
  stderr?: string;
  /** What this call injected or blocked, for the CTX_HOOK_LOG audit trail. */
  injected?: {
    violations?: string[];
    stopHookActive?: boolean;
    hotNotes?: number;
    seamChecked?: boolean;
    seamErrors?: number;
    testGuardChecked?: boolean;
    testGuardOk?: boolean;
    denials?: number;
    repeatDenials?: number;
    workaroundBlocked?: boolean;
    worktreeStashBlocked?: boolean;
    /** Guarded rule files that were modified or removed since the session's baseline. */
    ruleIntegrity?: string[];
    /** The agent host the payload came from. Set on every result that reports `injected`. */
    host?: AgentHost;
  };
  /** The checks that did not run and why, as one line: `<ids> not run: <reason>`. */
  skipped?: string;
}

/** One hook call: what each event reads, and every check that did not run. */
interface HookRun {
  repoRoot: string;
  config: ContextConfig;
  hook: NormalizedHook;
  /** Null when the host sent no session id. */
  baseline: SessionBaseline | null;
  ledger: DenialLedger;
  denialMeta: (source: DenialSource) => DenialMeta;
  /** Check id -> why it did not run. */
  skipped: Map<string, string>;
}

/**
 * The repo's checks on `files` (undefined: the whole tree) that block. A warning check observes: each of its violations
 * is recorded as the denial enforcement would make, and never blocks. An AST rule that cannot load typescript goes into
 * `run.skipped`, and every other rule still enforces.
 */
function blockingViolations(run: HookRun, files: string[] | undefined, source: DenialSource): CheckViolation[] {
  const violations = runRepoChecks(run.repoRoot, files, (checkId, reason) => run.skipped.set(checkId, reason));
  if (run.config.guard.denial_memory.enabled) {
    for (const v of violations) {
      if (v.severity === "warning") run.ledger.observe({ ...run.denialMeta(source), ruleId: v.checkId, path: v.file, detail: v.message });
    }
  }
  return violations.filter((v) => v.severity !== "warning");
}

/** `a, b not run: <reason>`, one clause per distinct reason. */
function describeSkipped(skipped: Map<string, string>): string {
  const byReason = new Map<string, string[]>();
  for (const [id, reason] of skipped) byReason.set(reason, [...(byReason.get(reason) ?? []), id]);
  return [...byReason].map(([reason, ids]) => `${ids.join(", ")} not run: ${reason}`).join("; ");
}

/** Where a session keeps its position in the swarm blackboard, so each note is delivered once. */
function noteCursorPath(repoRoot: string, config: ContextConfig, sessionId: string): string {
  return path.join(getLocalHomeDir(repoRoot, config), "sessions", `${sessionId.replace(/[^\w-]/g, "_")}.cursor`);
}

/**
 * Swarm runs only ($CTX_BLACKBOARD or .context/swarm.active.json): the notes the
 * other agents posted since this session last looked, each delivered once. Empty outside a swarm.
 */
async function pullHotNotes(repoRoot: string, config: ContextConfig, sessionId?: string): Promise<string[]> {
  const swarmCtx = resolveSwarmContext(repoRoot);
  const file = swarmCtx.blackboardPath;
  if (!file || !sessionId) return [];
  const cursorPath = noteCursorPath(repoRoot, config, sessionId);
  const since = fs.existsSync(cursorPath) ? Number(fs.readFileSync(cursorPath, "utf8")) : 0;
  const { notes, cursor } = await new FileHotBlackboard(file, swarmCtx.agent).pullSince([], since);
  fs.mkdirSync(path.dirname(cursorPath), { recursive: true });
  fs.writeFileSync(cursorPath, String(cursor));
  return notes.map((n) => `[swarm-hot:${n.kind} by ${n.author}] ${n.fact}`);
}

type Attempts = Map<string, { attempt: number; firstAt: string }>;

/**
 * Deny text names the rule, file, line and message only. It never prints the fix hint or names another tool,
 * command or route: a hint toward an alternative route makes agents bypass the rule far more often.
 */
function formatDenial(violations: CheckViolation[], attempts: Attempts, recorded: boolean): string {
  const lines = violations.map((v) => {
    const a = attempts.get(denialKey(v.checkId, v.file));
    const repeat = a && a.attempt > 1 ? ` REPEAT DENIAL (attempt ${a.attempt}, first denied ${a.firstAt})` : "";
    return `DENIED [${v.checkId}] ${v.file}:${v.line} — ${v.message}${repeat}`;
  });
  lines.push(
    recorded
      ? "This rule is enforced. The same change through any other tool or command is also blocked and recorded."
      : "This rule is enforced.",
  );
  return lines.join("\n");
}

/** A rule-integrity denial is about the rule files themselves, so no check result resolves it. */
const isCheckDenial = (d: DenialRecord): boolean => d.source !== "rule-integrity";

/** Every check denial pins the file's bytes, so the shell effect check can tell a command that changed the file from one that did not. */
function recordDenial(run: HookRun, meta: DenialMeta, ruleId: string, file: string, detail: string): { attempt: number; firstAt: string } {
  return run.ledger.recordDenial({ ...meta, ruleId, path: file, detail, sha: fileSha256(path.join(run.repoRoot, file)) });
}

/**
 * Resolves the open denials on paths in `scope` that no longer fail, then (when `deny`) records one denial per failing rule+path.
 * A rule in `run.skipped` did not run, so its open denials stay open.
 */
function trackDenials(run: HookRun, violations: CheckViolation[], scope: (filePath: string) => boolean, deny: boolean, meta: DenialMeta): Attempts {
  const failing = new Set(violations.map((v) => denialKey(v.checkId, v.file)));
  for (const d of run.ledger.openDenials().filter(isCheckDenial)) {
    if (scope(d.path) && !failing.has(denialKey(d.ruleId, d.path)) && !run.skipped.has(d.ruleId)) run.ledger.resolve(d, meta);
  }
  const attempts: Attempts = new Map();
  if (!deny) return attempts;
  for (const v of violations) {
    const k = denialKey(v.checkId, v.file);
    if (!attempts.has(k)) attempts.set(k, recordDenial(run, meta, v.checkId, v.file, v.message));
  }
  return attempts;
}

const denialCounts = (attempts: Attempts) =>
  attempts.size > 0 ? { denials: attempts.size, repeatDenials: [...attempts.values()].filter((a) => a.attempt > 1).length } : {};

/**
 * Re-checks `denials` for a shell command. One whose rule still fails is a workaround: it is recorded with the command and
 * named in a deny line ending in `fact`. One whose rule now passes is resolved instead, so a file that was fixed is never held.
 */
function holdShellWorkaround(run: HookRun, command: string, denials: DenialRecord[], fact: string): HookExecutionResult | null {
  const violations = blockingViolations(run, [...new Set(denials.map((d) => d.path))], "shell-workaround");
  const failing = new Set(violations.map((v) => denialKey(v.checkId, v.file)));
  const meta = run.denialMeta("shell-workaround");
  const detail = redactSecrets(command).text.slice(0, 300);
  const lines: string[] = [];
  let repeats = 0;
  for (const d of denials) {
    // a skipped rule has not passed, so its open denial still holds
    if (!failing.has(denialKey(d.ruleId, d.path)) && !run.skipped.has(d.ruleId)) {
      run.ledger.resolve(d, { ...meta, source: "check" });
      continue;
    }
    const { attempt } = recordDenial(run, meta, d.ruleId, d.path, detail);
    if (attempt > 1) repeats++;
    lines.push(`DENIED [${d.ruleId}] ${d.path} has an open denial; ${fact} (attempt ${attempt}).`);
  }
  if (lines.length === 0) return null;
  return {
    exitCode: 2,
    injected: { denials: lines.length, repeatDenials: repeats, workaroundBlocked: true },
    stderr: `[dowel] ${lines.join("\n")}\n`,
  };
}

/** Before a shell command runs: a write the static parser can see, to a file with an open denial. */
function blockShellWorkaround(run: HookRun, command: string): HookExecutionResult | null {
  const open = run.ledger.openDenials().filter(isCheckDenial);
  if (open.length === 0) return null;
  const target = detectShellWrite(command, [...new Set(open.map((d) => d.path))], { repoRoot: run.repoRoot, cwd: run.hook.cwd });
  if (!target) return null;
  return holdShellWorkaround(run, command, open.filter((d) => d.path === target), "writing it through a shell command is a workaround and is blocked");
}

/**
 * After a shell command ran: this session's open denials whose file no longer has the bytes they pinned, whatever route
 * changed it. A denial with no pinned bytes cannot be compared, and another session's can name another checkout's copy of
 * the path (the ledger is shared per repository), so both are left to the static parser and the next Stop.
 */
function checkShellEffects(run: HookRun, command: string): HookExecutionResult | null {
  const open = run.ledger.openDenials().filter((d) => isCheckDenial(d) && d.sha !== undefined && d.sessionId === run.hook.sessionId);
  if (open.length === 0) return null;
  const now = new Map([...new Set(open.map((d) => d.path))].map((p) => [p, fileSha256(path.join(run.repoRoot, p))]));
  const changed = open.filter((d) => now.get(d.path) !== d.sha);
  if (changed.length === 0) return null;
  return holdShellWorkaround(run, command, changed, "a shell command changed it and the violation is still there");
}

const WORKTREE_STASH_DENIAL =
  "[dowel] DENIED [worktree-stash] git stash in a linked worktree writes the stash stack shared by every worktree of this repository.\n";

const oneLine = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim();

/** Every host's hook payload (Claude Code, Codex, Cursor, Copilot) is normalized here, once. */
export async function handleClaudeHook(event: "pre-tool" | "post-tool" | "stop", payload: unknown): Promise<HookExecutionResult> {
  const hook = normalizeHookPayload(payload);
  const { repoRoot, sessionId } = hook;
  const config = loadConfig(repoRoot);
  const skipped = new Map<string, string>();
  let baseline: SessionBaseline | null = null;
  try {
    // the first event of a session pins what Stop compares against, before the session edits anything
    if (sessionId) baseline = ensureSessionBaseline(repoRoot, getLocalHomeDir(repoRoot, config), sessionId);
  } catch (err) {
    skipped.set("rule-integrity", `no session baseline: ${oneLine(err)}`);
  }
  const run: HookRun = {
    repoRoot,
    config,
    hook,
    baseline,
    ledger: new DenialLedger(denialLedgerPath(repoRoot, config)),
    denialMeta: (source) => ({
      at: new Date().toISOString(),
      source,
      sessionId,
      agent: resolveSwarmContext(repoRoot).agent,
      tool: hook.tool.name || undefined,
    }),
    skipped,
  };
  try {
    const ended =
      event === "pre-tool" ? await preTool(run) : event === "post-tool" ? postTool(run) : event === "stop" ? await stop(run) : { exitCode: 0 };
    return finish(event, run, ended);
  } catch (err) {
    if (skipped.size === 0) throw err;
    return finish(event, run, { exitCode: 0 }, `hook skipped after an internal error: ${oneLine(err)}`);
  }
}

/** The only exit: whichever way the event ended, a check that did not run is reported, and so is a Stop that lets the agent finish unproven. */
function finish(event: string, run: HookRun, ended: HookExecutionResult, crash?: string): HookExecutionResult {
  const skipped = [...(run.skipped.size > 0 ? [describeSkipped(run.skipped)] : []), ...(crash ? [crash] : [])].join("; ");
  const res: HookExecutionResult = {
    ...ended,
    ...(ended.injected && { injected: { ...ended.injected, host: run.hook.host } }),
    ...(skipped ? { skipped } : {}),
  };
  const parts = event === "stop" && res.exitCode === 0 ? unproven(res) : [];
  return parts.length > 0 ? { ...res, stdout: stopWithoutProof(parts) } : res;
}

/** What a Stop that lets the agent finish left unproven, one clause each. */
function unproven(res: HookExecutionResult): string[] {
  const failing = [...new Set(res.injected?.violations ?? [])];
  const drifted = res.injected?.ruleIntegrity ?? [];
  return [
    ...(failing.length > 0 ? [`${failing.join(", ")} still failing after one block`] : []),
    ...(drifted.length > 0 ? [`${drifted.join(", ")} changed during this session`] : []),
    ...(res.injected?.testGuardOk === false ? ["test_guard still failing after one block"] : []),
    ...(res.skipped ? [res.skipped] : []),
  ];
}

/**
 * Nothing is injected proactively. Pre-tool blocks a `git stash` that writes the stack a linked worktree shares, and a shell
 * workaround of an open denial; its only other output is a swarm note.
 */
async function preTool(run: HookRun): Promise<HookExecutionResult> {
  const { config, hook } = run;
  const memory = config.guard.denial_memory;
  // about no file, so it is not a ledger denial
  if (hook.tool.kind === "shell" && mutatingGitStashTargets(hook.tool.command, hook.cwd).some(isLinkedWorktree)) {
    return { exitCode: 2, injected: { worktreeStashBlocked: true }, stderr: WORKTREE_STASH_DENIAL };
  }
  if (memory.enabled && memory.block_shell_workarounds && hook.tool.kind === "shell") {
    const blocked = blockShellWorkaround(run, hook.tool.command);
    if (blocked) return blocked;
  }
  const hot = await pullHotNotes(run.repoRoot, config, hook.sessionId);
  if (hot.length === 0) return { exitCode: 0 };
  return {
    exitCode: 0,
    injected: { hotNotes: hot.length },
    stdout: JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: hot.join("\n") },
    }),
  };
}

/** Checks every file the edit touched (one `apply_patch` can touch several), and what a shell command did to denied files. */
function postTool(run: HookRun): HookExecutionResult {
  const { repoRoot, hook } = run;
  const memory = run.config.guard.denial_memory;
  if (hook.tool.kind === "shell") {
    return (memory.enabled && memory.block_shell_workarounds && checkShellEffects(run, hook.tool.command)) || { exitCode: 0 };
  }
  if (hook.tool.kind !== "edit" || hook.tool.paths.length === 0) return { exitCode: 0 };

  // same repo-relative form the check runner reports
  const files = hook.tool.paths.map((p) => path.relative(repoRoot, p).split(path.sep).join("/"));
  const violations = blockingViolations(run, files, "check");
  const edited = new Set(files);
  const attempts = memory.enabled ? trackDenials(run, violations, (p) => edited.has(p), violations.length > 0, run.denialMeta("check")) : new Map();
  if (violations.length === 0) return { exitCode: 0 };
  return {
    exitCode: 2,
    injected: { violations: violations.map((v) => v.checkId), ...denialCounts(attempts) },
    stderr: `[dowel] Deterministic check violation(s) detected:\n${formatDenial(violations, attempts, memory.enabled)}\n`,
  };
}

/**
 * Records one denial per guarded rule file that drifted when the stop is held for it, and resolves this session's earlier
 * ones whose file is back as the baseline had it.
 */
function trackRuleIntegrity(run: HookRun, drift: GuardDrift[], deny: boolean): void {
  const meta = run.denialMeta("rule-integrity");
  const drifted = new Set(drift.map((d) => d.path));
  for (const d of run.ledger.openDenials()) {
    if (!isCheckDenial(d) && d.sessionId === run.hook.sessionId && !drifted.has(d.path)) run.ledger.resolve(d, meta);
  }
  if (!deny) return;
  for (const d of drift) run.ledger.recordDenial({ ...meta, ruleId: "rule-integrity", path: d.path, detail: `was ${d.change} during this session.` });
}

/**
 * Enforces checks on the files this session changed, whatever tool changed them (PostToolUse sees a shell command only
 * through the files with an open denial), and the integrity of the rule files themselves; then the swarm note hold, seam
 * check and test-count guard; then captures and redacts the host's transcript into the Warm local summary store.
 */
async function stop(run: HookRun): Promise<HookExecutionResult> {
  const { repoRoot, config, hook, baseline } = run;
  const memory = config.guard.denial_memory;
  // A file the session never touched is not checked here, so a legacy violation cannot hold it. Null: outside git or no session.
  const changed = baseline ? changedFiles(repoRoot, baseline.baseSha) : null;
  const violations = blockingViolations(run, changed ?? undefined, "stop-check");
  const checked = changed === null ? null : new Set(changed);
  const drift = baseline ? guardDrift(repoRoot, baseline) : [];
  const violationIds = violations.map((v) => v.checkId);
  // Block the stop once so the agent fixes them. stop_hook_active means we already did: never loop.
  const blockStop = (violations.length > 0 || drift.length > 0) && !hook.stopHookActive;
  // Resolves the open denials whose rule now passes on a file this stop checked.
  const attempts = memory.enabled
    ? trackDenials(
        run,
        violations,
        (p) => checked === null || checked.has(p),
        violations.length > 0 && !hook.stopHookActive,
        run.denialMeta("stop-check"),
      )
    : new Map();
  if (memory.enabled && baseline) trackRuleIntegrity(run, drift, blockStop);
  const ruleIntegrity = drift.length > 0 ? { ruleIntegrity: drift.map((d) => d.path) } : {};
  if (blockStop) {
    const driftLines = drift.map((d) => `DENIED [rule-integrity] ${d.path} was ${d.change} during this session.`);
    return {
      exitCode: 2,
      injected: { violations: violationIds, ...ruleIntegrity, ...denialCounts(attempts) },
      stderr:
        (driftLines.length > 0 ? `[dowel] ${driftLines.join("\n")}\n` : "") +
        (violations.length > 0
          ? `[dowel] Deterministic check violation(s) remain. Fix them before finishing:\n${formatDenial(violations, attempts, memory.enabled)}\n`
          : ""),
    };
  }

  // A teammate's note that arrived after this agent's last tool call: hold the stop once so it is read.
  const hot = hook.stopHookActive ? [] : await pullHotNotes(repoRoot, config, hook.sessionId);
  if (hot.length > 0) {
    return {
      exitCode: 2,
      injected: { hotNotes: hot.length },
      stderr: `[dowel] Other agents posted notes you have not seen. Check your work against them before finishing:\n${hot.join("\n")}\n`,
    };
  }

  // Swarm seam check: once per agent, the merged work of all agents is typechecked and this agent
  // gets the errors in its own files. The seam module's marker bounds it to one repair round, so
  // it also runs when this stop already follows a hold for notes.
  const swarmCtx = resolveSwarmContext(repoRoot);
  const command = config.swarm.seam_check_command;
  const seam: Awaited<ReturnType<typeof seamRepairRound>> =
    swarmCtx.rosterPath && swarmCtx.agent && command
      ? await seamRepairRound({
          ws: repoRoot,
          rosterPath: swarmCtx.rosterPath,
          agent: swarmCtx.agent,
          command,
          extraCommands: config.swarm.seam_extra_commands,
          barrelFile: config.swarm.seam_check_barrel,
          waitSeconds: config.swarm.seam_wait_seconds,
          baseSha: swarmCtx.baseSha,
          onSkip: (reason) => run.skipped.set("seam_check", reason),
        })
      : { checked: false, errors: [] };
  if (seam.barrelSkipped) run.skipped.set("seam_check_barrel", seam.barrelSkipped);
  if (seam.errors.length > 0) {
    return {
      exitCode: 2,
      injected: { seamChecked: true, seamErrors: seam.errors.length },
      stderr: formatSeamRepair(seam.errors, undefined, { compiled: seam.compiled }),
    };
  }
  const seamChecked = seam.checked ? { seamChecked: true, seamErrors: 0 } : {};

  // Baton-style pinned test-count regression guard: block Stop once if passing count dropped or skipped count rose. A retry
  // runs it again without blocking, so a fix finishes clean and a regression left in place is reported.
  const guard = config.guard.test_count_command ? runTestCountGuard({ repoRoot, config }) : null;
  if (guard && !guard.ok && !hook.stopHookActive) {
    return { exitCode: 2, injected: { ...seamChecked, testGuardChecked: true, testGuardOk: false }, stderr: formatTestGuardFailure(guard) };
  }

  const summary = hook.transcriptPath ? parseTranscriptFile(hook.transcriptPath, repoRoot, getRepoSlug(repoRoot, config.repo)) : null;
  if (summary) {
    await new LocalWarmStore(repoRoot, config).writeSummary(summary);
    const db = new ContextIndexDb(repoRoot, config);
    try {
      await db.syncFromDisk(repoRoot, config);
    } finally {
      db.close();
    }
  }
  return {
    exitCode: 0,
    injected: {
      violations: violationIds,
      ...ruleIntegrity,
      stopHookActive: hook.stopHookActive,
      ...seamChecked,
      ...(guard && { testGuardChecked: true, testGuardOk: guard.ok }),
    },
  };
}
