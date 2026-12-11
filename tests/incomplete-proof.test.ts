import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getLocalHomeDir, loadConfig } from "../src/core/config.js";
import { publishSnapshot } from "../src/core/seam.js";
import { handleClaudeHook } from "../src/runtime/hooks.js";

const builtCli = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "dist", "cli", "index.js");
const HOST_ENV = ["CLAUDE_PROJECT_DIR", "CURSOR_PROJECT_DIR", "CTX_BLACKBOARD", "CTX_SWARM_ROSTER", "CTX_AGENT", "CTX_HOOK_LOG"];
const MARKER = "DOWEL_TEST_MARKER_never_print_me";
const todoCheck = {
  id: "no-todo",
  lessonId: "l-todo",
  scope: ["src/**/*.ts"],
  description: "No TODO markers in src",
  rule: { type: "regex_forbid", pattern: "TODO", message: "Resolve the TODO before committing." },
};

describe("a Stop that finishes without the full proof says so", () => {
  let root: string;
  let repo: string;
  let saved: Record<string, string | undefined>;

  const write = (dir: string, files: Record<string, string>): void => {
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
    }
  };
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    });
  const cli = (args: string[], opts: { cwd?: string; input?: string; env?: Record<string, string> } = {}) => {
    const env: NodeJS.ProcessEnv = { ...process.env, CTX_HOME: path.join(root, "home"), NODE_PATH: "" };
    for (const k of HOST_ENV) delete env[k];
    return spawnSync(process.execPath, [builtCli, ...args], { cwd: opts.cwd ?? repo, input: opts.input, env: { ...env, ...opts.env }, encoding: "utf8" });
  };
  const outLines = (out: string) => out.split("\n").filter(Boolean);
  /** A swarm of `core` (this checkout) and `api`, a peer that never publishes; the seam waits one second for it. */
  const swarmWithSilentPeer = (): Record<string, string> => {
    const rosterPath = path.join(root, "run", "roster.json");
    write(root, { "run/roster.json": JSON.stringify({ agents: { core: { owns: ["src/"] }, api: { owns: ["lib/"] } } }) });
    write(repo, { ".context/config.yaml": "repo: demo\nswarm:\n  seam_check_command: \"true\"\n  seam_wait_seconds: 1\n" });
    return { CTX_SWARM_ROSTER: rosterPath, CTX_AGENT: "core" };
  };

  beforeAll(() => {
    if (!fs.existsSync(builtCli)) throw new Error(`${builtCli} is missing: run \`npm run build\` before \`npm test\``);
  });

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dowel-incomplete-proof-")));
    repo = path.join(root, "repo");
    write(repo, { "src/a.ts": "export const a = 1;\n", ".context/checks/no-todo.check.json": JSON.stringify(todoCheck) });
    saved = Object.fromEntries(["CTX_HOME", ...HOST_ENV].map((k) => [k, process.env[k]]));
    for (const k of HOST_ENV) delete process.env[k];
    process.env.CTX_HOME = path.join(root, "home");
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const message = (res: { stdout?: string }) => (res.stdout === undefined ? undefined : JSON.parse(res.stdout));
  const unproven = (...parts: string[]) => ({ systemMessage: `[dowel] Finished without full proof: ${parts.join("; ")}.` });
  const session = () => ({ session_id: "s1", cwd: repo });

  it("a peer that never publishes leaves the seam check reported as not run, not passed", async () => {
    Object.assign(process.env, swarmWithSilentPeer());

    const res = await handleClaudeHook("stop", { session_id: "s1", cwd: repo });
    expect(res).toMatchObject({ exitCode: 0, skipped: "seam_check not run: api did not publish within 1 s" });
    expect(res.injected).not.toHaveProperty("seamChecked");
  });

  it("a retry after a rule-integrity hold finishes and names the rule that changed", async () => {
    const stop = (extra = {}) => handleClaudeHook("stop", { session_id: "s1", cwd: repo, ...extra });
    await handleClaudeHook("pre-tool", { session_id: "s1", cwd: repo });
    write(repo, { ".context/checks/no-todo.check.json": JSON.stringify({ ...todoCheck, scope: ["docs/**"] }) });

    expect((await stop()).exitCode).toBe(2);
    const retry = await stop({ stop_hook_active: true });
    expect(retry.exitCode).toBe(0);
    expect(message(retry)).toEqual(unproven(".context/checks/no-todo.check.json changed during this session"));
  });

  it.each([
    { name: "a missing typecheck binary", command: "dowel-no-such-tsc --noEmit" },
    { name: "a typecheck exiting 1 with no output", command: "false" },
  ])("a retry after a seam round failed on $name finishes and says the merge was not proven", async ({ command }) => {
    write(root, { "run/roster.json": JSON.stringify({ agents: { core: { owns: ["src/"] } } }) });
    write(repo, { ".context/config.yaml": `repo: demo\nswarm:\n  seam_check_command: ${JSON.stringify(command)}\n` });
    Object.assign(process.env, { CTX_SWARM_ROSTER: path.join(root, "run", "roster.json"), CTX_AGENT: "core" });

    expect(await handleClaudeHook("stop", { session_id: "s1", cwd: repo })).toMatchObject({ exitCode: 2, injected: { seamErrors: 1 } });
    const retry = await handleClaudeHook("stop", { session_id: "s1", cwd: repo, stop_hook_active: true });
    const skipped = "seam_check not run: the one seam round ran at an earlier stop, where the merged check failed (1 error, first CTX_SEAM_CHECK_FAIL in src/)";
    expect(retry).toMatchObject({ exitCode: 0, skipped });
    expect(message(retry)).toEqual(unproven(skipped));
  });

  it("a later Stop after a peer wait-out does not wait again, says the peer is still missing, and checks once it publishes", async () => {
    Object.assign(process.env, swarmWithSilentPeer());
    expect(message(await handleClaudeHook("stop", session()))).toEqual(unproven("seam_check not run: api did not publish within 1 s"));

    const started = Date.now();
    const again = await handleClaudeHook("stop", { session_id: "s1", cwd: repo });
    expect(Date.now() - started).toBeLessThan(900);
    expect(again).toMatchObject({ exitCode: 0, skipped: "seam_check not run: api has still not published" });
    expect(message(again)).toEqual(unproven("seam_check not run: api has still not published"));

    write(root, { "api/lib/api.ts": "export const api = 1;\n" });
    publishSnapshot(path.join(root, "api"), path.join(root, "run", "seam"), "api", ["lib/"]);
    const checked = await handleClaudeHook("stop", { session_id: "s1", cwd: repo });
    expect(checked).toMatchObject({ exitCode: 0, injected: { seamChecked: true, seamErrors: 0 } });
    expect(checked.stdout).toBeUndefined();
  });

  it("a retry with the test count still down finishes and says so; one with the test restored finishes silently", async () => {
    const runner = path.join(root, "runner.mjs");
    write(root, {
      "runner.mjs":
        'import fs from "node:fs";\nconst n = fs.readFileSync("suite.txt", "utf8").split("\\n").filter(Boolean).length;\nconsole.log(`Tests  ${n} passed (${n})`);\n',
    });
    write(repo, {
      "suite.txt": "test\n".repeat(3),
      ".context/config.yaml": `repo: demo\nguard:\n  test_count_command: ${JSON.stringify(`node ${JSON.stringify(runner)}`)}\n  allow_test_count_drop: false\n`,
    });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "init");
    const stop = (extra = {}) => handleClaudeHook("stop", { session_id: "s1", cwd: repo, ...extra });
    expect(await stop()).toMatchObject({ exitCode: 0, injected: { testGuardOk: true } });

    write(repo, { "suite.txt": "test\n".repeat(2) });
    expect(await stop()).toMatchObject({ exitCode: 2, injected: { testGuardOk: false } });
    const retry = await stop({ stop_hook_active: true });
    expect(retry).toMatchObject({ exitCode: 0, injected: { testGuardOk: false } });
    expect(message(retry)).toEqual(unproven("test_guard still failing after one block"));

    write(repo, { "suite.txt": "test\n".repeat(3) });
    const fixed = await stop({ stop_hook_active: true });
    expect(fixed).toMatchObject({ exitCode: 0, injected: { testGuardOk: true } });
    expect(fixed.stdout).toBeUndefined();
  });

  it("a session baseline that cannot be stored skips rule integrity only: the edit is still checked and blocked", async () => {
    const home = getLocalHomeDir(repo, loadConfig(repo));
    write(home, { sessions: "not a directory\n" });
    write(repo, { "src/a.ts": "// TODO: wire it\n" });

    const res = await handleClaudeHook("post-tool", { ...session(), tool_name: "Write", tool_input: { file_path: path.join(repo, "src/a.ts") } });
    expect(res.exitCode).toBe(2);
    expect(res.stderr).toContain("DENIED [no-todo] src/a.ts:1");
    expect(res.skipped).toMatch(/^rule-integrity not run: no session baseline: /);
  });

  describe("through the built CLI", () => {
    const stop = (payload: object, env?: Record<string, string>) => cli(["hook", "stop"], { input: JSON.stringify({ cwd: repo, ...payload }), env });

    it("a clean Stop prints nothing", () => {
      expect(stop({ session_id: "s1" })).toMatchObject({ status: 0, stdout: "", stderr: "" });
    });

    it("a Stop retry with a rule still failing exits 0 and prints exactly one systemMessage line", () => {
      write(repo, { "src/a.ts": "// TODO: wire it\n" });
      expect(stop({ session_id: "s1" }).status).toBe(2);

      const retry = stop({ session_id: "s1", stop_hook_active: true });
      expect(retry.status).toBe(0);
      expect(outLines(retry.stdout).map((l) => JSON.parse(l))).toEqual([
        { systemMessage: "[dowel] Finished without full proof: no-todo still failing after one block." },
      ]);
    });

    it("a Stop whose hook throws exits 0 with one stderr line and names the crash in the systemMessage", () => {
      write(repo, { ".context/config.yaml": "guard: 5\n" });
      const res = stop({ session_id: "s1" });
      expect(res.status).toBe(0);
      const [line] = outLines(res.stderr);
      expect(outLines(res.stderr)).toEqual([expect.stringMatching(/^\[dowel\] hook skipped after an internal error: .*guard/)]);
      expect(outLines(res.stdout).map((l) => JSON.parse(l))).toEqual([unproven(line.replace("[dowel] ", ""))]);
    });

    it("a seam wait-out exits 0 with its stderr line and names the skip in the systemMessage", () => {
      const res = stop({ session_id: "s1" }, swarmWithSilentPeer());
      expect(res.status).toBe(0);
      expect(outLines(res.stderr)).toEqual(["[dowel] seam_check not run: api did not publish within 1 s"]);
      expect(outLines(res.stdout).map((l) => JSON.parse(l))).toEqual([
        { systemMessage: "[dowel] Finished without full proof: seam_check not run: api did not publish within 1 s." },
      ]);
    });
  });

  describe("swarm spawn and join name the ignored env files a lane lacks, never their contents", () => {
    const NOTICE = "The lane lacks ignored env files the main checkout has: .env, apps/web/.env.local. dowel never copies or links them.";

    beforeEach(() => {
      git(repo, "init", "-q", "-b", "main");
      write(repo, {
        ".gitignore": ".env\n.env.*\n!.env.example\n",
        ".env.example": "SECRET=\n",
        "apps/web/index.ts": "export const web = 1;\n",
      });
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "init");
      write(repo, { ".env": `SECRET=${MARKER}\n`, "apps/web/.env.local": `TOKEN=${MARKER}\n` });
    });

    it("spawn prints the names, and the lane still has neither file", () => {
      const lane = path.join(root, "lane-api");
      const res = cli(["swarm", "spawn", "api", "--name", "s", "--dir", lane, "--repo", repo]);
      expect(res.status).toBe(0);
      expect(outLines(res.stdout)).toContain(NOTICE);
      expect(res.stdout + res.stderr).not.toContain(MARKER);
      expect(fs.existsSync(path.join(lane, ".env"))).toBe(false);
      expect(fs.existsSync(path.join(lane, "apps/web/.env.local"))).toBe(false);
    });

    it("join prints the names from a folder inside a linked worktree, and nothing in the main checkout or outside git", () => {
      const lane = path.join(root, "lane-web");
      git(repo, "worktree", "add", "-q", "-b", "lane-web", lane);
      write(lane, { ".env": "SECRET=lane-own\n" });

      const inLane = cli(["swarm", "join", "--name", "s", "--agent", "web", "--repo", path.join(lane, "apps/web")]);
      expect(inLane.status).toBe(0);
      expect(outLines(inLane.stdout)).toContain(
        "The lane lacks ignored env files the main checkout has: apps/web/.env.local. dowel never copies or links them.",
      );
      expect(inLane.stdout + inLane.stderr).not.toContain(MARKER);

      const inMain = cli(["swarm", "join", "--name", "s", "--agent", "main", "--repo", repo]);
      expect(inMain.status).toBe(0);
      expect(inMain.stdout).not.toContain("lacks ignored env files");

      const plain = path.join(root, "plain");
      write(plain, { ".env": `SECRET=${MARKER}\n` });
      const outside = cli(["swarm", "join", "--name", "s", "--agent", "solo", "--shared-state", path.join(root, "shared"), "--repo", plain]);
      expect(outside.status).toBe(0);
      expect(outside.stdout).not.toContain("lacks ignored env files");
      expect(outside.stdout + outside.stderr).not.toContain(MARKER);
    });
  });
});
