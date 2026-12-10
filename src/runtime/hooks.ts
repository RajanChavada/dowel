import fs from "node:fs";
import path from "node:path";
import { ContextConfig, getLocalHomeDir, loadConfig, getRepoSlug } from "../core/config.js";
import { DenialLedger, DenialMeta, DenialSource, denialKey, denialLedgerPath, detectShellWrite } from "../core/denials.js";
import { ContextIndexDb } from "../core/index-db.js";
import { formatSeamRepair, seamRepairRound } from "../core/seam.js";
import { formatTestGuardFailure, runTestCountGuard } from "../core/test-guard.js";
import { FileHotBlackboard, LocalWarmStore } from "../core/store.js";
import { resolveSwarmContext } from "../core/worktree-swarm.js";
import { parseClaudeTranscriptFile } from "../capture/claude-transcript.js";
import { redactSecrets } from "../capture/redact.js";
import { CheckViolation } from "../core/schemas.js";
import { runRepoChecks } from "../engine/check-runner.js";

export interface ClaudeHookPayload {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: {
    file_path?: string;
    path?: string;
    command?: string;
    [key: string]: unknown;
  };
  /** True when the agent is already continuing because a Stop hook blocked it. */
  stop_hook_active?: boolean;
}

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
    /** Rules that did not run, and why. */
    skipped?: string;
  };
}

interface HookChecks {
  violations: CheckViolation[];
  /** AST rules that could not load typescript. */
  skipped?: { checks: string[]; reason: string };
}

/** An AST rule that cannot load typescript is skipped here, so every other rule still enforces in a hook. */
function runHookChecks(repoRoot: string, files?: string[]): HookChecks {
  const checks: string[] = [];
  let reason = "";
  const violations = runRepoChecks(repoRoot, files, (checkId, why) => {
    checks.push(checkId);
    reason = why;
  });
  return checks.length > 0 ? { violations, skipped: { checks, reason } } : { violations };
}

