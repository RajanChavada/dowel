import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it, expect, afterEach } from "vitest";
import { ContextConfigSchema, saveConfig } from "../src/core/config.js";
import { writeDeclarativeCheck } from "../src/engine/check-generator.js";
import { HarnessConfig, caseKey } from "../src/eval/harness.js";
import { AgentTaskRunner, ReplayTask, loadScorecard, runHeldOutPrReplay } from "../src/eval/replay.js";
import { createContextMcpServer } from "../src/runtime/mcp-server.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Dev",
      GIT_AUTHOR_EMAIL: "dev@example.com",
      GIT_COMMITTER_NAME: "Test Dev",
      GIT_COMMITTER_EMAIL: "dev@example.com",
    },
  }).trim();
}

const BUGGY = "export function formatList(items) { return items.map((x) => x.name).join(','); }\n";
const FIXED = "export function formatList(items) { if (items.length === 0) return 'empty'; return items.map((x) => x.name).join(','); }\n";
const FIXED_WITH_TODO = "const todo = () => {};\nexport function formatList(items) { todo(); return items.length === 0 ? 'none' : items.map((x) => x.name).join(','); }\n";
const TEST_FILE = "test/list.test.mjs";
// The PR's test file prints TAP itself, so the harness needs no test framework.
const HIDDEN_TEST = [
  "import { formatList } from '../src/list.mjs';",
  "const cases = [",
  "  ['handles an empty list', () => formatList([]) === 'empty'],",
  "  ['joins names', () => formatList([{ name: 'a' }, { name: 'b' }]) === 'a,b'],",
  "];",
  "cases.forEach(([title, run], i) => console.log(`${run() ? 'ok' : 'not ok'} ${i + 1} - ${title}`));",
].join("\n");

