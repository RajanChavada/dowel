import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, execSync, spawn } from "node:child_process";
import { isTestFilePath } from "../capture/github-pr.js";

/** Fixed chronological split written by the coordinator (bench/splits/<name>.json). */
export interface SplitManifest {
  repo: string;
  cutoff: string;
  h1HeadSha: string;
  h2Candidates: Array<{ number: number; mergedAt: string; mergeCommitSha: string }>;
}

/** Harness-owned per-repo test recipe (bench/splits/<name>.harness.json). */
export interface HarnessConfig {
  /** Shell command run in a full export of a commit; node_modules is cached per depFiles hash. */
  install: string;
  depFiles: string[];
  /** Shell command run once per test file. `{file}` and `{out}` are substituted. */
  testCommand: string;
  reporter: "tap" | "vitest-json";
  /** Globs of test files the harness can run. PR test files outside them are overlaid but not scored. */
  runFiles: string[];
  /** Globs of test files that need an environment the harness does not provide (e.g. browsers). */
  skipFiles?: string[];
}

export interface SplitPr {
  number: number;
  mergedAt: string;
  mergeCommitSha: string;
  /** First parent of the merge commit: the real pre-PR tree, also for squash merges. */
  baseSha: string;
  title: string;
  changedFiles: string[];
  testFiles: string[];
  deletedFiles: string[];
}

export type CaseStatus = "pass" | "fail" | "skip";

export interface TestRun {
  /** Keyed by caseKey(file, title). Titles are hashed so hidden test names never reach disk or logs. */
  cases: Record<string, CaseStatus>;
  errors: string[];
  log: string;
}

export function siblingPath(splitPath: string, kind: string): string {
  return splitPath.replace(/\.json$/, `.${kind}.json`);
}

export function loadSplitManifest(splitPath: string): SplitManifest {
  return JSON.parse(fs.readFileSync(splitPath, "utf8")) as SplitManifest;
}

export function loadSplit(splitPath: string): { split: SplitManifest; harness: HarnessConfig; name: string } {
  const split = loadSplitManifest(splitPath);
  const harness = JSON.parse(fs.readFileSync(siblingPath(splitPath, "harness"), "utf8")) as HarnessConfig;
  return { split, harness, name: path.basename(splitPath, ".json") };
}

export function git(repoRoot: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 200 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: env ?? process.env,
  }).trimEnd();
}

/** The default branch as the remote has it, or the local checkout when there is no remote. */
export function defaultBranchRef(repoRoot: string): string {
  try {
    git(repoRoot, ["rev-parse", "--verify", "--quiet", "origin/HEAD"]);
    return "origin/HEAD";
  } catch {
    return "HEAD";
  }
}

/** Resolves a split candidate against the local clone. Throws when the commit is missing. */
export function describeSplitPr(repoRoot: string, cand: SplitManifest["h2Candidates"][number]): SplitPr {
  const baseSha = git(repoRoot, ["rev-parse", "--verify", `${cand.mergeCommitSha}^1`]);
  const changedFiles: string[] = [];
  const deletedFiles: string[] = [];
  for (const line of git(repoRoot, ["diff", "--name-status", "--no-renames", baseSha, cand.mergeCommitSha]).split("\n")) {
    const [status, file] = line.split("\t");
    if (!file) continue;
    changedFiles.push(file);
    if (status === "D") deletedFiles.push(file);
  }
  return {
    ...cand,
    baseSha,
    title: git(repoRoot, ["log", "-1", "--format=%s", cand.mergeCommitSha]),
    changedFiles,
    testFiles: changedFiles.filter(isTestFilePath),
    deletedFiles,
  };
}

