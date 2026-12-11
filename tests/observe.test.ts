import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ContextConfigSchema, saveConfig } from "../src/core/config.js";
import { DenialLedger, denialLedgerPath } from "../src/core/denials.js";
import { writeDeclarativeCheck } from "../src/engine/check-generator.js";
import { handleClaudeHook } from "../src/runtime/hooks.js";
import { buildContextMcpTools } from "../src/runtime/mcp-server.js";

const builtCli = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "dist", "cli", "index.js");
const HOST_ENV = ["CLAUDE_PROJECT_DIR", "CURSOR_PROJECT_DIR", "CTX_BLACKBOARD", "CTX_SWARM_ROSTER", "CTX_AGENT", "CTX_HOOK_LOG"];

describe("severity: warning observes instead of blocking", () => {
  let repo: string;
  let home: string;
  let saved: Record<string, string | undefined>;

  const write = (rel: string, content: string): void => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), content);
  };
  const check = (id: string, pattern: string, severity: "error" | "warning") =>
    writeDeclarativeCheck(repo, {
      id,
      lessonId: id,
      scope: ["src/**/*.ts"],
      exclude: [],
      severity,
      description: id,
      rule: { type: "regex_forbid", pattern, flags: "g", message: `No ${pattern} in src.` },
    });
  const edit = (rel = "src/a.ts") =>
    handleClaudeHook("post-tool", { session_id: "s1", cwd: repo, tool_name: "Edit", tool_input: { file_path: path.join(repo, rel) } });
  const ledger = () => new DenialLedger(denialLedgerPath(repo));
  const observed = () => ledger().read(["observed"]).map((r) => [r.source, r.ruleId, r.path]);

  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-observe-repo-")));
    home = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-observe-home-"));
    saved = Object.fromEntries(["CTX_HOME", ...HOST_ENV].map((k) => [k, process.env[k]]));
    for (const k of HOST_ENV) delete process.env[k];
    process.env.CTX_HOME = home;
    check("no-todo", "TODO", "warning");
    check("no-hack", "HACK", "warning");
    check("no-fixme", "FIXME", "error");
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("a warning-only edit exits 0, opens no denial, and records one observed event", async () => {
    write("src/a.ts", "// TODO: retry\n");

    expect(await edit()).toEqual({ exitCode: 0 });
    expect(ledger().openDenials()).toEqual([]);
    expect(ledger().read()).toEqual([]);
    expect(ledger().read(["observed"])).toEqual([
      { kind: "observed", at: expect.any(String), source: "check", sessionId: "s1", tool: "Edit", ruleId: "no-todo", path: "src/a.ts", detail: "No TODO in src." },
    ]);
  });

  it("a mixed edit exits 2 and denies only the error rule", async () => {
    write("src/a.ts", "// TODO: retry\n// FIXME: wire it\n");

    const res = await edit();
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain("DENIED [no-fixme] src/a.ts:2");
    expect(res.stderr).not.toContain("no-todo");
    expect(res.injected).toMatchObject({ violations: ["no-fixme"], denials: 1 });
    expect(ledger().openDenials().map((d) => d.ruleId)).toEqual(["no-fixme"]);
    expect(observed()).toEqual([["check", "no-todo", "src/a.ts"]]);
  });

  it("Stop observes a warning and lets the agent finish", async () => {
    write("src/a.ts", "// TODO: retry\n");

    const res = await handleClaudeHook("stop", { session_id: "s1", cwd: repo });
    expect(res).toMatchObject({ exitCode: 0, injected: { violations: [] } });
    expect(res.stderr).toBeUndefined();
    expect(ledger().openDenials()).toEqual([]);
    expect(observed()).toEqual([["stop-check", "no-todo", "src/a.ts"]]);
  });

  it("switching a check from warning to error after a run of observed events denies at a clean attempt 1", async () => {
    write("src/a.ts", "// TODO: retry\n");
    for (let i = 0; i < 3; i++) expect((await edit()).exitCode).toBe(0);
    expect(observed()).toHaveLength(3);

    check("no-todo", "TODO", "error");
    const res = await edit();
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain("DENIED [no-todo] src/a.ts:1");
    expect(res.stderr).not.toContain("REPEAT DENIAL");
    expect(ledger().openDenials()).toMatchObject([{ ruleId: "no-todo", attempt: 1 }]);
  });

  it("with denial memory off a warning still never blocks, and no ledger is written", async () => {
    saveConfig(repo, ContextConfigSchema.parse({ repo: path.basename(repo), guard: { denial_memory: { enabled: false } } }));
    write("src/a.ts", "// TODO: retry\n");

    expect(await edit()).toEqual({ exitCode: 0 });
    expect(fs.existsSync(denialLedgerPath(repo))).toBe(false);
  });

  it("context_check labels a warning WARN and an error FAIL", async () => {
    write("src/a.ts", "// TODO: retry\n// FIXME: wire it\n");
    const contextCheck = buildContextMcpTools(repo).find((t) => t.name === "context_check")!;

    const { content } = await contextCheck.execute({ paths: ["src/a.ts"] });
    expect(content[0].text.split("\n").sort()).toEqual(["FAIL [no-fixme] src/a.ts:2 — No FIXME in src.", "WARN [no-todo] src/a.ts:1 — No TODO in src."]);
  });

  describe("through the built CLI", () => {
    const cli = (...args: string[]) => {
      const env: NodeJS.ProcessEnv = { ...process.env, CTX_HOME: home, NODE_PATH: "" };
      for (const k of HOST_ENV) delete env[k];
      return spawnSync(process.execPath, [builtCli, ...args, "--repo", repo], { cwd: repo, env, encoding: "utf8" });
    };

    beforeAll(() => {
      if (!fs.existsSync(builtCli)) throw new Error(`${builtCli} is missing: run \`npm run build\` before \`npm test\``);
    });

    it("dowel check exits 0 with a WARN line per warning, and 1 once an error-severity check fails", () => {
      write("src/a.ts", "// TODO: retry\n// HACK: for now\n");
      const warned = cli("check");
      expect({ status: warned.status, stdout: warned.stdout }).toEqual({ status: 0, stdout: "PASS: 0 context check violations, 2 warning(s).\n" });
      expect(warned.stderr.split("\n").filter(Boolean).sort()).toEqual(["WARN [no-hack] src/a.ts:2 — No HACK in src.", "WARN [no-todo] src/a.ts:1 — No TODO in src."]);

      write("src/a.ts", "// TODO: retry\n// FIXME: wire it\n");
      const failed = cli("check");
      expect(failed.status).toBe(1);
      expect(failed.stdout).toBe("");
      expect(failed.stderr).toContain("FAIL [no-fixme] src/a.ts:2 — No FIXME in src.");
      expect(failed.stderr).toContain("WARN [no-todo] src/a.ts:1 — No TODO in src.");
    });

    it("dowel status counts observed events per rule, most first, and the open denials", async () => {
      const lines = () => cli("status").stdout.split("\n");
      expect(lines().filter((l) => l.startsWith("  Observed"))).toEqual([]);
      expect(lines()).toContain("  Open      : 0 open denial(s)");

      write("src/a.ts", "// TODO: retry\n");
      await edit();
      write("src/a.ts", "// TODO: retry\n// HACK: for now\n");
      await edit();
      write("src/a.ts", "// FIXME: wire it\n");
      await edit();

      expect(lines()).toEqual(
        expect.arrayContaining(["  Observed  : 3 would-deny event(s) from warning checks (no-todo 2, no-hack 1)", "  Open      : 1 open denial(s)"]),
      );
    });
  });
});
