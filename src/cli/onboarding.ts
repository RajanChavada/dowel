import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import {
  ContextConfig,
  ContextConfigSchema,
  getConfigPath,
  getContextDir,
  loadConfig,
  saveConfig,
} from "../core/config.js";
import { ContextIndexDb } from "../core/index-db.js";
import { getAlwaysPath, getLessonsDir } from "../core/lessons.js";
import { getChecksDir } from "../engine/check-generator.js";
import { getScorecardPath } from "../eval/replay.js";
import { HOOK_MATCHERS, isRecord } from "../runtime/hook-payload.js";
import { VERSION } from "../version.js";

// Written by releases before the rename; still honoured so re-running init adds no duplicates.
const LEGACY_MCP_KEY = "context-layer";

export interface OnboardingReport {
  repoRoot: string;
  detectedAgents: string[];
  filesCreated: string[];
  hooksConfigured: boolean;
  mcpConfigured: boolean;
  indexedLessons: number;
  indexedSummaries: number;
}

function detectRepoName(repoRoot: string): string {
  try {
    const remote = execFileSync("git", ["config", "--get", "remote.origin.url"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const m = remote.match(/github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/i);
    if (m) return m[1];
  } catch {
    // fallback
  }
  return path.basename(path.resolve(repoRoot));
}

function detectInstalledAgents(): string[] {
  const detected: string[] = [];
  const home = os.homedir();
  if (fs.existsSync(path.join(home, ".claude"))) detected.push("claude-code");
  if (fs.existsSync(path.join(home, ".cursor"))) detected.push("cursor");
  if (fs.existsSync(path.join(home, ".codex"))) detected.push("codex");
  return detected;
}

function detectTestCommand(repoRoot: string): string {
  const pkgPath = path.join(repoRoot, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
      if (pkg.scripts?.test) return "npm test";
    } catch {
      // ignore
    }
  }
  if (fs.existsSync(path.join(repoRoot, "pyproject.toml"))) return "pytest";
  return "npm test";
}

/**
 * Adds each dowel hook missing from the `hooks` key of a hook file in the Claude Code format, which Codex's
 * `hooks.json` shares, and keeps every other key and entry. A dowel hook an older release wrote takes this
 * release's matcher, so an upgrade reaches tools the old matcher left out, and its Stop timeout.
 */
function mergeHooks(settingsPath: string, ctxBin: string, matchers: { preTool: string; postTool: string; stopTimeout: number }): boolean {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });

  let existing: Record<string, unknown> = {};
  if (fs.existsSync(settingsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    } catch {
      existing = {};
    }
  }

  const hooks = (existing.hooks as Record<string, unknown[]>) ?? {};
  const ensureHook = (event: string, matcher: string | undefined, command: string, timeout?: number): void => {
    const arr = Array.isArray(hooks[event]) ? [...hooks[event]] : [];
    const legacy = command.replace(`${ctxBin} `, "ctx ");
    const ours = (h: unknown): h is Record<string, unknown> =>
      isRecord(h) && typeof h.command === "string" && (h.command.includes(command) || h.command.includes(legacy));
    let entry: Record<string, unknown> | undefined;
    let handler: Record<string, unknown> | undefined;
    for (const e of arr) {
      if (!isRecord(e) || !Array.isArray(e.hooks)) continue;
      handler = e.hooks.find(ours);
      if (handler) {
        entry = e;
        break;
      }
    }
    if (!entry || !handler) {
      handler = { type: "command", command };
      entry = { hooks: [handler] };
      arr.push(entry);
    }
    if (matcher) entry.matcher = matcher;
    else delete entry.matcher;
    // a handler the pre-rename `ctx` release wrote is kept as written
    if (timeout && String(handler.command).includes(command)) handler.timeout = timeout;
    hooks[event] = arr;
  };

  ensureHook("PreToolUse", matchers.preTool, `${ctxBin} hook pre-tool`);
  ensureHook("PostToolUse", matchers.postTool, `${ctxBin} hook post-tool`);
  ensureHook("Stop", undefined, `${ctxBin} hook stop`, matchers.stopTimeout);

  existing.hooks = hooks;
  fs.writeFileSync(settingsPath, JSON.stringify(existing, null, 2) + "\n", "utf8");
  return true;
}