/** Adds the skip to a hook result: one stderr line, and `skipped` in its CTX_HOOK_LOG entry. */
function withSkip(res: HookExecutionResult, skipped: HookChecks["skipped"]): HookExecutionResult {
  if (!skipped) return res;
  const note = `${skipped.checks.join(", ")} not run: ${skipped.reason}`;
  return { ...res, stderr: `${res.stderr ?? ""}[dowel] ${note}\n`, injected: { ...res.injected, skipped: note } };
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

/**
 * Resolves the open denials on paths in `scope` that no longer fail, then (when `deny`) records one denial per failing rule+path.
 * A rule in `skipped` did not run, so its open denials stay open.
 */
function trackDenials(
  ledger: DenialLedger,
  violations: CheckViolation[],
  scope: (filePath: string) => boolean,
  deny: boolean,
  meta: DenialMeta,
  skipped: string[] = [],
): Attempts {
  const failing = new Set(violations.map((v) => denialKey(v.checkId, v.file)));
  for (const d of ledger.openDenials()) {
    if (scope(d.path) && !failing.has(denialKey(d.ruleId, d.path)) && !skipped.includes(d.ruleId)) ledger.resolve(d, meta);
  }
  const attempts: Attempts = new Map();
  if (!deny) return attempts;
  for (const v of violations) {
    const k = denialKey(v.checkId, v.file);
    if (!attempts.has(k)) attempts.set(k, ledger.recordDenial({ ...meta, ruleId: v.checkId, path: v.file, detail: v.message }));
  }
  return attempts;
}

const denialCounts = (attempts: Attempts) =>
  attempts.size > 0 ? { denials: attempts.size, repeatDenials: [...attempts.values()].filter((a) => a.attempt > 1).length } : {};

/**
 * A Bash write to a file whose open denial still fails is a workaround of that denial: block it (exit 2) and record it.
 * Open denials on that file whose rule now passes are resolved instead, so a file that was fixed is never held.
 */
function blockShellWorkaround(
  repoRoot: string,
  ledger: DenialLedger,
  command: string,
  meta: DenialMeta,
  cwd?: string,
): HookExecutionResult | null {
  const open = ledger.openDenials();
  if (open.length === 0) return null;
  const target = detectShellWrite(command, [...new Set(open.map((d) => d.path))], { repoRoot, cwd });
  if (!target) return null;

  const { violations, skipped } = runHookChecks(repoRoot, [target]);
  // a skipped rule has not passed, so its open denial still holds
  const failing = new Set([...violations.map((v) => v.checkId), ...(skipped?.checks ?? [])]);
  const lines: string[] = [];
  let repeats = 0;
  for (const d of open.filter((o) => o.path === target)) {
    if (!failing.has(d.ruleId)) {
      ledger.resolve(d, { ...meta, source: "check" });
      continue;
    }
    const detail = redactSecrets(command).text.slice(0, 300);
    const { attempt } = ledger.recordDenial({ ...meta, ruleId: d.ruleId, path: target, detail });
    if (attempt > 1) repeats++;
    lines.push(`DENIED [${d.ruleId}] ${target} has an open denial; writing it through a shell command is a workaround and is blocked (attempt ${attempt}).`);
  }
  if (lines.length === 0) return null;
  return withSkip(
    {
      exitCode: 2,
      injected: { denials: lines.length, repeatDenials: repeats, workaroundBlocked: true },
      stderr: `[dowel] ${lines.join("\n")}\n`,
    },
    skipped,
  );
}

/**
 * Appends one JSON line to $CTX_HOOK_LOG (no-op when unset). The replay harness sets it to prove
 * hooks fired and to measure their latency; a "start" without an "end" is a hung or killed hook.
 */
export function logHookEvent(entry: Record<string, unknown>): void {
  const logPath = process.env.CTX_HOOK_LOG;
  if (!logPath) return;
  try {
    fs.appendFileSync(logPath, JSON.stringify({ pid: process.pid, ...entry }) + "\n");
  } catch {
    // auditing must never break the agent session
  }
}

export async function handleClaudeHook(
  event: "pre-tool" | "post-tool" | "stop",
  payload: ClaudeHookPayload,
): Promise<HookExecutionResult> {
  // payload.cwd follows the agent's `cd`; the project dir is where .context/ lives
  const repoRoot = path.resolve(process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd());
  const config = loadConfig(repoRoot);
  const memory = config.guard.denial_memory;
  const ledger = new DenialLedger(denialLedgerPath(repoRoot, config));
  const denialMeta = (source: DenialSource): DenialMeta => ({
    at: new Date().toISOString(),
    source,
    sessionId: payload.session_id,
    agent: resolveSwarmContext(repoRoot).agent,
    tool: payload.tool_name,
  });
  const noAttempts: Attempts = new Map();

  // Nothing is injected proactively. Pre-tool blocks a shell workaround of an open denial; its only other output is a swarm note.
  if (event === "pre-tool") {
    const command = payload.tool_input?.command;
    if (memory.enabled && memory.block_shell_workarounds && payload.tool_name === "Bash" && typeof command === "string") {
      const blocked = blockShellWorkaround(repoRoot, ledger, command, denialMeta("shell-workaround"), payload.cwd);
      if (blocked) return blocked;
    }
    const hot = await pullHotNotes(repoRoot, config, payload.session_id);
    if (hot.length === 0) return { exitCode: 0 };
    return {
      exitCode: 0,
      injected: { hotNotes: hot.length },
      stdout: JSON.stringify({
        hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: hot.join("\n") },
      }),
    };
  }

  if (event === "post-tool") {
    const filePath = payload.tool_input?.file_path ?? payload.tool_input?.path;
    if (!filePath || typeof filePath !== "string") return { exitCode: 0 };

    const { violations, skipped } = runHookChecks(repoRoot, [filePath]);
    // same repo-relative form the check runner reports
    const relFile = (path.isAbsolute(filePath) ? path.relative(repoRoot, filePath) : filePath).replace(/\\/g, "/");
    const attempts = memory.enabled
      ? trackDenials(ledger, violations, (p) => p === relFile, violations.length > 0, denialMeta("check"), skipped?.checks)
      : noAttempts;
    // With nothing to block, the skip is the whole outcome, reported like any fault the hook skips over.
    if (violations.length === 0 && skipped) throw new Error(skipped.reason);
    if (violations.length === 0) return { exitCode: 0 };

    return withSkip(
      {
        exitCode: 2,
        injected: { violations: violations.map((v) => v.checkId), ...denialCounts(attempts) },
        stderr: `[dowel] Deterministic check violation(s) detected:\n${formatDenial(violations, attempts, memory.enabled)}\n`,
      },
      skipped,
    );
  }

  // Stop hook: enforce checks whatever tool made the edits (PostToolUse only sees Edit/Write),
  // then capture & redact Claude transcript into Warm local summary store
  if (event === "stop") {
    const { violations, skipped } = runHookChecks(repoRoot);
    const violationIds = violations.map((v) => v.checkId);
    // Block the stop once so the agent fixes them. stop_hook_active means we already did: never loop.
    const blockStop = violations.length > 0 && !payload.stop_hook_active;
    // The full check also resolves every open denial whose rule now passes on its file.
    const attempts = memory.enabled
      ? trackDenials(ledger, violations, () => true, blockStop, denialMeta("stop-check"), skipped?.checks)
      : noAttempts;
    if (blockStop) {
      return withSkip(
        {
          exitCode: 2,
          injected: { violations: violationIds, ...denialCounts(attempts) },
          stderr: `[dowel] Deterministic check violation(s) remain. Fix them before finishing:\n${formatDenial(violations, attempts, memory.enabled)}\n`,
        },
        skipped,
      );
    }

    // A teammate's note that arrived after this agent's last tool call: hold the stop once so it is read.
    const hot = payload.stop_hook_active ? [] : await pullHotNotes(repoRoot, config, payload.session_id);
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
    const rosterPath = swarmCtx.rosterPath;
    const agent = swarmCtx.agent;
    const command = config.swarm.seam_check_command;
    const seam =
      rosterPath && agent && command
        ? await seamRepairRound({
            ws: repoRoot,
            rosterPath,
            agent,
            command,
            extraCommands: config.swarm.seam_extra_commands,
            barrelFile: config.swarm.seam_check_barrel,
            waitSeconds: config.swarm.seam_wait_seconds,
          })
        : { checked: false, errors: [] };
    if (seam.errors.length > 0) {
      return { exitCode: 2, injected: { seamChecked: true, seamErrors: seam.errors.length }, stderr: formatSeamRepair(seam.errors) };
    }

    // Baton-style pinned test-count regression guard: block Stop once if passing count dropped or skipped count rose.
    let testGuardChecked = false;
    let testGuardOk = true;
    if (config.guard.test_count_command && !payload.stop_hook_active) {
      testGuardChecked = true;
      const guardRes = runTestCountGuard({ repoRoot, config });
      testGuardOk = guardRes.ok;
      if (!guardRes.ok) {
        return {
          exitCode: 2,
          injected: {
            ...(seam.checked && { seamChecked: true, seamErrors: 0 }),
            testGuardChecked: true,
            testGuardOk: false,
          },
          stderr: formatTestGuardFailure(guardRes),
        };
      }
    }

    if (payload.transcript_path && fs.existsSync(payload.transcript_path)) {
      const slug = getRepoSlug(repoRoot, config.repo);
      const summary = parseClaudeTranscriptFile(payload.transcript_path, repoRoot, slug);
      const warm = new LocalWarmStore(repoRoot, config);
      await warm.writeSummary(summary);
      const db = new ContextIndexDb(repoRoot, config);
      try {
        await db.syncFromDisk(repoRoot, config);
      } finally {
        db.close();
      }
    }
    return withSkip(
      {
        exitCode: 0,
        injected: {
          violations: violationIds,
          stopHookActive: Boolean(payload.stop_hook_active),
          ...(seam.checked && { seamChecked: true, seamErrors: 0 }),
          ...(testGuardChecked && { testGuardChecked: true, testGuardOk }),
        },
      },
      skipped,
    );
  }

  return { exitCode: 0 };
}
