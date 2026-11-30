import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContextConfigSchema, loadConfig, saveConfig } from "../src/core/config.js";
import { parseTestCounts, runTestCountGuard } from "../src/core/test-guard.js";
import { handleClaudeHook } from "../src/runtime/hooks.js";

describe("Baton-style pinned test-count regression guard", () => {
  let tmpRepo: string;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-test-guard-"));
    process.env.CTX_HOME = path.join(tmpRepo, ".ctx-home");
    process.env.CLAUDE_PROJECT_DIR = tmpRepo;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  });

  it("parses final summary counts across Vitest, Jest, Pytest, AVA, and node:test", () => {
    expect(parseTestCounts("Tests  83 passed (83)")).toEqual({
      passed: 83,
      failed: 0,
      skipped: 0,
      total: 83,
      runner: "vitest",
    });
    expect(parseTestCounts("Tests  2 failed | 79 passed | 2 skipped (83)")).toEqual({
      passed: 79,
      failed: 2,
      skipped: 2,
      total: 83,
      runner: "vitest",
    });
    expect(parseTestCounts("Tests:       1 failed, 2 skipped, 40 passed, 43 total")).toEqual({
      passed: 40,
      failed: 1,
      skipped: 2,
      total: 43,
      runner: "jest",
    });
    // Must pick the FINAL pytest summary line, ignoring inner subprocess pytest output
    expect(
      parseTestCounts("22 passed in 0.50s\n==== 2 failed, 35 passed, 1 skipped in 4.10s ===="),
    ).toEqual({
      passed: 35,
      failed: 2,
      skipped: 1,
      total: 38,
      runner: "pytest",
    });
    expect(parseTestCounts("  42 tests passed\n  2 tests skipped")).toEqual({
      passed: 42,
      failed: 0,
      skipped: 2,
      total: 44,
      runner: "ava",
    });
    expect(parseTestCounts("# pass 12\n# fail 0\n# skipped 1\n")).toEqual({
      passed: 12,
      failed: 0,
      skipped: 1,
      total: 13,
      runner: "node-test",
    });
  });

  it("blocks when passing tests drop or skipped tests increase, and holds Stop hook once", async () => {
    const script = path.join(tmpRepo, "fake-test.mjs");
    const cmd = `node ${JSON.stringify(script)}`;
    saveConfig(
      tmpRepo,
      ContextConfigSchema.parse({
        repo: "acme/guard-demo",
        guard: { test_count_command: cmd, allow_test_count_drop: false },
      }),
    );
    const config = loadConfig(tmpRepo);

    // Baseline green run: 20 passed, 0 skipped
    fs.writeFileSync(script, `console.log("Tests  20 passed (20)");\n`);
    const first = runTestCountGuard({ repoRoot: tmpRepo, config });
    expect(first.ok).toBe(true);
    expect(first.counts?.passed).toBe(20);

    // Agent quietly deletes 2 tests & skips 1 -> passes exit 0, but guard MUST catch it!
    fs.writeFileSync(script, `console.log("Tests  18 passed | 1 skipped (19)");\n`);
    const regressed = runTestCountGuard({ repoRoot: tmpRepo, config });
    expect(regressed.ok).toBe(false);
    expect(regressed.reasons.join("\n")).toContain("20 -> 18");
    expect(regressed.reasons.join("\n")).toContain("0 -> 1");

    // Stop hook holds with exitCode 2 on first stop, then allows stop when stop_hook_active=true
    const held = await handleClaudeHook("stop", { session_id: "s1", cwd: tmpRepo });
    expect(held.exitCode).toBe(2);
    expect(held.stderr).toContain("Passing test count dropped: 20 -> 18");
    expect(held.injected?.testGuardOk).toBe(false);

    const second = await handleClaudeHook("stop", { session_id: "s1", cwd: tmpRepo, stop_hook_active: true });
    expect(second.exitCode).toBe(0);
  });
});