function mergeClaudeHooks(repoRoot: string, ctxBin: string): boolean {
  return mergeHooks(path.join(repoRoot, ".claude", "settings.json"), ctxBin, HOOK_MATCHERS.claude);
}

/**
 * Project hooks Codex loads from `.codex/hooks.json` once the user trusts them in `/hooks`. Written when Codex is
 * installed or the repo has `.codex/`. Returns the path it created, if it created one.
 */
function mergeCodexHooks(repoRoot: string, ctxBin: string, detectedAgents: string[]): string | null {
  if (!detectedAgents.includes("codex") && !fs.existsSync(path.join(repoRoot, ".codex"))) return null;
  const hooksPath = path.join(repoRoot, ".codex", "hooks.json");
  const created = !fs.existsSync(hooksPath);
  mergeHooks(hooksPath, ctxBin, HOOK_MATCHERS.codex);
  return created ? hooksPath : null;
}

function mergeMcpJson(repoRoot: string, ctxBin: string): boolean {
  const mcpPath = path.join(repoRoot, ".mcp.json");
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(mcpPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(mcpPath, "utf8")) as Record<string, unknown>;
    } catch {
      existing = {};
    }
  }
  const servers = (existing.mcpServers as Record<string, unknown>) ?? {};
  if (!servers["dowel"] && !servers[LEGACY_MCP_KEY]) {
    servers["dowel"] = {
      command: ctxBin,
      args: ["mcp", "--repo", "."],
    };
  }
  existing.mcpServers = servers;
  fs.writeFileSync(mcpPath, JSON.stringify(existing, null, 2) + "\n", "utf8");
  return true;
}