describe("Stage B held-out PR replay harness & MCP server factory", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  /** A benchmark repo with one merged PR (fix + hidden test) and an installed layer. */
  function benchRepo() {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-stageb-"));
    const depsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-stageb-deps-"));
    dirs.push(repo, depsRoot);

    git(repo, ["init", "-b", "main"]);
    fs.mkdirSync(path.join(repo, "src"));
    fs.writeFileSync(path.join(repo, "package.json"), '{ "name": "demo", "type": "module" }\n');
    fs.writeFileSync(path.join(repo, "src", "list.mjs"), BUGGY);
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "chore: initial repo"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);

    fs.mkdirSync(path.join(repo, "test"));
    fs.writeFileSync(path.join(repo, "src", "list.mjs"), FIXED);
    fs.writeFileSync(path.join(repo, TEST_FILE), HIDDEN_TEST);
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "feat: handle empty lists in formatList"]);
    const mergeCommitSha = git(repo, ["rev-parse", "HEAD"]);

    // the layer, as `ctx init` and mining leave it: untracked files next to the clone
    const config = ContextConfigSchema.parse({ repo: "acme/stageb-demo" });
    saveConfig(repo, config);
    fs.writeFileSync(path.join(repo, ".context", "always.md"), "- An empty list formats as `empty`.\n");
    fs.mkdirSync(path.join(repo, ".context", "evals"));
    fs.writeFileSync(path.join(repo, ".context", "evals", "notes.txt"), "eval results must never reach the agent\n");
    writeDeclarativeCheck(repo, {
      id: "no-todo-call",
      lessonId: "no-todo",
      scope: ["src/**/*.mjs"],
      exclude: [],
      severity: "error",
      description: "todo() must not ship",
      rule: { type: "ast_forbid_call", callee: "todo", message: "todo() must not ship" },
    });

    const harness: HarnessConfig = {
      install: "mkdir node_modules",
      depFiles: ["package.json"],
      testCommand: "node {file}",
      reporter: "tap",
      runFiles: ["test/*.mjs"],
    };
    const task: ReplayTask = {
      number: 7,
      baseSha,
      mergeCommitSha,
      testFiles: [TEST_FILE],
      deletedTestFiles: [],
      runFiles: [TEST_FILE],
      failToPass: [caseKey(TEST_FILE, "handles an empty list")],
      passToPass: [caseKey(TEST_FILE, "joins names")],
      prompt: "Format an empty list as `empty`.",
    };
    return { repo, depsRoot, config, harness, task };
  }

  it("runs both arms from the pre-PR tree, scores hidden cases per arm, and writes the scorecard", async () => {
    const { repo, depsRoot, config, harness, task } = benchRepo();

    const seen: Array<{ layer: boolean; git: boolean; hiddenTest: boolean; evals: boolean; source: string; prompt: string }> = [];
    // Simulated agent: only solves the task when the layer is in its workspace; the baseline ships a wrong fix.
    const runner: AgentTaskRunner = async ({ workspaceDir, taskPrompt }) => {
      const layer = fs.existsSync(path.join(workspaceDir, ".context", "always.md"));
      seen.push({
        layer,
        git: fs.existsSync(path.join(workspaceDir, ".git")),
        hiddenTest: fs.existsSync(path.join(workspaceDir, TEST_FILE)),
        evals: fs.existsSync(path.join(workspaceDir, ".context", "evals")),
        source: fs.readFileSync(path.join(workspaceDir, "src", "list.mjs"), "utf8"),
        prompt: taskPrompt,
      });
      fs.writeFileSync(path.join(workspaceDir, "src", "list.mjs"), layer ? FIXED : FIXED_WITH_TODO);
      return { costUsd: layer ? 0.105 : 0.1, timedOut: false, exitCode: 0, numTurns: 3, resultSubtype: "success" };
    };

    const { pairs, excluded, record } = await runHeldOutPrReplay({
      repoRoot: repo,
      config,
      harness,
      depsRoot,
      tasks: [task],
      agentName: "mock-agent",
      runner,
    });

    // both arms: same task, pre-PR source, no git history, no hidden test, no eval results
    expect(seen.map((s) => s.layer).sort()).toEqual([false, true]);
    for (const s of seen) {
      expect(s).toMatchObject({ git: false, hiddenTest: false, evals: false, source: BUGGY, prompt: task.prompt });
    }

    expect(excluded).toEqual([]);
    expect(pairs).toHaveLength(1);
    const { baseline, withLayer } = pairs[0];
    expect(baseline).toMatchObject({ f2pPassed: 0, f2pTotal: 1, p2pRegressions: 0, p2pTotal: 1, violationsByCheck: { "no-todo-call": 1 } });
    expect(withLayer).toMatchObject({ f2pPassed: 1, f2pTotal: 1, p2pRegressions: 0, p2pTotal: 1, violationsByCheck: {} });
    // the layer's own files are not counted as the agent's change
    expect(withLayer.changedFiles).toEqual(["src/list.mjs"]);

    expect(record.metrics).toMatchObject({
      pairedDiff: 1,
      hiddenTestPassBaseline: 0,
      hiddenTestPassWithLayer: 1,
      costPerRunDelta: 0.05,
      violationsByCheck: { "no-todo-call": { baseline: 1, withLayer: 0 } },
    });
    // one PR is never enough evidence for the gate
    expect(record.gateStatus).toBe("INSUFFICIENT_DATA");

    const card = loadScorecard(repo, config.repo);
    expect(card.runs).toHaveLength(1);
    expect(card.runs[0].gateStatus).toBe("INSUFFICIENT_DATA");
    expect(fs.existsSync(path.join(repo, ".context", "evals", card.runs[0].detailFile!))).toBe(true);
  });

  it("excludes a pair when the harness fails in one arm, instead of scoring that arm as 0", async () => {
    const { repo, depsRoot, config, harness, task } = benchRepo();

    const runner: AgentTaskRunner = async ({ workspaceDir }) => {
      if (fs.existsSync(path.join(workspaceDir, ".context"))) throw new Error("agent CLI not found");
      fs.writeFileSync(path.join(workspaceDir, "src", "list.mjs"), FIXED);
      return { costUsd: 0.1, timedOut: false, exitCode: 0, numTurns: 3, resultSubtype: "success" };
    };

    const { pairs, excluded, record } = await runHeldOutPrReplay({
      repoRoot: repo,
      config,
      harness,
      depsRoot,
      tasks: [task],
      agentName: "mock-agent",
      runner,
      writeScorecard: false,
    });

    expect(pairs).toEqual([]);
    expect(excluded).toEqual([{ prNumber: 7, baseline: null, withLayer: "agent CLI not found" }]);
    expect(record.heldOutPrCount).toBe(0);
    expect(record.metrics.excludedWithLayerOnly).toBe(1);
    expect(record.gate?.noOneSidedExclusions).toBe(false);
    expect(record.gateStatus).not.toBe("PASS");
  });

  it("creates the MCP server for a repo with a layer", () => {
    const { repo } = benchRepo();
    expect(createContextMcpServer(repo)).toBeDefined();
  });
});
