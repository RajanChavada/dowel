import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { initRepository, joinRepository } from "../src/cli/onboarding.js";
import { writeLesson } from "../src/core/lessons.js";
import { writeDeclarativeCheck } from "../src/engine/check-generator.js";
import { handleClaudeHook } from "../src/runtime/hooks.js";
import { ContextIndexDb } from "../src/core/index-db.js";
import { loadConfig } from "../src/core/config.js";

describe("onboarding, Claude Code hooks, and end-to-end flow", () => {
  let tmpRepo: string;
  let tmpHome: string;
  let prevCtxHome: string | undefined;

  beforeEach(() => {
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-e2e-repo-"));
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-e2e-home-"));
    prevCtxHome = process.env.CTX_HOME;
    process.env.CTX_HOME = tmpHome;
  });

  afterEach(() => {
    if (prevCtxHome === undefined) delete process.env.CTX_HOME;
    else process.env.CTX_HOME = prevCtxHome;
    fs.rmSync(tmpRepo, { recursive: true, force: true });
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it("writes dowel hooks and MCP key, and adds no duplicates to a repo set up before the rename", async () => {
    await initRepository(tmpRepo);
    const fresh = JSON.parse(fs.readFileSync(path.join(tmpRepo, ".claude", "settings.json"), "utf8"));
    expect(JSON.stringify(fresh.hooks.Stop)).toContain("dowel hook stop");
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(tmpRepo, ".mcp.json"), "utf8")).mcpServers)).toEqual(["dowel"]);

    const legacyRepo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-e2e-legacy-"));
    try {
      fs.mkdirSync(path.join(legacyRepo, ".claude"), { recursive: true });
      const stop = [{ hooks: [{ type: "command", command: "ctx hook stop" }] }];
      fs.writeFileSync(path.join(legacyRepo, ".claude", "settings.json"), JSON.stringify({ hooks: { Stop: stop } }), "utf8");
      fs.writeFileSync(
        path.join(legacyRepo, ".mcp.json"),
        JSON.stringify({ mcpServers: { "context-layer": { command: "ctx", args: ["mcp", "--repo", "."] } } }),
        "utf8",
      );

      await initRepository(legacyRepo);
      const settings = JSON.parse(fs.readFileSync(path.join(legacyRepo, ".claude", "settings.json"), "utf8"));
      expect(settings.hooks.Stop).toEqual(stop);
      expect(Object.keys(JSON.parse(fs.readFileSync(path.join(legacyRepo, ".mcp.json"), "utf8")).mcpServers)).toEqual(["context-layer"]);
    } finally {
      fs.rmSync(legacyRepo, { recursive: true, force: true });
    }
  });

  it("initializes repo, preserves existing .claude settings, injects nothing before a tool call, and catches PostToolUse violations", async () => {
    // Existing custom setting should be preserved by ctx init
    fs.mkdirSync(path.join(tmpRepo, ".claude"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRepo, ".claude", "settings.json"),
      JSON.stringify({ customKey: "keep-me" }, null, 2),
      "utf8",
    );

    const initRep = await initRepository(tmpRepo, { withCi: true });
    expect(initRep.hooksConfigured).toBe(true);
    expect(initRep.mcpConfigured).toBe(true);
    expect(fs.existsSync(path.join(tmpRepo, ".github", "workflows", "dowel-gate.yml"))).toBe(true);

    const settings = JSON.parse(fs.readFileSync(path.join(tmpRepo, ".claude", "settings.json"), "utf8"));
    expect(settings.customKey).toBe("keep-me");
    expect(settings.hooks.PreToolUse).toBeTruthy();
    expect(settings.hooks.SessionStart).toBeUndefined();
    expect(settings.hooks.PostToolUse).toBeTruthy();

    // Add a scoped lesson + enforced check
    writeLesson(
      tmpRepo,
      {
        id: "no-console-jwt",
        kind: "less_of_y",
        scope: ["src/auth/**/*.ts"],
        recurrence: 3,
        status: "promoted",
        enforced_by: ".context/checks/no-console-jwt.check.yaml",
        sources: [{ type: "pr", ref: "PR#99", date: "2026-11-25" }],
        created: "2026-11-25",
        expires: "2099-01-01",
      },
      {
        rule: "Never call console.log on auth tokens.",
        why: "Leaks credentials into log aggregators.",
      },
    );

    writeDeclarativeCheck(tmpRepo, {
      id: "no-console-jwt",
      lessonId: "no-console-jwt",
      scope: ["src/auth/**/*.ts"],
      exclude: ["**/*.test.ts"],
      severity: "error",
      description: "Forbid console.log inside src/auth",
      rule: {
        type: "ast_forbid_call",
        callee: "console.log",
        message: "Do not call console.log in src/auth; use structured logger with redaction.",
      },
    });

    // Teammate joins repo -> rebuilds local index
    const joinRep = await joinRepository(tmpRepo);
    expect(joinRep.indexedLessons).toBe(1);

    // PreToolUse emits nothing, even on a file the lesson is scoped to (no proactive injection)
    const preAuth = await handleClaudeHook("pre-tool", {
      cwd: tmpRepo,
      tool_name: "Edit",
      tool_input: { file_path: path.join(tmpRepo, "src/auth/login.ts") },
    });
    expect(preAuth).toEqual({ exitCode: 0 });

    // PostToolUse catches console.log violation immediately with exit code 2
    fs.mkdirSync(path.join(tmpRepo, "src", "auth"), { recursive: true });
    const authFile = path.join(tmpRepo, "src", "auth", "login.ts");
    fs.writeFileSync(authFile, "export function login(jwt: string) { console.log(jwt); }\n", "utf8");

    const postBad = await handleClaudeHook("post-tool", {
      cwd: tmpRepo,
      tool_name: "Write",
      tool_input: { file_path: authFile },
    });
    expect(postBad.exitCode).toBe(2);
    expect(postBad.stderr).toContain("DENIED [no-console-jwt]");

    // Fix the file -> PostToolUse exits 0
    fs.writeFileSync(authFile, "export function login(jwt: string) { return Boolean(jwt); }\n", "utf8");
    const postGood = await handleClaudeHook("post-tool", {
      cwd: tmpRepo,
      tool_name: "Write",
      tool_input: { file_path: authFile },
    });
    expect(postGood.exitCode).toBe(0);

    // Verify local SQLite stats
    const db = new ContextIndexDb(tmpRepo, loadConfig(tmpRepo));
    try {
      expect(db.getStats().promotedLessons).toBe(1);
    } finally {
      db.close();
    }
  });
});
