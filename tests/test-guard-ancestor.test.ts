import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContextConfigSchema, loadConfig, saveConfig } from "../src/core/config.js";
import { runTestCountGuard } from "../src/core/test-guard.js";

describe("test-count guard on a branch with no baseline of its own", () => {
  let dir: string;
  let repo: string;
  const savedEnv = { ...process.env };

  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });

  /** The fake runner reports one passing test per line of the committed suite.txt. */
  const commitSuite = (tests: number) => {
    fs.writeFileSync(path.join(repo, "suite.txt"), "test\n".repeat(tests));
    git("add", "suite.txt");
    git("commit", "-q", "-m", `${tests} tests`);
  };

  const guard = () => runTestCountGuard({ repoRoot: repo, config: loadConfig(repo) });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-guard-ancestor-"));
    repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    process.env.CTX_HOME = path.join(dir, "home");
    const runner = path.join(dir, "runner.mjs");
    fs.writeFileSync(
      runner,
      'import fs from "node:fs";\n' +
        'const n = fs.readFileSync("suite.txt", "utf8").split("\\n").filter(Boolean).length;\n' +
        "console.log(`Tests  ${n} passed (${n})`);\n",
    );
    git("init", "-q", "-b", "main");
    saveConfig(
      repo,
      ContextConfigSchema.parse({
        repo: "acme/guard-ancestor",
        guard: { test_count_command: `node ${JSON.stringify(runner)}`, allow_test_count_drop: false },
      }),
    );
    commitSuite(3);
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("records the first run in a fresh store and holds later runs to it", () => {
    expect(guard()).toMatchObject({ ok: true, baseline: null, counts: { passed: 3 } });

    commitSuite(2);
    expect(guard()).toMatchObject({ ok: false, baseline: { branch: "main", passed: 3 } });
  });

  it("fails a new branch from main that deletes a test", () => {
    expect(guard().ok).toBe(true);

    git("checkout", "-q", "-b", "agent");
    commitSuite(2);
    const res = guard();
    expect(res).toMatchObject({ ok: false, baseline: { branch: "main", passed: 3 } });
    expect(res.reasons.join("\n")).toContain("3 -> 2");
  });

  it("fails a detached HEAD that deletes a test", () => {
    guard();

    git("checkout", "-q", "--detach");
    commitSuite(2);
    expect(guard()).toMatchObject({ ok: false, baseline: { branch: "main", passed: 3 } });
  });

  it("passes a new branch that adds a test, then holds that branch to its own baseline", () => {
    guard();

    git("checkout", "-q", "-b", "agent");
    commitSuite(4);
    expect(guard()).toMatchObject({ ok: true, baseline: { branch: "main", passed: 3 } });

    commitSuite(3);
    expect(guard()).toMatchObject({ ok: false, baseline: { branch: "agent", passed: 4 } });
  });

  it("holds a stacked branch to the newest ancestor baseline, not the oldest", () => {
    guard();
    git("checkout", "-q", "-b", "feat");
    commitSuite(5);
    guard();

    git("checkout", "-q", "-b", "feat-2");
    commitSuite(4);
    expect(guard()).toMatchObject({ ok: false, baseline: { branch: "feat", passed: 5 } });
  });

  it("skips a newer baseline from a sibling branch that HEAD does not descend from", () => {
    guard();
    git("checkout", "-q", "-b", "wide");
    commitSuite(5);
    guard();

    git("checkout", "-q", "main");
    git("checkout", "-q", "-b", "narrow");
    commitSuite(2);
    expect(guard()).toMatchObject({ ok: false, baseline: { branch: "main", passed: 3 } });
  });

  it("matches no baseline on an orphan branch", () => {
    guard();

    git("checkout", "-q", "--orphan", "fresh");
    commitSuite(1);
    expect(guard()).toMatchObject({ ok: true, baseline: null, counts: { passed: 1 } });
  });
});
