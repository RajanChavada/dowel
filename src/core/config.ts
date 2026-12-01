import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import YAML from "yaml";
import { z } from "zod";

export const ContextConfigSchema = z.object({
  version: z.number().int().default(1),
  repo: z.string().min(1).default("local/repo"),
  extends: z.array(z.string()).default([]),
  storage: z.object({
    warm_adapter: z.enum(["local", "git_repo", "s3"]).default("local"),
    warm_path: z.string().optional(),
    retention_days: z.number().int().min(1).default(30),
    hot_blackboard: z.object({
      enabled: z.boolean().default(false),
      adapter: z.enum(["sqlite", "redis"]).default("sqlite"),
      default_ttl_minutes: z.number().int().min(5).default(180),
    }).default({}),
  }).default({}),
  swarm: z.object({
    /** Fast typecheck run on the merged work of all agents when one finishes, e.g. `npx tsc --noEmit --pretty false`. Unset: no seam check. */
    seam_check_command: z.string().min(1).optional(),
    /** Optional additional fast verification commands (build / targeted existing tests) run on the shadow merge if typecheck passes. */
    seam_extra_commands: z.array(z.string().min(1)).default([]),
    /** Optional public barrel entrypoint (e.g. `src/index.ts`) checked for missing re-exports of newly added peer Error/class exports. */
    seam_check_barrel: z.string().min(1).optional(),
    /** How long a finished agent waits for the others' first pass before it stops without the check. */
    seam_wait_seconds: z.number().int().min(1).default(300),
  }).default({}),
  guard: z.object({
    /** Optional Baton-style pinned test command re-run at Stop & CI to block passing-count drops or skipped-test increases. */
    test_count_command: z.string().min(1).optional(),
    /** When false (default), Stop/CI fails if passing tests drop or skipped tests increase vs the recorded baseline. */
    allow_test_count_drop: z.boolean().default(false),
    /** Hooks record every denial in an append-only ledger, label repeats, and block shell writes to a file with an open denial. */
    denial_memory: z.object({
      enabled: z.boolean().default(true),
      block_shell_workarounds: z.boolean().default(true),
    }).default({}),
  }).default({}),
  redaction: z.object({
    mode: z.enum(["strict_local_before_upload", "standard"]).default("strict_local_before_upload"),
    block_on_secret_match: z.boolean().default(false),
  }).default({}),
  budgets: z.object({
    always_loaded_max_tokens: z.number().int().min(50).default(400),
    jit_injection_max_tokens: z.number().int().min(100).default(1200),
    max_active_lessons_per_path: z.number().int().min(1).default(5),
  }).default({}),
  promotion: z.object({
    enforce_after_recurrences: z.number().int().min(1).default(3),
    lesson_expiry_days: z.number().int().min(7).default(90),
    max_false_positives_on_main: z.number().int().min(0).default(0),
  }).default({}),
  llm: z.object({
    provider: z.enum(["api", "claude-cli", "codex-cli", "none"]).default("none"),
    api_vendor: z.enum(["anthropic", "openai", "gemini"]).default("anthropic"),
    model: z.string().default("claude-sonnet-4-20250514"),
    max_cost_usd_per_run: z.number().positive().default(1.0),
  }).default({}),
  eval: z.object({
    test_command: z.string().default("npm test"),
    replay_schedule: z.enum(["weekly", "manual"]).default("weekly"),
    min_pass_rate_ci_lower_bound: z.number().default(0.0),
    max_cost_delta_pct: z.number().default(10),
  }).default({}),
});

export type ContextConfig = z.infer<typeof ContextConfigSchema>;

export const CONTEXT_DIR_NAME = ".context";
export const CONFIG_FILE_NAME = "config.yaml";

export function getContextDir(repoRoot: string): string {
  return path.join(repoRoot, CONTEXT_DIR_NAME);
}

export function getConfigPath(repoRoot: string): string {
  return path.join(getContextDir(repoRoot), CONFIG_FILE_NAME);
}

export function getRepoSlug(repoRoot: string, repoName?: string): string {
  const base = repoName && repoName !== "local/repo"
    ? repoName
    : path.basename(path.resolve(repoRoot));
  return base.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

export function getLocalHomeDir(repoRoot: string, config?: ContextConfig): string {
  const override = process.env.CTX_HOME;
  const root = override ? path.resolve(override) : path.join(os.homedir(), ".context");
  const slug = getRepoSlug(repoRoot, config?.repo);
  return path.join(root, slug);
}

export function loadConfig(repoRoot: string): ContextConfig {
  const cfgPath = getConfigPath(repoRoot);
  if (!fs.existsSync(cfgPath)) {
    return ContextConfigSchema.parse({ repo: path.basename(path.resolve(repoRoot)) });
  }
  const raw = fs.readFileSync(cfgPath, "utf8");
  const parsed = YAML.parse(raw) ?? {};
  return ContextConfigSchema.parse(parsed);
}

export function saveConfig(repoRoot: string, config: ContextConfig): string {
  const cfgPath = getConfigPath(repoRoot);
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  const validated = ContextConfigSchema.parse(config);
  fs.writeFileSync(cfgPath, YAML.stringify(validated), "utf8");
  return cfgPath;
}
