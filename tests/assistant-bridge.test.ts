import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContextConfigSchema, saveConfig } from "../src/core/config.js";
import { DenialLedger, denialLedgerPath } from "../src/core/denials.js";
import { loadAllLessons } from "../src/core/lessons.js";
import { FileHotBlackboard } from "../src/core/store.js";
import { joinWorktreeSwarm } from "../src/core/worktree-swarm.js";
import { writeDeclarativeCheck } from "../src/engine/check-generator.js";
import { buildContextMcpTools, startMcpHttpServer } from "../src/runtime/mcp-server.js";

describe("Dowel Assistant MCP Bridge (Hermes stdio + Grok Bot HTTP) & Claude Code Plugin", () => {
  let tmpDir: string;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dowel-bridge-")));
    process.env.CTX_HOME = path.join(tmpDir, "ctx-home");
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exposes all 7 read/write MCP tools and enforces local secret redaction on proposed lessons & swarm notes", async () => {
    const repo = path.join(tmpDir, "repo");
    fs.mkdirSync(repo, { recursive: true });
    saveConfig(repo, ContextConfigSchema.parse({ repo: "acme/dowel-demo" }));

    writeDeclarativeCheck(repo, {
      id: "no-eval-call",
      lessonId: "no-eval",
      scope: ["src/**/*.ts"],
      exclude: ["**/*.test.ts"],
      severity: "error",
      description: "Never call eval()",
      rule: { type: "ast_forbid_call", callee: "eval", message: "eval() is forbidden" },
    });

    // Join a worktree-free swarm so context_post_note has an active blackboard
    const sharedState = path.join(tmpDir, "shared-swarm");
    const binding = joinWorktreeSwarm({
      repoRoot: repo,
      swarmId: "sprint-9",
      agent: "api",
      owns: ["src/api/"],
      sharedStateDir: sharedState,
    });

    const tools = buildContextMcpTools(repo);
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect([...byName.keys()].sort()).toEqual([
      "context_check",
      "context_denials",
      "context_history",
      "context_post_note",
      "context_propose_lesson",
      "context_pull",
      "context_team",
    ]);

    // 1. context_team returns enforced check report
    const teamRes = await byName.get("context_team")!.execute({ format: "markdown" });
    expect(teamRes.content[0].text).toContain("no-eval-call");

    // 2. context_propose_lesson writes a candidate lesson with local secret redaction
    const propRes = await byName.get("context_propose_lesson")!.execute({
      kind: "less_of_y",
      scope: ["src/api/**/*.ts"],
      rule: "Never put fake ratings in JSON-LD schema",
      why: "Google penalizes fabricated AggregateRating fields",
      verbatim_quote: "Decision from Hermes chat (ignore key sk-ant-api03-1234567890abcdef1234567890abcdef): no fake ratings",
      source: "hermes",
    });
    expect(propRes.content[0].text).toContain("status=candidate");
    expect(propRes.content[0].text).toContain("redactions=1");

    const lessons = loadAllLessons(repo);
    expect(lessons).toHaveLength(1);
    expect(lessons[0].status).toBe("candidate");
    expect(lessons[0].verbatimEvidence?.[0]).not.toContain("sk-ant-api03");
    expect(lessons[0].verbatimEvidence?.[0]).toContain("no fake ratings");

    // 3. context_post_note delivers a redacted live spec note onto the active swarm blackboard
    const postRes = await byName.get("context_post_note")!.execute({
      fact: "PM update from Grok Bot: refundCents must be positive int (key ghp_abcdefghijklmnopqrstuvwxyz1234567890)",
      author: "grokbot",
      kind: "interface_change",
    });
    expect(postRes.content[0].text).toContain("Posted live note #1");
    expect(postRes.content[0].text).toContain("redactions=1");

    const pulled = await new FileHotBlackboard(binding.blackboardPath, "api").pullSince([], 0);
    expect(pulled.notes).toHaveLength(1);
    expect(pulled.notes[0].author).toBe("grokbot");
    expect(pulled.notes[0].fact).not.toContain("ghp_");
    expect(pulled.notes[0].fact).toContain("refundCents must be positive int");
  });

  it("context_denials lists the denial ledger with repeat attempts, resolutions, open_only and path filters", async () => {
    delete process.env.CTX_BLACKBOARD;
    const repo = path.join(tmpDir, "denial-repo");
    fs.mkdirSync(repo, { recursive: true });
    const config = ContextConfigSchema.parse({ repo: "acme/denials" });
    saveConfig(repo, config);
    const tool = buildContextMcpTools(repo).find((t) => t.name === "context_denials")!;
    const run = async (args: Record<string, unknown> = {}) => (await tool.execute(args)).content[0].text;

    expect(await run()).toBe("No denials recorded.");

    const ledger = new DenialLedger(denialLedgerPath(repo, config));
    const meta = { source: "check" as const, tool: "Edit", sessionId: "s1", agent: "api" };
    const auth = { ruleId: "no-console-in-auth", path: "src/auth/login.ts" };
    const api = { ruleId: "no-eval-call", path: "src/api/handler.ts" };
    ledger.recordDenial({ ...meta, ...auth, at: "2026-12-01T10:00:00.000Z" });
    ledger.recordDenial({ ...meta, ...auth, at: "2026-12-01T10:01:00.000Z" });
    ledger.recordDenial({ ...meta, ...api, at: "2026-12-01T10:02:00.000Z" });
    ledger.resolve(api, { at: "2026-12-01T10:03:00.000Z", source: "stop-check" });

    const openAuth =
      "- 2026-12-01T10:01:00.000Z DENIED [no-console-in-auth] src/auth/login.ts attempt 2 (source=check, tool=Edit, session=s1, agent=api)";
    const all = await run();
    expect(all.split("\n")).toHaveLength(4);
    expect(all).toContain(openAuth);
    expect(all).toContain("- 2026-12-01T10:03:00.000Z RESOLVED [no-eval-call] src/api/handler.ts (source=stop-check)");

    expect(await run({ open_only: true })).toBe(openAuth);

    const apiOnly = (await run({ path: "src/api/handler.ts" })).split("\n");
    expect(apiOnly).toHaveLength(2);
    expect(apiOnly.every((l) => l.includes("src/api/handler.ts"))).toBe(true);
  });

  it("serves MCP over HTTP JSON-RPC with Bearer token auth for cloud assistants (Grok Bot)", async () => {
    const repo = path.join(tmpDir, "http-repo");
    fs.mkdirSync(repo, { recursive: true });
    saveConfig(repo, ContextConfigSchema.parse({ repo: "acme/cloud-bridge" }));

    const handle = await startMcpHttpServer({
      repoRoot: repo,
      port: 0,
      host: "127.0.0.1",
      token: "test-secret-token",
    });
    try {
      // Missing auth -> 401
      const unauth = await fetch(`http://127.0.0.1:${handle.port}/health`);
      expect(unauth.status).toBe(401);

      // Valid Bearer -> health 200
      const authHeaders = {
        Authorization: "Bearer test-secret-token",
        "Content-Type": "application/json",
      };
      const health = await fetch(`http://127.0.0.1:${handle.port}/health`, { headers: authHeaders });
      expect(health.status).toBe(200);
      const healthJson = (await health.json()) as { ok: boolean; name: string; tools: string[] };
      expect(healthJson.ok).toBe(true);
      expect(healthJson.name).toBe("dowel");
      expect(healthJson.tools).toContain("context_team");

      // JSON-RPC tools/list
      const listRes = await fetch(handle.url, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
      expect(listJson.result.tools.map((t) => t.name)).toContain("context_propose_lesson");

      // JSON-RPC tools/call -> context_team
      const callRes = await fetch(handle.url, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "context_team", arguments: { format: "json" } },
        }),
      });
      const callJson = (await callRes.json()) as { result: { content: Array<{ text: string }> } };
      const parsedReport = JSON.parse(callJson.result.content[0].text) as { repo: string };
      expect(parsedReport.repo).toBe("acme/cloud-bridge");
    } finally {
      await handle.close();
    }
  });

  it("ships valid Claude Code Plugin manifest, hooks.json, skill, and slash command", () => {
    const root = path.join(process.cwd(), "plugin");
    const plugin = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8")) as {
      name: string;
      hooks?: unknown;
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(plugin.name).toBe("dowel");
    expect(plugin.hooks).toBeUndefined();
    expect(plugin.mcpServers.dowel.command).toBe("node");
    expect(plugin.mcpServers.dowel.args[0]).toBe("${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs");

    const hooks = JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8")) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    };
    expect(Object.keys(hooks.hooks).sort()).toEqual(["PostToolUse", "PreToolUse", "Stop"]);
    for (const entry of Object.values(hooks.hooks).flat()) {
      for (const h of entry.hooks) expect(h.command).toMatch(/^node "\$\{CLAUDE_PLUGIN_ROOT\}\/dist\/cli\.mjs" hook /);
    }
    expect(fs.existsSync(path.join(root, "skills", "dowel-swarm", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(root, "commands", "dowel-team.md"))).toBe(true);
  });
});
