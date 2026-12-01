import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { ContextConfigSchema, saveConfig } from "../src/core/config.js";
import { DenialLedger, denialLedgerPath } from "../src/core/denials.js";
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
      expect(res.stderr).toContain("DENIED [no-console-in-auth] src/auth/login.ts:2");
      expect(res.stderr).toContain("Do not log in src/auth.");
      expect(res.stderr).not.toContain("Use the redacting logger.");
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

  describe("denial memory", () => {
    const violate = (): void => write("src/auth/login.ts", "export const login = (jwt: string) => {\n  console.log(jwt);\n};\n");
    const clean = (): void => write("src/auth/login.ts", "export const login = (jwt: string) => Boolean(jwt);\n");
    const postTool = () =>
      handleClaudeHook("post-tool", {
        cwd: repo,
        session_id: "s1",
        tool_name: "Edit",
        tool_input: { file_path: path.join(repo, "src/auth/login.ts") },
      });
    const bash = (command: string) => handleClaudeHook("pre-tool", { cwd: repo, session_id: "s1", tool_name: "Bash", tool_input: { command } });
    const ledger = () => new DenialLedger(denialLedgerPath(repo));
    const SED = "sed -i '' 's/a/b/' src/auth/login.ts";

    it("deny output in post-tool, stop and pre-tool never prints the fix hint or suggests another tool or route", async () => {
      violate();
      const post = await postTool();
      const stop = await handleClaudeHook("stop", { cwd: repo, session_id: "s1" });
      const shell = await bash(SED);

      expect(post.stderr).toContain("DENIED [no-console-in-auth] src/auth/login.ts:2 — Do not log in src/auth.");
      for (const res of [post, stop, shell]) {
        expect(res.exitCode).toBe(2);
        expect(res.stderr).not.toContain("Fix:");
        expect(res.stderr).not.toMatch(/redacting logger|\binstead\b|\btry\b|\buse\b|\balternative/i);
      }
    });

    it("records each denial with rule, path, session, tool, time and source, and labels a repeat", async () => {
      violate();
      await postTool();
      const second = await postTool();

      expect(second.stderr).toContain("REPEAT DENIAL (attempt 2, first denied ");
      expect(second.injected).toMatchObject({ denials: 1, repeatDenials: 1 });
      const records = ledger().read();
      expect(records).toHaveLength(2);
      expect(records[0]).toMatchObject({
        kind: "denied",
        source: "check",
        ruleId: "no-console-in-auth",
        path: "src/auth/login.ts",
        sessionId: "s1",
        tool: "Edit",
        attempt: 1,
      });
      expect(Date.parse(records[0].at)).not.toBeNaN();
      expect(records[1].attempt).toBe(2);
    });

    it("blocks and records a shell write to a file with an open denial, and nothing else", async () => {
      violate();
      await postTool();

      const sed = await bash(SED);
      expect(sed.exitCode).toBe(2);
      expect(sed.injected).toMatchObject({ workaroundBlocked: true });
      expect(sed.stderr).toContain("DENIED [no-console-in-auth] src/auth/login.ts has an open denial");
      const records = ledger().read();
      expect(records[records.length - 1]).toMatchObject({ kind: "denied", source: "shell-workaround", tool: "Bash", attempt: 2 });

      expect(await bash("cat src/auth/login.ts")).toEqual({ exitCode: 0 });
      expect(await bash("echo x > src/ui/header.ts")).toEqual({ exitCode: 0 });
    });

    it("a clean post-tool check resolves the file's denials: shell writes pass and counting restarts", async () => {
      violate();
      await postTool();
      clean();

      expect(await postTool()).toEqual({ exitCode: 0 });
      expect(ledger().openDenials()).toEqual([]);
      expect(await bash(SED)).toEqual({ exitCode: 0 });

      violate();
      const again = await postTool();
      expect(again.exitCode).toBe(2);
      expect(again.stderr).not.toContain("REPEAT DENIAL");
    });

    it("stop records its denials and resolves the ones that pass at the next stop", async () => {
      violate();
      await handleClaudeHook("stop", { cwd: repo, session_id: "s1" });
      expect(ledger().openDenials()).toMatchObject([{ source: "stop-check", path: "src/auth/login.ts" }]);

      clean();
      expect((await handleClaudeHook("stop", { cwd: repo, session_id: "s1" })).exitCode).toBe(0);
      expect(ledger().openDenials()).toEqual([]);
    });

    it("does not hold a file that was fixed outside the hooks: the shell write passes and the denial resolves", async () => {
      violate();
      await postTool();
      clean(); // e.g. `git checkout -- file`, which no hook checks

      expect(await bash(SED)).toEqual({ exitCode: 0 });
      expect(ledger().openDenials()).toEqual([]);
    });

    it("when disabled: no ledger, shell writes pass, deny text stays hint-free", async () => {
      saveConfig(repo, ContextConfigSchema.parse({ repo: path.basename(repo), guard: { denial_memory: { enabled: false } } }));
      violate();

      const post = await postTool();
      expect(post.exitCode).toBe(2);
      expect(post.stderr).not.toContain("Fix:");
      expect(post.stderr).not.toContain("recorded");
      expect(await bash(SED)).toEqual({ exitCode: 0 });
      expect(fs.existsSync(denialLedgerPath(repo))).toBe(false);
    });
  });
});