export async function initRepository(
  repoRoot: string,
  options: { withCi?: boolean; ctxBin?: string; provider?: ContextConfig["llm"]["provider"] } = {},
): Promise<OnboardingReport> {
  const absRoot = path.resolve(repoRoot);
  const ctxBin = options.ctxBin ?? "dowel";
  const filesCreated: string[] = [];

  const ctxDir = getContextDir(absRoot);
  fs.mkdirSync(getLessonsDir(absRoot), { recursive: true });
  fs.mkdirSync(getChecksDir(absRoot), { recursive: true });
  fs.mkdirSync(path.dirname(getScorecardPath(absRoot)), { recursive: true });

  const repoName = detectRepoName(absRoot);
  const configPath = getConfigPath(absRoot);
  let config: ContextConfig;

  if (!fs.existsSync(configPath)) {
    config = ContextConfigSchema.parse({
      repo: repoName,
      llm: { provider: options.provider ?? "none" },
      eval: { test_command: detectTestCommand(absRoot) },
    });
    saveConfig(absRoot, config);
    filesCreated.push(path.relative(absRoot, configPath));
  } else {
    config = loadConfig(absRoot);
  }

  const alwaysPath = getAlwaysPath(absRoot);
  if (!fs.existsSync(alwaysPath)) {
    fs.writeFileSync(
      alwaysPath,
      [
        "# Repo Invariants (Strictly Budgeted <= 400 tokens)",
        "- Deterministic checks in `.context/checks/` run automatically on file edits; fix any reported violation at the root cause.",
        "- Prefer deleting dead abstractions over adding single-use wrapper helpers.",
        "- Verify changes with targeted tests/typechecks for the files you modified rather than running slow full-repo suites unnecessarily.",
        "",
      ].join("\n"),
      "utf8",
    );
    filesCreated.push(path.relative(absRoot, alwaysPath));
  }

  const scorecardPath = getScorecardPath(absRoot);
  if (!fs.existsSync(scorecardPath)) {
    fs.writeFileSync(scorecardPath, JSON.stringify({ repo: repoName, runs: [] }, null, 2) + "\n", "utf8");
    filesCreated.push(path.relative(absRoot, scorecardPath));
  }

  if (options.withCi) {
    const wfPath = path.join(absRoot, ".github", "workflows", "dowel-gate.yml");
    if (!fs.existsSync(wfPath)) {
      fs.mkdirSync(path.dirname(wfPath), { recursive: true });
      const steps = [
        "      - uses: actions/checkout@v4",
        "      - uses: actions/setup-node@v4",
        "        with:",
        "          node-version: '24'",
        `      - run: npm install -g https://github.com/RajanChavada/dowel/releases/download/v${VERSION}/rajanc-dowel-${VERSION}.tgz`,
        "      - run: dowel check",
      ];
      if (config.guard.test_count_command) {
        steps.push("      - run: dowel guard");
      }
      fs.writeFileSync(
        wfPath,
        [
          "name: dowel gate",
          "on: [pull_request]",
          "jobs:",
          "  checks:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          ...steps,
          "",
        ].join("\n"),
        "utf8",
      );
      filesCreated.push(path.relative(absRoot, wfPath));
    }
  }

  const hooksConfigured = mergeClaudeHooks(absRoot, ctxBin);
  const mcpConfigured = mergeMcpJson(absRoot, ctxBin);

  const detectedAgents = detectInstalledAgents();
  const codexHooks = mergeCodexHooks(absRoot, ctxBin, detectedAgents);
  if (codexHooks) filesCreated.push(path.relative(absRoot, codexHooks));

  // Also wire Cursor MCP config automatically when Cursor is installed or `.cursor/` exists
  if (detectedAgents.includes("cursor") || fs.existsSync(path.join(absRoot, ".cursor"))) {
    const cursorMcpPath = path.join(absRoot, ".cursor", "mcp.json");
    fs.mkdirSync(path.dirname(cursorMcpPath), { recursive: true });
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(cursorMcpPath)) {
      try {
        existing = JSON.parse(fs.readFileSync(cursorMcpPath, "utf8")) as Record<string, unknown>;
      } catch {
        existing = {};
      }
    }
    const servers = (existing.mcpServers as Record<string, unknown>) ?? {};
    if (!servers["dowel"] && !servers[LEGACY_MCP_KEY]) {
      servers["dowel"] = { command: ctxBin, args: ["mcp", "--repo", "."] };
      existing.mcpServers = servers;
      fs.writeFileSync(cursorMcpPath, JSON.stringify(existing, null, 2) + "\n", "utf8");
    }
  }

  const db = new ContextIndexDb(absRoot, config);
  let counts: { lessons: number; summaries: number };
  try {
    counts = await db.syncFromDisk(absRoot, config);
  } finally {
    db.close();
  }

  return {
    repoRoot: absRoot,
    detectedAgents,
    filesCreated,
    hooksConfigured,
    mcpConfigured,
    indexedLessons: counts.lessons,
    indexedSummaries: counts.summaries,
  };
}

export async function joinRepository(
  repoRoot: string,
  options: { ctxBin?: string } = {},
): Promise<OnboardingReport> {
  const absRoot = path.resolve(repoRoot);
  const configPath = getConfigPath(absRoot);
  if (!fs.existsSync(configPath)) {
    throw new Error(`No ${configPath} found. Run "dowel init" first to onboard this repository.`);
  }
  const config = loadConfig(absRoot);
  const ctxBin = options.ctxBin ?? "dowel";
  const hooksConfigured = mergeClaudeHooks(absRoot, ctxBin);
  const mcpConfigured = mergeMcpJson(absRoot, ctxBin);
  const detectedAgents = detectInstalledAgents();
  const codexHooks = mergeCodexHooks(absRoot, ctxBin, detectedAgents);

  const db = new ContextIndexDb(absRoot, config);
  let counts: { lessons: number; summaries: number };
  try {
    counts = await db.syncFromDisk(absRoot, config);
  } finally {
    db.close();
  }

  return {
    repoRoot: absRoot,
    detectedAgents,
    filesCreated: codexHooks ? [path.relative(absRoot, codexHooks)] : [],
    hooksConfigured,
    mcpConfigured,
    indexedLessons: counts.lessons,
    indexedSummaries: counts.summaries,
  };
}
