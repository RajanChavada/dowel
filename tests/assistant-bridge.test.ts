import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContextConfigSchema, saveConfig } from "../src/core/config.js";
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

  it("exposes all 6 read/write MCP tools and enforces local secret redaction on proposed lessons & swarm notes", async () => {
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
    const root = process.cwd();
    const plugin = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8")) as {
      name: string;
      hooks: string;
      mcpServers: Record<string, { command: string }>;
    };
    expect(plugin.name).toBe("dowel");
    expect(plugin.mcpServers.dowel.command).toBe("dowel");

    const hooks = JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8")) as {
      hooks: Record<string, unknown[]>;
    };
    expect(Object.keys(hooks.hooks).sort()).toEqual(["PostToolUse", "PreToolUse", "Stop"]);
    expect(fs.existsSync(path.join(root, "skills", "dowel-swarm", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(root, "commands", "dowel-team.md"))).toBe(true);
  });
});
