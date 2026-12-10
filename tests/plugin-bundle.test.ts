import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const plugin = path.join(root, "plugin");
const bundle = path.join(plugin, "dist", "cli.mjs");
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));

const regexCheck = {
  id: "no-todo",
  lessonId: "l-todo",
  scope: ["src/**/*.ts"],
  description: "No TODO markers in src",
  rule: { type: "regex_forbid", pattern: "TODO", message: "Resolve the TODO before committing." },
};
const astCheck = {
  id: "no-console",
  lessonId: "l-console",
  scope: ["src/**/*.ts"],
  description: "No console.log in src",
  rule: { type: "ast_forbid_call", callee: "console.log", message: "Do not log in src." },
};

describe("Claude Code plugin bundle", () => {
  const dirs: string[] = [];
  const tmpDir = (prefix: string): string => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  /** The plugin as a marketplace install sees it: no node_modules, so no typescript, anywhere above the bundle. */
  const installedCopy = (): string => {
    const install = tmpDir("dowel-plugin-install-");
    fs.cpSync(path.join(plugin, "dist"), path.join(install, "dist"), { recursive: true });
    fs.copyFileSync(path.join(plugin, "package.json"), path.join(install, "package.json"));
    return path.join(install, "dist", "cli.mjs");
  };

  const scratchRepo = (checks: object[], files: Record<string, string>): string => {
    const repo = tmpDir("dowel-plugin-repo-");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), content);
    }
    fs.mkdirSync(path.join(repo, ".context", "checks"), { recursive: true });
    for (const c of checks) fs.writeFileSync(path.join(repo, ".context", "checks", `${(c as { id: string }).id}.check.json`), JSON.stringify(c));
    return repo;
  };

  const hookEnv = (repo: string): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, CTX_HOME: path.join(repo, ".home"), CTX_HOOK_LOG: path.join(repo, "hook.jsonl"), NODE_PATH: "" };
    delete env.CLAUDE_PROJECT_DIR;
    delete env.CTX_BLACKBOARD;
    delete env.CTX_SWARM_ROSTER;
    delete env.CTX_AGENT;
    return env;
  };
  const hookInput = (repo: string, payload?: object) => (payload ? JSON.stringify({ session_id: "s1", cwd: repo, ...payload }) : undefined);
  const run = (cli: string, args: string[], repo: string, payload?: object) =>
    spawnSync(process.execPath, [cli, ...args], { cwd: repo, input: hookInput(repo, payload), env: hookEnv(repo), encoding: "utf8" });
  /** `run` without blocking, for hooks that wait on each other. */
  const runAsync = (cli: string, args: string[], repo: string, payload?: object) =>
    new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, ...args], { cwd: repo, env: hookEnv(repo), stdio: ["pipe", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (c: string) => (stderr += c));
      child.once("error", reject);
      child.once("close", (status) => resolve({ status, stderr }));
      child.stdin.end(hookInput(repo, payload));
    });
  const edit = (repo: string, rel: string) => ({ tool_name: "Edit", tool_input: { file_path: path.join(repo, rel) } });
  const lastLogEnd = (repo: string) =>
    fs.readFileSync(path.join(repo, "hook.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.phase === "end").at(-1);
  const stderrLines = (stderr: string) => stderr.split("\n").filter(Boolean);

  it("is the build of the current source (run `npm run build:plugin` when this fails)", () => {
    const rebuilt = path.join(tmpDir("dowel-plugin-build-"), "cli.mjs");
    execFileSync(process.execPath, [path.join(root, "scripts", "build-plugin.mjs"), rebuilt], { cwd: root, stdio: "ignore" });
    expect(fs.readFileSync(rebuilt).equals(fs.readFileSync(bundle))).toBe(true);
  });

  it("fits the plugin limits: the bundle under 1 MiB and every file under plugin/ under 5 MiB", () => {
    expect(fs.statSync(bundle).size).toBeLessThan(1024 * 1024);
    const sizes = (fs.readdirSync(plugin, { recursive: true, withFileTypes: true }) as fs.Dirent[])
      .filter((e) => e.isFile())
      .map((e) => fs.statSync(path.join(e.parentPath, e.name)).size);
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.max(...sizes)).toBeLessThan(5 * 1024 * 1024);
  });

  it("marketplace, plugin, npm and MCP Registry manifests agree on name, source and version", () => {
    const pkg = readJson(path.join(root, "package.json"));
    const manifest = readJson(path.join(plugin, ".claude-plugin", "plugin.json"));
    const marketplace = readJson(path.join(root, ".claude-plugin", "marketplace.json"));
    const server = readJson(path.join(root, "server.json"));
    const hooks = readJson(path.join(plugin, "hooks", "hooks.json"));

    expect(marketplace.plugins).toEqual([expect.objectContaining({ name: manifest.name, source: "./plugin" })]);
    expect(server.name).toBe(pkg.mcpName);
    expect(server.packages).toEqual([expect.objectContaining({ registryType: "npm", identifier: pkg.name, version: pkg.version })]);
    for (const version of [manifest.version, server.version, readJson(path.join(plugin, "package.json")).version]) expect(version).toBe(pkg.version);
    expect(manifest.mcpServers.dowel.args).toEqual(["${CLAUDE_PLUGIN_ROOT}/dist/cli.mjs", "mcp", "--repo", "${CLAUDE_PROJECT_DIR}"]);
    expect(hooks.hooks.Stop[0].hooks[0].timeout).toBe(900);
  });

  it("runs from an install with no node_modules: prints its version and blocks a violating edit", () => {
    const cli = installedCopy();
    const repo = scratchRepo([regexCheck], { "src/a.ts": "// TODO: wire the retry\nexport const a = 1;\n" });

    expect(run(cli, ["--version"], repo).stdout.trim()).toBe(readJson(path.join(root, "package.json")).version);
    const denied = run(cli, ["hook", "post-tool"], repo, edit(repo, "src/a.ts"));
    expect(denied.status).toBe(2);
    expect(denied.stderr).toContain("DENIED [no-todo] src/a.ts:1");
  });

  it("with no typescript anywhere, regex rules still block and a skipped AST rule is reported, while `check` fails", () => {
    const cli = installedCopy();
    const repo = scratchRepo([regexCheck, astCheck], { "src/a.ts": "// TODO\nconsole.log(1);\n" });
    const skipLine = `[dowel] no-console not run: typescript is not installed in ${repo} or alongside dowel`;

    for (const event of ["post-tool", "stop"]) {
      const res = run(cli, ["hook", event], repo, edit(repo, "src/a.ts"));
      expect(res.status).toBe(2);
      expect(res.stderr).toContain("DENIED [no-todo] src/a.ts:1");
      expect(res.stderr).not.toContain("DENIED [no-console]");
      expect(stderrLines(res.stderr).at(-1)).toBe(skipLine);
      expect(lastLogEnd(repo)).toMatchObject({ event, exitCode: 2, skipped: skipLine.replace("[dowel] ", "") });
    }

    fs.writeFileSync(path.join(repo, "src", "a.ts"), "console.log(1);\n");
    const stop = run(cli, ["hook", "stop"], repo, {});
    expect(stop.status).toBe(0);
    expect(stderrLines(stop.stderr)).toEqual([skipLine]);
    expect(lastLogEnd(repo)).toMatchObject({ event: "stop", exitCode: 0, skipped: skipLine.replace("[dowel] ", "") });

    const ci = run(cli, ["check", "--repo", repo], repo);
    expect(ci.status).toBe(1);
    expect(ci.stderr).toContain(`typescript is not installed in ${repo} or alongside dowel`);
  });

  it("keeps an AST rule's open denial open when a later hook cannot run that rule", () => {
    const repo = scratchRepo([astCheck], { "src/a.ts": "console.log(1);\n" });
    // the bundle inside this repo reaches the repo's own typescript, so the AST rule runs and denies
    expect(run(bundle, ["hook", "post-tool"], repo, edit(repo, "src/a.ts")).stderr).toContain("DENIED [no-console] src/a.ts:1");

    const cli = installedCopy();
    expect(run(cli, ["hook", "stop"], repo, {}).status).toBe(0);
    const shell = run(cli, ["hook", "pre-tool"], repo, { tool_name: "Bash", tool_input: { command: "sed -i '' 's/1/2/' src/a.ts" } });
    expect(shell.status).toBe(2);
    expect(shell.stderr).toContain("DENIED [no-console] src/a.ts has an open denial");
  });

  it("reports a skipped AST rule however the hook ends: a hold for a note, a test-count hold, a fixed shell write", () => {
    const cli = installedCopy();
    const skippedIn = (repo: string) => `no-console not run: typescript is not installed in ${repo} or alongside dowel`;
    const expectSkipReported = (res: { status: number | null; stderr: string }, repo: string, event: string, status: number) => {
      expect(res.status).toBe(status);
      expect(stderrLines(res.stderr).at(-1)).toBe(`[dowel] ${skippedIn(repo)}`);
      expect(lastLogEnd(repo)).toMatchObject({ event, exitCode: status, skipped: skippedIn(repo) });
    };

    // Stop held once for a teammate's unread note
    const noteRepo = scratchRepo([astCheck], { "src/a.ts": "export const a = 1;\n" });
    const shared = tmpDir("dowel-plugin-shared-");
    const join = (agent: string) => run(cli, ["swarm", "join", "--name", "s", "--agent", agent, "--owns", "src/", "--repo", noteRepo, "--shared-state", shared], noteRepo);
    expect(join("writer").status).toBe(0);
    expect(run(cli, ["note", "The sample API is ready.", "--repo", noteRepo], noteRepo).status).toBe(0);
    expect(join("reader").status).toBe(0);
    const noteHold = run(cli, ["hook", "stop"], noteRepo, {});
    expect(noteHold.stderr).toContain("Other agents posted notes you have not seen");
    expectSkipReported(noteHold, noteRepo, "stop", 2);
    expect(lastLogEnd(noteRepo)).toMatchObject({ hotNotes: 1 });

    // Stop held by a failing pinned test command
    const guardRepo = scratchRepo([astCheck], { "src/a.ts": "export const a = 1;\n", ".context/config.yaml": "guard:\n  test_count_command: \"false\"\n" });
    const guardHold = run(cli, ["hook", "stop"], guardRepo, {});
    expectSkipReported(guardHold, guardRepo, "stop", 2);
    expect(lastLogEnd(guardRepo)).toMatchObject({ testGuardChecked: true, testGuardOk: false });

    // PreToolUse re-checks an open regex denial after its file was fixed: nothing to block, the skip is still reported
    const shellRepo = scratchRepo([regexCheck, astCheck], { "src/a.ts": "// TODO\n" });
    expect(run(cli, ["hook", "post-tool"], shellRepo, edit(shellRepo, "src/a.ts")).status).toBe(2);
    fs.writeFileSync(path.join(shellRepo, "src", "a.ts"), "export const a = 1;\n");
    const fixedWrite = run(cli, ["hook", "pre-tool"], shellRepo, { tool_name: "Bash", tool_input: { command: "echo clean > src/a.ts" } });
    expect(stderrLines(fixedWrite.stderr)).toHaveLength(1);
    expectSkipReported(fixedWrite, shellRepo, "pre-tool", 0);
  });

  it("in a swarm without typescript, the barrel owner's Stop still gets the shadow merge's compiler error", async () => {
    const cli = installedCopy();
    const shared = tmpDir("dowel-plugin-seam-");
    // the compiler the agents' repo runs: a real tsc from outside both repos, so the plugin itself still has no typescript
    const tsc = [process.execPath, path.join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "--skipLibCheck", "--pretty", "false", "src/index.ts"];
    const config = [
      "swarm:",
      `  seam_check_command: ${JSON.stringify(tsc.map((a) => JSON.stringify(a)).join(" "))}`,
      "  seam_check_barrel: src/index.ts",
      "  seam_wait_seconds: 15",
      "",
    ].join("\n");
    const lane = (agent: string, owns: string) => {
      const repo = scratchRepo([], {
        "src/index.ts": "export const value: number = 'not a number';\n",
        "src/model.ts": "export class ExampleError {}\n",
        ".context/config.yaml": config,
      });
      expect(run(cli, ["swarm", "join", "--name", "s", "--agent", agent, "--owns", owns, "--repo", repo, "--shared-state", shared], repo).status).toBe(0);
      return repo;
    };
    const barrel = lane("barrel", "src/index.ts");
    const peer = lane("peer", "src/model.ts");

    const [barrelStop, peerStop] = await Promise.all([runAsync(cli, ["hook", "stop"], barrel, {}), runAsync(cli, ["hook", "stop"], peer, {})]);

    const skipped = `seam_check_barrel not run: typescript is not installed in ${barrel} or alongside dowel`;
    expect(barrelStop.status).toBe(2);
    expect(barrelStop.stderr).toContain("src/index.ts(1): error TS2322");
    expect(barrelStop.stderr).not.toContain("internal error");
    expect(stderrLines(barrelStop.stderr).at(-1)).toBe(`[dowel] ${skipped}`);
    expect(lastLogEnd(barrel)).toMatchObject({ event: "stop", exitCode: 2, seamChecked: true, seamErrors: 1, skipped });
    expect(peerStop).toEqual({ status: 0, stderr: "" });
  });
});
