import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it, expect, afterEach } from "vitest";
import { HarnessConfig, caseKey, diffAgainstBase, parseTapCases, parseVitestJsonCases, runTestFiles } from "../src/eval/harness.js";

describe("per-case test result parsers", () => {
  it("reads AVA TAP: pass, fail, skip and todo per case, ignoring diagnostics and the plan", () => {
    const tap = [
      "TAP version 13",
      "# retry › works",
      "ok 1 - retry › works",
      "not ok 2 - hooks - beforeRetry gets the count",
      "  ---",
      "    name: AssertionError",
      "    message: not ok 9 - this is diagnostic text",
      "  ...",
      "ok 3 - needs a browser # SKIP",
      "not ok 4 - later # TODO",
      "ok 5 - fixes #123 without a directive",
      "",
      "1..5",
      "# tests 5",
      "# pass 2",
    ].join("\n");

    expect(parseTapCases(tap)).toEqual([
      ["retry › works", "pass"],
      ["hooks - beforeRetry gets the count", "fail"],
      ["needs a browser", "skip"],
      ["later", "skip"],
      ["fixes #123 without a directive", "pass"],
    ]);
  });

  it("reads the vitest JSON reporter: one entry per assertion across files", () => {
    const report = {
      testResults: [
        {
          assertionResults: [
            { fullName: "etag strips weak prefix", status: "passed" },
            { fullName: "etag keeps header case", status: "failed" },
          ],
        },
        {
          assertionResults: [
            { fullName: "cors is pending", status: "pending" },
            { fullName: "cors todo", status: "todo" },
            { fullName: "cors skipped", status: "skipped" },
          ],
        },
      ],
    };

    expect(parseVitestJsonCases(JSON.stringify(report))).toEqual([
      ["etag strips weak prefix", "pass"],
      ["etag keeps header case", "fail"],
      ["cors is pending", "skip"],
      ["cors todo", "skip"],
      ["cors skipped", "skip"],
    ]);
  });

  it("keys a case by file and title without storing the hidden title", () => {
    expect(caseKey("test/a.ts", "secret title")).toBe(caseKey("test/a.ts", "secret title"));
    expect(caseKey("test/a.ts", "secret title")).not.toBe(caseKey("test/b.ts", "secret title"));
    expect(caseKey("test/a.ts", "secret title")).not.toBe(caseKey("test/a.ts", "other title"));
    expect(caseKey("test/a.ts", "secret title")).not.toContain("secret");
  });
});

describe("runTestFiles", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  // The "test runner" prints the file, so each fixture file is its own TAP output.
  const harness: HarnessConfig = { install: "true", depFiles: [], testCommand: "cat {file}", reporter: "tap", runFiles: ["test/*.tap"] };

  function workspace(files: Record<string, string>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-harness-"));
    dirs.push(root);
    const ws = path.join(root, "repo");
    fs.mkdirSync(path.join(ws, "test"), { recursive: true });
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(ws, name), content);
    return ws;
  }

  it("scores each case per file and lets a failure win over a passing duplicate title", async () => {
    const ws = workspace({
      "test/a.tap": "ok 1 - parses\nok 2 - retries\nnot ok 3 - retries\n",
      "test/b.tap": "ok 1 - parses\n",
    });

    const run = await runTestFiles(ws, harness, ["test/a.tap", "test/b.tap"]);

    expect(run.errors).toEqual([]);
    expect(run.cases).toEqual({
      [caseKey("test/a.tap", "parses")]: "pass",
      [caseKey("test/a.tap", "retries")]: "fail",
      [caseKey("test/b.tap", "parses")]: "pass",
    });
  });

  it("reports a file that produced no cases as an error instead of a silent pass", async () => {
    const ws = workspace({ "test/broken.tap": "SyntaxError: cannot load test file\n" });

    const run = await runTestFiles(ws, harness, ["test/broken.tap", "test/missing.tap"]);

    expect(run.cases).toEqual({});
    expect(run.errors).toHaveLength(2);
    expect(run.errors[0]).toContain("test/broken.tap");
    expect(run.errors[1]).toContain("test/missing.tap");
  });
});

describe("diffAgainstBase", () => {
  it("returns a patch git can apply when the last hunk ends on a blank context line", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-diff-")));
    const run = (cwd: string, ...args: string[]): string =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd, encoding: "utf8" });
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n\n");
    run(repo, "init", "-q");
    run(repo, "add", "-A");
    run(repo, "commit", "-q", "-m", "base");
    const base = run(repo, "rev-parse", "HEAD").trim();

    const ws = path.join(dir, "ws");
    fs.mkdirSync(ws);
    fs.writeFileSync(path.join(ws, "a.txt"), "one\nTWO\n\n");
    const { patch, files } = diffAgainstBase(repo, base, ws, path.join(dir, "diff.git"));

    expect(files).toEqual(["a.txt"]);
    expect(patch.endsWith("\n")).toBe(true);
    execFileSync("git", ["apply", "--check", "-"], { cwd: repo, input: patch });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
