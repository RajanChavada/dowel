import fs from "node:fs";
import path from "node:path";
import { ContextConfig, getLocalHomeDir, loadConfig, getRepoSlug } from "../core/config.js";
import { ContextIndexDb } from "../core/index-db.js";
import { formatSeamRepair, seamRepairRound } from "../core/seam.js";
import { formatTestGuardFailure, runTestCountGuard } from "../core/test-guard.js";
import { FileHotBlackboard, LocalWarmStore } from "../core/store.js";
import { resolveSwarmContext } from "../core/worktree-swarm.js";
import { parseClaudeTranscriptFile } from "../capture/claude-transcript.js";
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
  };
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

function formatViolations(violations: CheckViolation[]): string {
  return violations
    .map((v) => `FAIL [${v.checkId}] ${v.file}:${v.line} — ${v.message}` + (v.fixHint ? `\n  Fix: ${v.fixHint}` : ""))
    .join("\n");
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

  // Nothing is injected proactively. The only pre-tool output is a note another swarm agent posted.
  if (event === "pre-tool") {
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

    const violations = runRepoChecks(repoRoot, [filePath]);
    if (violations.length === 0) return { exitCode: 0 };

    return {
      exitCode: 2,
      injected: { violations: violations.map((v) => v.checkId) },
      stderr: `[context-layer] Deterministic check violation(s) detected:\n${formatViolations(violations)}\n`,
    };
  }

  // Stop hook: enforce checks whatever tool made the edits (PostToolUse only sees Edit/Write),
  // then capture & redact Claude transcript into Warm local summary store
  if (event === "stop") {
    const violations = runRepoChecks(repoRoot);
    const violationIds = violations.map((v) => v.checkId);
    // Block the stop once so the agent fixes them. stop_hook_active means we already did: never loop.
    if (violations.length > 0 && !payload.stop_hook_active) {
      return {
        exitCode: 2,
        injected: { violations: violationIds },
        stderr: `[context-layer] Deterministic check violation(s) remain. Fix them before finishing:\n${formatViolations(violations)}\n`,
      };
    }

    // A teammate's note that arrived after this agent's last tool call: hold the stop once so it is read.
    const hot = payload.stop_hook_active ? [] : await pullHotNotes(repoRoot, config, payload.session_id);
    if (hot.length > 0) {
      return {
        exitCode: 2,
        injected: { hotNotes: hot.length },
        stderr: `[context-layer] Other agents posted notes you have not seen. Check your work against them before finishing:\n${hot.join("\n")}\n`,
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
    return {
      exitCode: 0,
      injected: {
        violations: violationIds,
        stopHookActive: Boolean(payload.stop_hook_active),
        ...(seam.checked && { seamChecked: true, seamErrors: 0 }),
        ...(testGuardChecked && { testGuardChecked: true, testGuardOk }),
      },
    };
  }

  return { exitCode: 0 };
}
