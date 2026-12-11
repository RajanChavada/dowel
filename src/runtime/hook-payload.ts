import fs from "node:fs";
import path from "node:path";
import { patchPaths } from "../capture/codex-transcript.js";

export type AgentHost = "claude-code" | "codex" | "cursor" | "copilot" | "unknown";

/** One hook call from any host, in the shape the hook runtime reads. */
export interface NormalizedHook {
  host: AgentHost;
  /** Where `.context/` lives: CLAUDE_PROJECT_DIR | CURSOR_PROJECT_DIR | workspace_roots[0] | cwd | process.cwd(). */
  repoRoot: string;
  /** The agent's working directory for this call; `repoRoot` when the host sends none. */
  cwd: string;
  sessionId?: string;
  tool:
    | { kind: "edit"; name: string; /** Absolute. */ paths: string[] }
    | { kind: "shell"; name: string; command: string }
    | { kind: "other"; name?: string };
  transcriptPath?: string;
  /** The agent is already continuing because a Stop hook held it. */
  stopHookActive: boolean;
}

/** Claude Code, Cursor (`Write`, `StrReplace`), Codex `apply_patch`, and the runtime names in Copilot's camelCase payloads. */
export const EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "StrReplace", "apply_patch", "edit", "create"]);
export const SHELL_TOOLS: ReadonlySet<string> = new Set(["Bash", "Shell", "exec_command", "run_in_terminal", "bash", "powershell"]);

/**
 * The hook matchers `dowel init` and `dowel join` write, by hook file format. Pre-tool also sees `Read` so a swarm note
 * reaches an agent that is only reading; Stop's timeout (seconds) covers a swarm Stop waiting for peers and compiling.
 * Codex reports shell and exec calls as `Bash` and every file edit as `apply_patch`.
 */
export const HOOK_MATCHERS = {
  claude: { preTool: "Edit|Write|MultiEdit|Read|Bash", postTool: "Edit|Write|MultiEdit|Bash", stopTimeout: 900 },
  codex: { preTool: "Bash|apply_patch", postTool: "Bash|apply_patch", stopTimeout: 900 },
} as const;
const PATH_KEYS = ["file_path", "path", "notebook_path"];
const CURSOR_KEYS = ["conversation_id", "generation_id", "cursor_version", "workspace_roots"];
const COPILOT_KEYS = ["sessionId", "toolName", "toolArgs", "hookEventName", "transcriptPath", "timestamp", "stop_reason"];
export function normalizeHookPayload(raw: unknown, env: NodeJS.ProcessEnv = process.env): NormalizedHook {
  const p = isRecord(raw) ? raw : {};
  const input = toolInput(p.tool_input ?? p.toolArgs ?? p.toolInput);
  const workspaceRoot = Array.isArray(p.workspace_roots) ? text(p.workspace_roots[0]) : undefined;
  const repoRoot = realPath(path.resolve(env.CLAUDE_PROJECT_DIR || env.CURSOR_PROJECT_DIR || workspaceRoot || text(p.cwd) || process.cwd()));
  // Cursor sends no cwd; its Shell tool names its own working_directory
  const cwd = realPath(path.resolve(repoRoot, text(p.cwd) ?? (isRecord(input) ? text(input.working_directory) : undefined) ?? "."));
  const sessionId = text(p.session_id) ?? text(p.conversation_id) ?? text(p.sessionId);
  const transcriptPath = text(p.transcript_path) ?? text(p.transcriptPath);
  return {
    host: detectHost(p, env),
    repoRoot,
    cwd,
    ...(sessionId && { sessionId }),
    tool: classifyTool(text(p.tool_name) ?? text(p.toolName), input, cwd),
    ...(transcriptPath && { transcriptPath }),
    stopHookActive: p.stop_hook_active === true || (typeof p.loop_count === "number" && p.loop_count > 0),
  };
}

/**
 * Payload shape first, since Cursor also sets CLAUDE_PROJECT_DIR for the Claude Code hooks it runs.
 * Codex gives its hook processes no CODEX_* variable, so only its payload names it.
 */
function detectHost(p: Record<string, unknown>, env: NodeJS.ProcessEnv): AgentHost {
  if (CURSOR_KEYS.some((k) => k in p)) return "cursor";
  if (COPILOT_KEYS.some((k) => k in p)) return "copilot";
  if ("turn_id" in p || p.tool_name === "apply_patch") return "codex";
  if (env.CLAUDE_PROJECT_DIR) return "claude-code";
  if (env.CURSOR_PROJECT_DIR) return "cursor";
  return "session_id" in p || "hook_event_name" in p || "tool_name" in p ? "claude-code" : "unknown";
}

function classifyTool(name: string | undefined, input: unknown, cwd: string): NormalizedHook["tool"] {
  if (name && SHELL_TOOLS.has(name)) {
    const command = isRecord(input) ? text(input.command) ?? text(input.cmd) : text(input);
    return command ? { kind: "shell", name, command } : { kind: "other", name };
  }
  const paths = editPaths(input);
  // a payload with no tool name but a file path is an edit, as hooks have always read it
  if (name ? EDIT_TOOLS.has(name) : paths.length > 0) {
    return { kind: "edit", name: name ?? "", paths: [...new Set(paths.map((p) => realPath(path.resolve(cwd, p))))] };
  }
  return name ? { kind: "other", name } : { kind: "other" };
}

/** Codex and Copilot send an `apply_patch` body as `command`, or as the whole tool input. */
function editPaths(input: unknown): string[] {
  if (typeof input === "string") return patchPaths(input);
  if (!isRecord(input)) return [];
  return [...PATH_KEYS.flatMap((k) => text(input[k]) ?? []), ...(typeof input.command === "string" ? patchPaths(input.command) : [])];
}

/** Copilot's camelCase `toolArgs` is often a JSON-encoded string, and an `apply_patch` body a raw one. */
function toolInput(input: unknown): unknown {
  if (typeof input !== "string") return input;
  try {
    const parsed: unknown = JSON.parse(input);
    return isRecord(parsed) ? parsed : input;
  } catch {
    return input;
  }
}

/**
 * `p` with its symlinks resolved, so the same file reads the same however a host or git names it (macOS `/var` is
 * `/private/var`). A path that does not exist yet keeps its missing tail.
 */
function realPath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    const parent = path.dirname(p);
    return parent === p ? p : path.join(realPath(parent), path.basename(p));
  }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