export function spawnAsync(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs?: number; shell?: boolean; env?: NodeJS.ProcessEnv },
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    // detached: own process group, so a timeout kills the whole tree (test servers, nested agents)
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: options.shell ?? false,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const killGroup = (sig: NodeJS.Signals): void => {
      try {
        process.kill(-child.pid!, sig);
      } catch {
        // already gone
      }
    };

    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killGroup("SIGTERM");
          setTimeout(() => killGroup("SIGKILL"), 3000);
        }, options.timeoutMs)
      : null;

    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ exitCode: timedOut ? 124 : (code ?? 1), stdout, stderr, timedOut });
    });

    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      resolve({ exitCode: 1, stdout, stderr: err.message, timedOut });
    });
  });
}

export async function runPool<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;

  const runWorker = async (): Promise<void> => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx]);
    }
  };

  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

function exportTree(repoRoot: string, sha: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  const tarBuf = execFileSync("git", ["archive", "--format=tar", sha], {
    cwd: repoRoot,
    maxBuffer: 500 * 1024 * 1024,
  });
  execFileSync("tar", ["-xf", "-", "-C", destDir], { input: tarBuf });
}

/**
 * Installs dependencies matching the commit's own manifest (not HEAD's) and caches node_modules
 * by manifest hash. Only node_modules is kept, so no H2 source lands in the cache.
 */
export function ensureDeps(repoRoot: string, sha: string, harness: HarnessConfig, depsRoot: string): string {
  const hash = crypto.createHash("sha1").update(harness.install);
  for (const f of harness.depFiles) hash.update(`\0${f}\0${git(repoRoot, ["show", `${sha}:${f}`])}`);
  const dest = path.join(depsRoot, hash.digest("hex").slice(0, 12));
  if (fs.existsSync(dest)) return dest;

  fs.mkdirSync(depsRoot, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(depsRoot, "tmp-"));
  try {
    exportTree(repoRoot, sha, tmp);
    execSync(harness.install, { cwd: tmp, stdio: "pipe", timeout: 15 * 60_000 });
    fs.renameSync(path.join(tmp, "node_modules"), dest);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return dest;
}

/**
 * Faithful copy of a commit without git history, with its own copy of node_modules
 * (copy-on-write clone, so an agent running `npm install` cannot corrupt the shared cache).
 * Returns `root` (scratch area for hook logs etc.) and `ws` (the repo the agent works in).
 */
export function createWorkspace(repoRoot: string, sha: string, nodeModules: string): { root: string; ws: string } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-ws-")));
  const ws = path.join(root, "repo");
  exportTree(repoRoot, sha, ws);
  const dest = path.join(ws, "node_modules");
  try {
    execFileSync("cp", ["-cR", nodeModules, dest], { stdio: "pipe" });
  } catch {
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(nodeModules, dest, { recursive: true, verbatimSymlinks: true });
  }
  return { root, ws };
}

/** Puts the PR's test-path files into the workspace exactly as they are at the merge commit. */
export function overlayTestFiles(
  repoRoot: string,
  mergeSha: string,
  testFiles: string[],
  deletedFiles: string[],
  ws: string,
): void {
  for (const tf of testFiles) {
    const outPath = path.join(ws, tf);
    if (deletedFiles.includes(tf)) {
      fs.rmSync(outPath, { force: true });
      continue;
    }
    const content = execFileSync("git", ["show", `${mergeSha}:${tf}`], { cwd: repoRoot, maxBuffer: 50 * 1024 * 1024 });
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content);
  }
}

export function caseKey(file: string, title: string): string {
  return `${file}#${crypto.createHash("sha1").update(title).digest("hex").slice(0, 12)}`;
}

export function parseTapCases(tap: string): Array<[string, CaseStatus]> {
  const out: Array<[string, CaseStatus]> = [];
  for (const m of tap.matchAll(/^(not ok|ok) \d+ - (.*)$/gm)) {
    const directive = /\s# (?:SKIP|TODO)\b/i.exec(m[2]);
    const title = directive ? m[2].slice(0, directive.index) : m[2];
    out.push([title.trim(), directive ? "skip" : m[1] === "ok" ? "pass" : "fail"]);
  }
  return out;
}

