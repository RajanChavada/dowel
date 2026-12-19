import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContextConfigSchema, loadConfig, saveConfig } from "../src/core/config.js";
import { formatTestGuardFailure, getTestBaselinePath, runTestCountGuard } from "../src/core/test-guard.js";
import { handleClaudeHook } from "../src/runtime/hooks.js";

describe("test-count guard reading a summary against a saved count", () => {
  let tmpRepo: string;
  const savedEnv = { ...process.env };

  const pin = (command: string) => {
    saveConfig(tmpRepo, ContextConfigSchema.parse({ repo: "acme/guard-summary", guard: { test_count_command: command } }));
    return loadConfig(tmpRepo);
  };
  const writeNodeTest = (name: string) =>
    fs.writeFileSync(path.join(tmpRepo, `${name}.test.cjs`), `require("node:test")(${JSON.stringify(name)}, () => {});\n`);

  beforeEach(() => {
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-test-guard-summary-"));
    process.env.CTX_HOME = path.join(tmpRepo, ".ctx-home");
    process.env.CLAUDE_PROJECT_DIR = tmpRepo;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  });

  it.each(["spec", "tap"])("counts the node:test %s report, catching a drop from two to one and passing the restore", (reporter) => {
    const config = pin(`node --test --test-reporter=${reporter}`);
    writeNodeTest("first");
    writeNodeTest("second");
    const first = runTestCountGuard({ repoRoot: tmpRepo, config });
    expect(first.ok).toBe(true);
    expect(first.counts).toMatchObject({ passed: 2, failed: 0, skipped: 0, runner: "node-test" });

    fs.rmSync(path.join(tmpRepo, "second.test.cjs"));
    const dropped = runTestCountGuard({ repoRoot: tmpRepo, config });
    expect(dropped.ok).toBe(false);
    expect(dropped.reasons.join("\n")).toContain("Passing test count dropped: 2 -> 1");

    writeNodeTest("second");
    const restored = runTestCountGuard({ repoRoot: tmpRepo, config });
    expect(restored.ok).toBe(true);
    expect(restored.counts?.passed).toBe(2);
  });

  it("fails a passing run with no readable summary when a count is saved, never overwriting it", async () => {
    const script = path.join(tmpRepo, "runner.mjs");
    const config = pin(`node ${JSON.stringify(script)}`);
    fs.writeFileSync(script, `console.log("Tests  2 passed (2)");\n`);
    expect(runTestCountGuard({ repoRoot: tmpRepo, config }).ok).toBe(true);
    const saved = fs.readFileSync(getTestBaselinePath(tmpRepo, config), "utf8");

    fs.writeFileSync(script, `console.log("all good");\n`);
    for (const overrides of [{}, { allowDrop: true, updateBaseline: true }]) {
      const res = runTestCountGuard({ repoRoot: tmpRepo, config, ...overrides });
      expect(res).toMatchObject({ ok: false, exitCode: 0, counts: null });
      expect(res.reasons.join("\n")).toMatch(/no readable test summary.*saved count of 2 passing/i);
    }

    const held = await handleClaudeHook("stop", { session_id: "s1", cwd: tmpRepo });
    expect(held.exitCode).toBe(2);
    expect(held.stderr).toMatch(/no readable test summary/i);
    const retry = await handleClaudeHook("stop", { session_id: "s1", cwd: tmpRepo, stop_hook_active: true });
    expect(retry.exitCode).toBe(0);
    expect(retry.injected?.testGuardOk).toBe(false);
    expect(fs.readFileSync(getTestBaselinePath(tmpRepo, config), "utf8")).toBe(saved);

    fs.writeFileSync(script, `console.log("Tests  2 passed (2)");\n`);
    expect(runTestCountGuard({ repoRoot: tmpRepo, config }).ok).toBe(true);
  });

  it("never saves a failing node:test run, even forced, so removing the broken test is still a drop", async () => {
    const config = pin("node --test --test-reporter=spec");
    writeNodeTest("first");
    writeNodeTest("second");
    expect(runTestCountGuard({ repoRoot: tmpRepo, config }).ok).toBe(true);
    const saved = fs.readFileSync(getTestBaselinePath(tmpRepo, config), "utf8");

    fs.writeFileSync(path.join(tmpRepo, "second.test.cjs"), `require("node:test")("second", () => { throw new Error("broken"); });\n`);
    for (const overrides of [{ updateBaseline: true }, { updateBaseline: true, allowDrop: true }]) {
      const res = runTestCountGuard({ repoRoot: tmpRepo, config, ...overrides });
      expect(res).toMatchObject({ ok: false, exitCode: 1, counts: { passed: 1, failed: 1 } });
    }
    expect(fs.readFileSync(getTestBaselinePath(tmpRepo, config), "utf8")).toBe(saved);

    fs.rmSync(path.join(tmpRepo, "second.test.cjs"));
    const next = runTestCountGuard({ repoRoot: tmpRepo, config });
    expect(next.ok).toBe(false);
    expect(next.reasons.join("\n")).toContain("Passing test count dropped: 2 -> 1");
    const held = await handleClaudeHook("stop", { session_id: "s1", cwd: tmpRepo });
    expect(held.exitCode).toBe(2);
    expect(held.stderr).toContain("Passing test count dropped: 2 -> 1");
  });

  it("never saves a run that exits nonzero or reports failures, even forced", () => {
    const script = path.join(tmpRepo, "runner.mjs");
    const config = pin(`node ${JSON.stringify(script)}`);
    fs.writeFileSync(script, `console.log("Tests  2 passed (2)");\n`);
    expect(runTestCountGuard({ repoRoot: tmpRepo, config }).ok).toBe(true);
    const saved = fs.readFileSync(getTestBaselinePath(tmpRepo, config), "utf8");

    for (const body of [`console.log("Tests  1 failed | 1 passed (2)");`, `console.log("Tests  1 passed (1)");\nprocess.exitCode = 1;`]) {
      fs.writeFileSync(script, `${body}\n`);
      expect(runTestCountGuard({ repoRoot: tmpRepo, config, updateBaseline: true, allowDrop: true }).ok).toBe(false);
    }
    expect(fs.readFileSync(getTestBaselinePath(tmpRepo, config), "utf8")).toBe(saved);
  });

  it("lets --allow-drop pass a measured drop without saving it, and saves it with --update-baseline", () => {
    const config = pin("node --test --test-reporter=spec");
    writeNodeTest("first");
    writeNodeTest("second");
    expect(runTestCountGuard({ repoRoot: tmpRepo, config }).ok).toBe(true);
    const saved = fs.readFileSync(getTestBaselinePath(tmpRepo, config), "utf8");

    fs.rmSync(path.join(tmpRepo, "second.test.cjs"));
    expect(runTestCountGuard({ repoRoot: tmpRepo, config, allowDrop: true }).ok).toBe(true);
    expect(fs.readFileSync(getTestBaselinePath(tmpRepo, config), "utf8")).toBe(saved);
    expect(runTestCountGuard({ repoRoot: tmpRepo, config, allowDrop: true, updateBaseline: true }).ok).toBe(true);
    expect(runTestCountGuard({ repoRoot: tmpRepo, config })).toMatchObject({ ok: true, baseline: { passed: 1 } });
  });

  it("keeps raw runner output out of the missing-summary block, but not out of an ordinary failure", async () => {
    const script = path.join(tmpRepo, "runner.mjs");
    const command = `node ${JSON.stringify(script)}`;
    const config = pin(command);
    fs.writeFileSync(script, `console.log("Tests  2 passed (2)");\n`);
    expect(runTestCountGuard({ repoRoot: tmpRepo, config }).ok).toBe(true);

    const junit = `<testcase name="refund for jane@example.com" file="/Users/jane/private/refund.test.cjs"/>`;
    fs.writeFileSync(script, `console.log(${JSON.stringify(junit)});\n`);
    const blocked = formatTestGuardFailure(runTestCountGuard({ repoRoot: tmpRepo, config }));
    expect(blocked).toContain(command);
    expect(blocked).toMatch(/saved count of 2 passing.*spec or TAP summary/);
    expect(blocked).not.toMatch(/jane/);
    const held = await handleClaudeHook("stop", { session_id: "s1", cwd: tmpRepo });
    expect(held.exitCode).toBe(2);
    expect(held.stderr).toMatch(/saved count of 2 passing/);
    expect(held.stderr).not.toMatch(/jane/);

    fs.writeFileSync(script, `console.log(${JSON.stringify(junit)});\nprocess.exitCode = 1;\n`);
    expect(formatTestGuardFailure(runTestCountGuard({ repoRoot: tmpRepo, config }))).toContain(junit);
  });

  it("keeps exit-code-only behavior for an unreadable summary when no count is saved", () => {
    const script = path.join(tmpRepo, "runner.mjs");
    const config = pin(`node ${JSON.stringify(script)}`);
    fs.writeFileSync(script, `console.log("all good");\n`);
    expect(runTestCountGuard({ repoRoot: tmpRepo, config })).toMatchObject({ ok: true, counts: null, baseline: null });

    fs.writeFileSync(script, `console.log("all good");\nprocess.exit(1);\n`);
    const failed = runTestCountGuard({ repoRoot: tmpRepo, config });
    expect(failed.ok).toBe(false);
    expect(failed.reasons).toEqual([expect.stringContaining("exited with code 1")]);
    expect(fs.existsSync(getTestBaselinePath(tmpRepo, config))).toBe(false);
  });
});
