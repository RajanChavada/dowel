import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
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

  const run = (cli: string, args: string[], repo: string, payload?: object) => {
    const env: NodeJS.ProcessEnv = { ...process.env, CTX_HOME: path.join(repo, ".home"), CTX_HOOK_LOG: path.join(repo, "hook.jsonl"), NODE_PATH: "" };
    delete env.CLAUDE_PROJECT_DIR;
    const input = payload ? JSON.stringify({ session_id: "s1", cwd: repo, ...payload }) : undefined;
    return spawnSync(process.execPath, [cli, ...args], { cwd: repo, input, env, encoding: "utf8" });
  };
  const edit = (repo: string, rel: string) => ({ tool_name: "Edit", tool_input: { file_path: path.join(repo, rel) } });
  const lastLogEnd = (repo: string) =>
    fs.readFileSync(path.join(repo, "hook.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.phase === "end").at(-1);
  const stderrLines = (stderr: string) => stderr.split("\n").filter(Boolean);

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
});
