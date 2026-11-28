import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { writeLesson } from "../src/core/lessons.js";
import { writeDeclarativeCheck } from "../src/engine/check-generator.js";
import { handleClaudeHook } from "../src/runtime/hooks.js";

describe("hooks: nothing proactive, Stop enforcement", () => {
  let repo: string;
  let home: string;
  let prevCtxHome: string | undefined;
  let prevProjectDir: string | undefined;

  const write = (rel: string, content: string): void => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), content);
  };

  const lesson = (id: string, scope: string): void =>
    void writeLesson(
      repo,
      {
        id,
        kind: "less_of_y",
        scope: [scope],
        recurrence: 3,
        status: "active",
        sources: [{ type: "pr", ref: "PR#1", date: "2026-01-01" }],
        created: "2026-01-01",
        expires: "2099-01-01",
      },
      { rule: `Rule of ${id}.`, why: "Because." },
    );

  beforeEach(async () => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-hooks-repo-")));
    home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-hooks-home-"));
    prevCtxHome = process.env.CTX_HOME;
    prevProjectDir = process.env.CLAUDE_PROJECT_DIR;
    process.env.CTX_HOME = home;
    delete process.env.CLAUDE_PROJECT_DIR;

    write("src/auth/login.ts", "export const login = (jwt: string) => Boolean(jwt);\n");
    write("src/ui/header.ts", "export const header = 'h';\n");
    lesson("auth-lesson", "src/auth/**/*.ts");
    lesson("ui-lesson", "src/ui/**/*.ts");
    writeDeclarativeCheck(repo, {
      id: "no-console-in-auth",
      lessonId: "auth-lesson",
      scope: ["src/auth/**/*.ts"],
      exclude: [],
      severity: "error",
      description: "No console.log in src/auth",
      rule: { type: "ast_forbid_call", callee: "console.log", message: "Do not log in src/auth.", fixHint: "Use the redacting logger." },
    });
  });

  afterEach(() => {
    if (prevCtxHome === undefined) delete process.env.CTX_HOME;
    else process.env.CTX_HOME = prevCtxHome;
    if (prevProjectDir !== undefined) process.env.CLAUDE_PROJECT_DIR = prevProjectDir;
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("injects nothing before a tool call, even on a file a lesson is scoped to", async () => {
    for (const tool_input of [{ file_path: path.join(repo, "src/auth/login.ts") }, { command: "cat src/auth/login.ts" }]) {
      expect(await handleClaudeHook("pre-tool", { cwd: repo, session_id: "s1", tool_input })).toEqual({ exitCode: 0 });
    }
  });

  describe("stop", () => {
    const plantViolation = (): void => write("src/auth/login.ts", "export const login = (jwt: string) => {\n  console.log(jwt);\n};\n");

    it("blocks with exit 2 and names the violation when an edit made outside Edit/Write left one", async () => {
      plantViolation();

      const res = await handleClaudeHook("stop", { cwd: repo, session_id: "s1" });

      expect(res.exitCode).toBe(2);
      expect(res.stderr).toContain("FAIL [no-console-in-auth] src/auth/login.ts:2");
      expect(res.stderr).toContain("Do not log in src/auth.");
      expect(res.stderr).toContain("Fix: Use the redacting logger.");
    });

    it("lets the agent stop when it is already continuing from a blocked stop, so it cannot loop", async () => {
      plantViolation();

      const res = await handleClaudeHook("stop", { cwd: repo, session_id: "s1", stop_hook_active: true });

      expect(res.exitCode).toBe(0);
      expect(res.stderr).toBeUndefined();
    });

    it("exits 0 on a clean tree", async () => {
      const res = await handleClaudeHook("stop", { cwd: repo, session_id: "s1" });

      expect(res.exitCode).toBe(0);
      expect(res.stderr).toBeUndefined();
    });
  });
});