export function parseVitestJsonCases(json: string): Array<[string, CaseStatus]> {
  const report = JSON.parse(json) as {
    testResults: Array<{ assertionResults: Array<{ fullName: string; status: string }> }>;
  };
  return report.testResults.flatMap((tr) =>
    tr.assertionResults.map((a): [string, CaseStatus] => [
      a.fullName,
      a.status === "passed" ? "pass" : a.status === "failed" ? "fail" : "skip",
    ]),
  );
}

/** Runs only the given test files, one process per file, and returns per-case status. */
export async function runTestFiles(ws: string, harness: HarnessConfig, files: string[]): Promise<TestRun> {
  const run: TestRun = { cases: {}, errors: [], log: "" };
  const outFile = path.join(path.dirname(ws), "test-report.json");

  for (const file of files) {
    fs.rmSync(outFile, { force: true });
    const cmd = harness.testCommand.replaceAll("{file}", `'${file}'`).replaceAll("{out}", `'${outFile}'`);
    const res = await spawnAsync(cmd, [], { cwd: ws, shell: true, timeoutMs: 10 * 60_000 });
    run.log += `$ ${cmd}\n[exit ${res.exitCode}]\n${res.stdout.slice(-20_000)}\n${res.stderr.slice(-5_000)}\n`;

    let cases: Array<[string, CaseStatus]> = [];
    try {
      cases = harness.reporter === "tap" ? parseTapCases(res.stdout) : parseVitestJsonCases(fs.readFileSync(outFile, "utf8"));
    } catch {
      // no report written: counted as a file error below
    }
    if (res.timedOut) run.errors.push(`${file}: timed out`);
    else if (cases.length === 0) run.errors.push(`${file}: no test cases reported (exit ${res.exitCode})`);

    for (const [title, status] of cases) {
      const key = caseKey(file, title);
      // duplicate titles in one file: any failure wins
      if (run.cases[key] !== "fail") run.cases[key] = status;
    }
  }
  return run;
}

/**
 * Diffs the workspace against the base commit using a throwaway git dir that borrows the
 * benchmark clone's objects. The workspace itself never gets a .git, and .gitignore is honoured.
 */
export function diffAgainstBase(
  repoRoot: string,
  baseSha: string,
  ws: string,
  gitDir: string,
): { files: string[]; added: number; deleted: number; patch: string } {
  if (!gitDir || typeof gitDir !== "string") {
    throw new Error("diffAgainstBase requires a non-empty gitDir path");
  }
  execFileSync("git", ["init", "--bare", "--quiet", gitDir], { stdio: "pipe" });
  const commonDir = path.resolve(repoRoot, git(repoRoot, ["rev-parse", "--git-common-dir"]));
  fs.writeFileSync(path.join(gitDir, "objects", "info", "alternates"), `${path.join(commonDir, "objects")}\n`);
  fs.writeFileSync(path.join(gitDir, "info", "exclude"), "node_modules\n.context\n.claude\n.mcp.json\n");

  const env = { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: ws };
  git(ws, ["read-tree", baseSha], env);
  git(ws, ["add", "-A"], env);

  const files: string[] = [];
  let added = 0;
  let deleted = 0;
  for (const line of git(ws, ["diff", "--cached", "--numstat", "--no-renames", baseSha], env).split("\n")) {
    const [a, d, file] = line.split("\t");
    if (!file) continue;
    files.push(file);
    added += Number(a) || 0;
    deleted += Number(d) || 0;
  }
  // read untrimmed: git() strips trailing whitespace, which can cut a hunk's last blank context line
  // and the final newline, and `git apply` then rejects the patch as corrupt
  const patch = execFileSync("git", ["diff", "--cached", "--no-renames", baseSha], {
    cwd: ws,
    env,
    encoding: "utf8",
    maxBuffer: 200 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { files, added, deleted, patch };
}
