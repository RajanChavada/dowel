import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const builtCli = path.join(root, "dist", "cli", "index.js");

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

describe("dowel hook through the built CLI", () => {
  const dirs: string[] = [];
  const tmpDir = (prefix: string): string => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };

  const scratchRepo = (checks: object[], files: Record<string, string>): string => {
    const repo = tmpDir("ctx-hook-cli-");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), content);
    }
    fs.mkdirSync(path.join(repo, ".context", "checks"), { recursive: true });
    for (const c of checks) fs.writeFileSync(path.join(repo, ".context", "checks", `${(c as { id: string }).id}.check.json`), JSON.stringify(c));
    return repo;
  };

  const run = (cli: string, args: string[], repo: string, input?: string, env: Record<string, string> = {}) => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, CTX_HOME: path.join(repo, ".home"), NODE_PATH: "", ...env };
    delete childEnv.CLAUDE_PROJECT_DIR;
    if (!env.CTX_HOOK_LOG) delete childEnv.CTX_HOOK_LOG;
    return spawnSync(process.execPath, [cli, ...args], { cwd: repo, input, env: childEnv, encoding: "utf8" });
  };

  const editPayload = (repo: string, rel: string): string =>
    JSON.stringify({ session_id: "s1", cwd: repo, hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: path.join(repo, rel) } });

  const stderrLines = (stderr: string): string[] => stderr.split("\n").filter(Boolean);

  beforeAll(() => {
    if (!fs.existsSync(builtCli)) throw new Error(`${builtCli} is missing: run \`npm run build\` before \`npm test\``);
  });

  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("exits 0 with one stderr line on malformed stdin, and logs the skip as the hook's end", () => {
    const repo = scratchRepo([regexCheck], { "src/a.ts": "export const a = 1;\n" });
    const log = path.join(repo, "hook.jsonl");

    const res = run(builtCli, ["hook", "pre-tool"], repo, "{not json", { CTX_HOOK_LOG: log });

    expect(res.status).toBe(0);
    expect(res.stdout).toBe("");
    const lines = stderrLines(res.stderr);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[dowel\] hook skipped after an internal error: \S/);
    const entries = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(entries.map((e) => e.phase)).toEqual(["start", "end"]);
    expect(entries[1]).toMatchObject({ event: "pre-tool", exitCode: 0 });
    expect(lines[0]).toBe(`[dowel] ${entries[1].skipped}`);
  });

  it("still blocks a violating Edit with exit 2, and a garbage payload exits 0", () => {
    const repo = scratchRepo([regexCheck], { "src/a.ts": "// TODO: wire the retry\nexport const a = 1;\n" });

    const denied = run(builtCli, ["hook", "post-tool"], repo, editPayload(repo, "src/a.ts"));
    expect(denied.status).toBe(2);
    expect(denied.stderr).toContain("DENIED [no-todo] src/a.ts:1");

    const garbage = run(builtCli, ["hook", "post-tool"], repo, "\u0000garbage{{");
    expect(garbage.status).toBe(0);
    expect(stderrLines(garbage.stderr)).toEqual([expect.stringMatching(/^\[dowel\] hook skipped after an internal error: /)]);
  });

  it("fails open on a throw inside the hook itself, keeping a multi-line error to one line", () => {
    // A config that fails schema validation throws a multi-line error from inside the hook, not from parsing stdin.
    const repo = scratchRepo([regexCheck], { "src/a.ts": "// TODO\n", ".context/config.yaml": "guard: 5\n" });

    const res = run(builtCli, ["hook", "stop"], repo, JSON.stringify({ session_id: "s1", cwd: repo }));

    expect(res.status).toBe(0);
    const lines = stderrLines(res.stderr);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[dowel\] hook skipped after an internal error: .*guard/);
  });

  it("never loads typescript for a regex-only check repo, and loads it once an AST rule runs", () => {
    const regexRepo = scratchRepo([regexCheck], { "src/a.ts": "// TODO\n" });
    const astRepo = scratchRepo([astCheck], { "src/a.ts": "console.log(1);\n" });
    const probe = path.join(tmpDir("ctx-ts-probe-"), "probe.mjs");
    fs.writeFileSync(
      probe,
      [
        `import { createRequire } from "node:module";`,
        `import path from "node:path";`,
        `const { runRepoChecks } = await import(${JSON.stringify(pathToFileURL(path.join(root, "dist", "engine", "check-runner.js")).href)});`,
        `const loaded = () => Object.keys(createRequire(import.meta.url).cache).some((f) => f.split(path.sep).includes("typescript"));`,
        `const out = { regex: runRepoChecks(${JSON.stringify(regexRepo)}).map((v) => v.checkId), afterRegex: loaded() };`,
        `out.ast = runRepoChecks(${JSON.stringify(astRepo)}).map((v) => v.checkId);`,
        `out.afterAst = loaded();`,
        `console.log(JSON.stringify(out));`,
      ].join("\n"),
    );

    const out = JSON.parse(execFileSync(process.execPath, [probe], { encoding: "utf8" }));

    expect(out).toEqual({ regex: ["no-todo"], afterRegex: false, ast: ["no-console"], afterAst: true });
  });

  it("with no typescript anywhere, regex rules still block and an AST rule is reported as not run, never passed silently", () => {
    // An install whose dist cannot reach a typescript, as in a bundle that keeps typescript external.
    const install = tmpDir("ctx-no-ts-install-");
    fs.cpSync(path.join(root, "dist"), path.join(install, "dist"), { recursive: true });
    fs.copyFileSync(path.join(root, "package.json"), path.join(install, "package.json"));
    fs.mkdirSync(path.join(install, "node_modules"));
    for (const dep of fs.readdirSync(path.join(root, "node_modules"))) {
      if (dep !== "typescript" && dep !== ".bin") fs.symlinkSync(path.join(root, "node_modules", dep), path.join(install, "node_modules", dep));
    }
    const cli = path.join(install, "dist", "cli", "index.js");
    const regexRepo = scratchRepo([regexCheck], { "src/a.ts": "// TODO\n" });
    const astRepo = scratchRepo([regexCheck, astCheck], { "src/a.ts": "console.log(1);\n" });

    const regexDenied = run(cli, ["hook", "post-tool"], regexRepo, editPayload(regexRepo, "src/a.ts"));
    expect(regexDenied.status).toBe(2);
    expect(regexDenied.stderr).toContain("DENIED [no-todo] src/a.ts:1");

    const log = path.join(astRepo, "hook.jsonl");
    const astHook = run(cli, ["hook", "post-tool"], astRepo, editPayload(astRepo, "src/a.ts"), { CTX_HOOK_LOG: log });
    const skipped = `no-console not run: typescript is not installed in ${astRepo} or alongside dowel`;
    expect(astHook.status).toBe(0);
    expect(stderrLines(astHook.stderr)).toEqual([`[dowel] ${skipped}`]);
    const end = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n").at(-1)!);
    expect(end).toMatchObject({ event: "post-tool", phase: "end", exitCode: 0, skipped });

    const ciCheck = run(cli, ["check", "--repo", astRepo], astRepo);
    expect(ciCheck.status).toBe(1);
    expect(ciCheck.stderr).toContain(`typescript is not installed in ${astRepo} or alongside dowel`);
  });
});
