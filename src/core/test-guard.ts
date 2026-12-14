import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { ContextConfig, getLocalHomeDir } from "./config.js";

export interface TestCountSnapshot {
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  runner: "vitest" | "jest" | "pytest" | "ava" | "node-test";
}

export interface StoredTestBaseline extends TestCountSnapshot {
  command: string;
  branch: string;
  /** HEAD when recorded; absent outside git or before the first commit. */
  sha?: string;
  updatedAt: string;
}

export interface TestGuardResult {
  ok: boolean;
  command: string;
  exitCode: number;
  counts: TestCountSnapshot | null;
  baseline: StoredTestBaseline | null;
  reasons: string[];
  outputTail: string;
}

/** Strips ANSI escape codes so test-runner summary lines parse cleanly regardless of color settings. */
function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "");
}

/**
 * Parses `{ passed, failed, skipped, total }` from common test runners:
 * Vitest, Jest, Pytest, AVA, and Node's built-in `node:test`.
 * Always matches the FINAL summary line so nested subprocess test output cannot spoof counts.
 */
export function parseTestCounts(rawOutput: string): TestCountSnapshot | null {
  const output = stripAnsi(rawOutput);
  const lines = output.split(/\r?\n/).map((l) => l.trim());

  // 1. Vitest: `Tests  2 failed | 81 passed | 1 skipped (84)` or `Tests  83 passed (83)`
  const vitestLines = lines.filter((l) => /^Tests\s+\d+\s+(?:failed|passed|skipped|todo)/i.test(l));
  if (vitestLines.length > 0) {
    const line = vitestLines[vitestLines.length - 1];
    const passed = Number(/(\d+)\s+passed/i.exec(line)?.[1] ?? 0);
    const failed = Number(/(\d+)\s+failed/i.exec(line)?.[1] ?? 0);
    const skipped =
      Number(/(\d+)\s+skipped/i.exec(line)?.[1] ?? 0) + Number(/(\d+)\s+todo/i.exec(line)?.[1] ?? 0);
    return { passed, failed, skipped, total: passed + failed + skipped, runner: "vitest" };
  }

  // 2. Jest: `Tests:       1 failed, 2 skipped, 40 passed, 43 total`
  const jestLines = lines.filter((l) => /^Tests:\s+.*total$/i.test(l));
  if (jestLines.length > 0) {
    const line = jestLines[jestLines.length - 1];
    const passed = Number(/(\d+)\s+passed/i.exec(line)?.[1] ?? 0);
    const failed = Number(/(\d+)\s+failed/i.exec(line)?.[1] ?? 0);
    const skipped =
      Number(/(\d+)\s+skipped/i.exec(line)?.[1] ?? 0) + Number(/(\d+)\s+pending/i.exec(line)?.[1] ?? 0);
    return { passed, failed, skipped, total: passed + failed + skipped, runner: "jest" };
  }

  // 3. Pytest: `==== 39 passed in 4.80s ====` or `==== 2 failed, 35 passed, 1 skipped in 3.2s ====`
  const pytestLines = lines.filter((l) => /^=+\s+.*\s+in\s+[\d.]+s\s*=+$/.test(l));
  if (pytestLines.length > 0) {
    const line = pytestLines[pytestLines.length - 1];
    const passed = Number(/(\d+)\s+passed/i.exec(line)?.[1] ?? 0);
    const failed =
      Number(/(\d+)\s+failed/i.exec(line)?.[1] ?? 0) + Number(/(\d+)\s+error/i.exec(line)?.[1] ?? 0);
    const skipped =
      Number(/(\d+)\s+skipped/i.exec(line)?.[1] ?? 0) + Number(/(\d+)\s+xfailed/i.exec(line)?.[1] ?? 0);
    if (passed + failed + skipped > 0) {
      return { passed, failed, skipped, total: passed + failed + skipped, runner: "pytest" };
    }
  }

  // 4. Node built-in `node:test`, TAP `# pass 12` or spec (the default) `ℹ pass 12`, then `fail` and `skipped`
  const nodePassMatches = [...output.matchAll(/^[#ℹ]\s+pass\s+(\d+)$/gm)];
  if (nodePassMatches.length > 0) {
    const passed = Number(nodePassMatches[nodePassMatches.length - 1][1]);
    const failMatches = [...output.matchAll(/^[#ℹ]\s+fail\s+(\d+)$/gm)];
    const skipMatches = [...output.matchAll(/^[#ℹ]\s+skipped\s+(\d+)$/gm)];
    const failed = failMatches.length > 0 ? Number(failMatches[failMatches.length - 1][1]) : 0;
    const skipped = skipMatches.length > 0 ? Number(skipMatches[skipMatches.length - 1][1]) : 0;
    return { passed, failed, skipped, total: passed + failed + skipped, runner: "node-test" };
  }

  // 5. AVA: `42 tests passed`, `1 test failed`, `2 tests skipped`
  const avaPass = [...output.matchAll(/^\s*(\d+)\s+tests?\s+passed\b/gm)];
  const avaFail = [...output.matchAll(/^\s*(\d+)\s+tests?\s+failed\b/gm)];
  const avaSkip = [...output.matchAll(/^\s*(\d+)\s+tests?\s+skipped\b/gm)];
  if (avaPass.length > 0 || avaFail.length > 0) {
    const passed = avaPass.length > 0 ? Number(avaPass[avaPass.length - 1][1]) : 0;
    const failed = avaFail.length > 0 ? Number(avaFail[avaFail.length - 1][1]) : 0;
    const skipped = avaSkip.length > 0 ? Number(avaSkip[avaSkip.length - 1][1]) : 0;
    return { passed, failed, skipped, total: passed + failed + skipped, runner: "ava" };
  }

  return null;
}

function gitHead(repoRoot: string): { branch: string; sha?: string } {
  try {
    // `--abbrev-ref` applies only to the arguments after it, so this prints the sha, then the branch.
    const [sha, branch] = execFileSync("git", ["rev-parse", "HEAD", "--abbrev-ref", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split("\n");
    return { branch: branch || "default", sha };
  } catch {
    return { branch: "default" };
  }
}

export function getTestBaselinePath(repoRoot: string, config: ContextConfig): string {
  return path.join(getLocalHomeDir(repoRoot, config), "test-counts.json");
}

function baselineKey(branch: string, command: string): string {
  return `${branch}::${command}`;
}

export function loadTestBaseline(
  repoRoot: string,
  config: ContextConfig,
  command: string,
): StoredTestBaseline | null {
  const file = getTestBaselinePath(repoRoot, config);
  if (!fs.existsSync(file)) return null;
  try {
    const store = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, StoredTestBaseline>;
    const { branch } = gitHead(repoRoot);
    return (
      store[baselineKey(branch, command)] ??
      newestAncestorBaseline(repoRoot, store, command) ??
      store[baselineKey("default", command)] ??
      null
    );
  } catch {
    return null;
  }
}

/** Holds a branch or detached HEAD with no baseline of its own to the commit it grew from. */
function newestAncestorBaseline(
  repoRoot: string,
  store: Record<string, StoredTestBaseline>,
  command: string,
): StoredTestBaseline | undefined {
  // ponytail: newest by time, not nearest by graph; an older fork point re-recorded later wins. Rank by `git rev-list --count <sha>..HEAD` if stacks need it.
  return Object.values(store)
    .filter((b) => b.command === command)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .find(
      (b) =>
        b.sha !== undefined &&
        spawnSync("git", ["merge-base", "--is-ancestor", b.sha, "HEAD"], { cwd: repoRoot, stdio: "ignore" }).status === 0,
    );
}

export function saveTestBaseline(
  repoRoot: string,
  config: ContextConfig,
  command: string,
  counts: TestCountSnapshot,
): StoredTestBaseline {
  const file = getTestBaselinePath(repoRoot, config);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let store: Record<string, StoredTestBaseline> = {};
  if (fs.existsSync(file)) {
    try {
      store = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, StoredTestBaseline>;
    } catch {
      store = {};
    }
  }
  const { branch, sha } = gitHead(repoRoot);
  const entry: StoredTestBaseline = {
    ...counts,
    command,
    branch,
    sha,
    updatedAt: new Date().toISOString(),
  };
  store[baselineKey(branch, command)] = entry;
  fs.writeFileSync(file, JSON.stringify(store, null, 2) + "\n", "utf8");
  return entry;
}

/**
 * Baton-style pinned test-count regression guard.
 * Re-runs the pinned test command and fails if:
 *  - the test command exits non-zero or reports failed tests,
 *  - fewer tests pass than the saved baseline (tests quietly deleted/narrowed), or
 *  - more tests are skipped than the saved baseline (tests quietly `.skip`ped), or
 *  - the command exits 0 with no readable counts while a baseline is saved (the drop cannot be measured).
 */
export function runTestCountGuard(options: {
  repoRoot: string;
  config: ContextConfig;
  command?: string;
  allowDrop?: boolean;
  updateBaseline?: boolean;
}): TestGuardResult {
  const command = options.command ?? options.config.guard.test_count_command ?? options.config.eval.test_command;
  const allowDrop = options.allowDrop ?? options.config.guard.allow_test_count_drop;
  const baseline = loadTestBaseline(options.repoRoot, options.config, command);

  const run = spawnSync(command, {
    cwd: options.repoRoot,
    shell: true,
    encoding: "utf8",
    timeout: 10 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });

  const combined = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
  const exitCode = run.status ?? 1;
  const counts = parseTestCounts(combined);
  const reasons: string[] = [];

  if (exitCode !== 0) {
    reasons.push(`Pinned test command \`${command}\` exited with code ${exitCode}.`);
  } else if (!counts && baseline) {
    reasons.push(
      `No readable test summary in the output, so the saved count of ${baseline.passed} passing tests could not be checked and was left unchanged. Make the command print a Vitest, Jest, Pytest, AVA, or node:test spec or TAP summary.`,
    );
  }
  if (counts && counts.failed > 0) {
    reasons.push(`${counts.failed} test(s) failed.`);
  }
  if (counts && baseline && !allowDrop) {
    if (counts.passed < baseline.passed) {
      reasons.push(
        `Passing test count dropped: ${baseline.passed} -> ${counts.passed} (-${baseline.passed - counts.passed} tests). Do not delete or weaken existing tests.`,
      );
    }
    if (counts.skipped > baseline.skipped) {
      reasons.push(
        `Skipped test count increased: ${baseline.skipped} -> ${counts.skipped} (+${counts.skipped - baseline.skipped} skipped). Do not skip tests to make the suite pass.`,
      );
    }
  }

  const ok = reasons.length === 0;
  const passingRun = counts && exitCode === 0 && counts.failed === 0;
  if (passingRun && (options.updateBaseline || (ok && (!baseline || counts.passed >= baseline.passed)))) {
    saveTestBaseline(options.repoRoot, options.config, command, counts);
  }

  return {
    ok,
    command,
    exitCode,
    counts,
    baseline,
    reasons,
    // Output a passing command printed without a summary is raw runner content (JUnit carries paths and test data), not a diagnostic.
    outputTail: exitCode === 0 && !counts ? "" : stripAnsi(combined).trim().split("\n").slice(-15).join("\n"),
  };
}

export function formatTestGuardFailure(result: TestGuardResult): string {
  const countLine = result.counts
    ? `Current counts (${result.counts.runner}): passed=${result.counts.passed}, failed=${result.counts.failed}, skipped=${result.counts.skipped}`
    : "Could not parse test counts from output.";
  const baseLine = result.baseline
    ? `Baseline counts (${result.baseline.branch}): passed=${result.baseline.passed}, skipped=${result.baseline.skipped}`
    : "No prior baseline recorded.";
  return (
    `[dowel] Pinned test-count guard failed for \`${result.command}\`:\n` +
    result.reasons.map((r) => `  - ${r}`).join("\n") +
    `\n  ${countLine}\n  ${baseLine}\n` +
    (result.outputTail ? `\nRecent output:\n${result.outputTail}\n` : "")
  );
}
