import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import picomatch from "picomatch";
import {
  CaseStatus,
  HarnessConfig,
  SplitManifest,
  createWorkspace,
  defaultBranchRef,
  describeSplitPr,
  ensureDeps,
  git,
  loadSplit,
  overlayTestFiles,
  runPool,
  runTestFiles,
  siblingPath,
} from "./harness.js";

export interface OraclePr {
  number: number;
  mergeCommitSha: string;
  baseSha: string;
  testFiles: string[];
  deletedTestFiles: string[];
  runFiles: string[];
  /** Test oracle verdict: tests pass at merge and at least one fails before the PR. */
  eligible: boolean;
  reason?: string;
  /** Characters of real task description (see specBodyText). Below MIN_SPEC_CHARS the PR is not replayed. */
  specChars?: number;
  /** Hashed case key -> status with the PR's tests at the merge commit (pass = passed twice). */
  mergeCases: Record<string, CaseStatus>;
  /** Same tests overlaid on the pre-PR tree. A key missing here did not run (e.g. file failed to load). */
  baseCases: Record<string, CaseStatus>;
  failToPass: number;
  passToPass: number;
}

export interface OracleFile {
  repo: string;
  prs: Record<string, OraclePr>;
}

export interface PrSpec {
  number: number;
  title: string;
  body: string;
  issues: Array<{ number: number; title: string; body: string }>;
}

/** Fewer characters of real description than this is not a task an agent can be scored on. */
const MIN_SPEC_CHARS = 100;
/** Issues referenced from the PR body beyond this count are ignored. */
const MAX_LINKED_ISSUES = 5;

/** Why a PR is not a replay task, or null when it is one. */
export function exclusionReason(o: OraclePr): string | null {
  if (!o.eligible) return o.reason ?? "unknown";
  if ((o.specChars ?? 0) < MIN_SPEC_CHARS) return `spec too thin to be a task (${o.specChars ?? 0} chars of description)`;
  return null;
}

export function failToPassKeys(o: OraclePr): string[] {
  return Object.keys(o.mergeCases).filter((k) => o.mergeCases[k] === "pass" && o.baseCases[k] !== "pass");
}

export function passToPassKeys(o: OraclePr): string[] {
  return Object.keys(o.mergeCases).filter((k) => o.mergeCases[k] === "pass" && o.baseCases[k] === "pass");
}

function readJson<T>(file: string, fallback: T): T {
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as T) : fallback;
}

function gh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 20 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * Real task statement: PR title + body + bodies of the issues it closes or references
 * ("Fixes #12", "See #34", issue URLs). Referenced pull requests are not followed.
 */
export function fetchPrSpec(ownerRepo: string, prNumber: number): PrSpec {
  const pr = JSON.parse(
    gh(["pr", "view", String(prNumber), "-R", ownerRepo, "--json", "title,body,closingIssuesReferences"]),
  ) as { title: string; body: string; closingIssuesReferences: Array<{ number: number }> };
  const body = pr.body ?? "";
  const referenced = [...body.matchAll(new RegExp(`(?:^|[\\s(])#(\\d+)\\b|github\\.com/${ownerRepo}/issues/(\\d+)`, "g"))].map((m) =>
    Number(m[1] ?? m[2]),
  );
  const numbers = [...new Set([...pr.closingIssuesReferences.map((i) => i.number), ...referenced])]
    .filter((n) => n !== prNumber)
    .slice(0, MAX_LINKED_ISSUES);

  const issues: PrSpec["issues"] = [];
  for (const number of numbers) {
    const issue = JSON.parse(gh(["api", `repos/${ownerRepo}/issues/${number}`])) as {
      title: string;
      body: string | null;
      pull_request?: unknown;
    };
    if (!issue.pull_request) issues.push({ number, title: issue.title, body: issue.body ?? "" });
  }
  return { number: prNumber, title: pr.title, body, issues };
}

/** Description text with template noise (HTML comments, task-list checkboxes) removed. */
export function specBodyText(spec: PrSpec): string {
  return [spec.body, ...spec.issues.map((i) => `${i.title}\n${i.body}`)]
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^\s*[-*] \[[ xX]\].*$/gm, "")
    .trim();
}

export function loadSpecs(splitPath: string): Record<string, PrSpec> {
  return readJson(siblingPath(splitPath, "specs"), {});
}

export function loadOracle(splitPath: string): OracleFile | null {
  return readJson<OracleFile | null>(siblingPath(splitPath, "oracle"), null);
}

async function oraclePr(
  repoRoot: string,
  cand: SplitManifest["h2Candidates"][number],
  harness: HarnessConfig,
  depsRoot: string,
  onDefaultBranch: Set<string>,
): Promise<OraclePr> {
  const pr = describeSplitPr(repoRoot, cand);
  const isRun = picomatch(harness.runFiles);
  const isSkip = harness.skipFiles?.length ? picomatch(harness.skipFiles) : () => false;
  const present = pr.testFiles.filter((f) => !pr.deletedFiles.includes(f));
  const runFiles = present.filter((f) => isRun(f) && !isSkip(f));

  const result: OraclePr = {
    number: pr.number,
    mergeCommitSha: pr.mergeCommitSha,
    baseSha: pr.baseSha,
    testFiles: pr.testFiles,
    deletedTestFiles: pr.testFiles.filter((f) => pr.deletedFiles.includes(f)),
    runFiles,
    eligible: false,
    mergeCases: {},
    baseCases: {},
    failToPass: 0,
    passToPass: 0,
  };
  const reject = (reason: string): OraclePr => ({ ...result, reason });

  if (!onDefaultBranch.has(pr.mergeCommitSha)) {
    return reject("merge commit is not on the default branch's first-parent history");
  }
  if (!pr.changedFiles.some((f) => !pr.testFiles.includes(f) && !/\.md$/i.test(f))) {
    return reject("no source change outside tests and docs");
  }
  if (runFiles.length === 0) {
    return reject(present.some((f) => isRun(f)) ? "only test files the harness cannot run (skipFiles)" : "no runnable test file");
  }

  // (a) merge commit: the PR's tests must run and pass, twice, or the environment/test is not trustworthy
  const merge = createWorkspace(repoRoot, pr.mergeCommitSha, ensureDeps(repoRoot, pr.mergeCommitSha, harness, depsRoot));
  try {
    for (let i = 0; i < 2; i++) {
      const run = await runTestFiles(merge.ws, harness, runFiles);
      for (const [k, s] of Object.entries(run.cases)) {
        if (result.mergeCases[k] !== "fail") result.mergeCases[k] = s;
      }
      const failed = Object.values(run.cases).filter((s) => s === "fail").length;
      if (run.errors.length > 0 || failed > 0) {
        return reject(
          `tests do not pass at merge commit (environment or flaky): ${failed} failing case(s), ${run.errors.length} file error(s)`,
        );
      }
    }
  } finally {
    fs.rmSync(merge.root, { recursive: true, force: true });
  }

  // (b) pre-PR tree with the PR's tests overlaid: something must fail
  const base = createWorkspace(repoRoot, pr.baseSha, ensureDeps(repoRoot, pr.baseSha, harness, depsRoot));
  try {
    overlayTestFiles(repoRoot, pr.mergeCommitSha, pr.testFiles, pr.deletedFiles, base.ws);
    result.baseCases = (await runTestFiles(base.ws, harness, runFiles)).cases;
  } finally {
    fs.rmSync(base.root, { recursive: true, force: true });
  }

  result.failToPass = failToPassKeys(result).length;
  result.passToPass = passToPassKeys(result).length;
  if (result.failToPass === 0) return reject("no fail-to-pass case (tests already pass before the PR)");
  return { ...result, eligible: true };
}

/**
 * $0-LLM fail-to-pass oracle over the H2 manifest. Decides which PRs are valid replay tasks and
 * which hidden test cases count. Results and specs are cached next to the split file.
 */
export async function runOracle(options: {
  repoRoot: string;
  splitPath: string;
  force?: boolean;
  prNumbers?: number[];
  concurrency?: number;
  onProgress?: (msg: string) => void;
}): Promise<OracleFile> {
  const { repoRoot, splitPath } = options;
  const { split, harness, name } = loadSplit(splitPath);
  const depsRoot = path.join(path.dirname(splitPath), ".deps", name);
  const oraclePath = siblingPath(splitPath, "oracle");
  const specsPath = siblingPath(splitPath, "specs");

  const oracle: OracleFile = loadOracle(splitPath) ?? { repo: split.repo, prs: {} };
  const specs = loadSpecs(splitPath);
  const todo = split.h2Candidates.filter(
    (c) => (!options.prNumbers || options.prNumbers.includes(c.number)) && (options.force || !oracle.prs[c.number]),
  );

  const onDefaultBranch = new Set(git(repoRoot, ["rev-list", "--first-parent", defaultBranchRef(repoRoot)]).split("\n"));

  // Installs are serialized up front so parallel workers only ever read the dependency cache.
  for (const c of todo) {
    for (const sha of [c.mergeCommitSha, `${c.mergeCommitSha}^1`]) {
      try {
        ensureDeps(repoRoot, sha, harness, depsRoot);
      } catch {
        // surfaces again, per PR, below
      }
    }
  }

  await runPool(todo, options.concurrency ?? 4, async (cand) => {
    let entry: OraclePr;
    try {
      entry = await oraclePr(repoRoot, cand, harness, depsRoot, onDefaultBranch);
    } catch (err) {
      entry = {
        number: cand.number,
        mergeCommitSha: cand.mergeCommitSha,
        baseSha: "",
        testFiles: [],
        deletedTestFiles: [],
        runFiles: [],
        eligible: false,
        reason: `harness error: ${(err instanceof Error ? err.message : String(err)).split("\n")[0].slice(0, 200)}`,
        mergeCases: {},
        baseCases: {},
        failToPass: 0,
        passToPass: 0,
      };
    }
    oracle.prs[cand.number] = entry;
    fs.writeFileSync(oraclePath, JSON.stringify(oracle, null, 2) + "\n", "utf8");
    options.onProgress?.(
      `PR #${cand.number}: ${entry.eligible ? `tests ok (${entry.failToPass} fail-to-pass, ${entry.passToPass} pass-to-pass)` : `excluded: ${entry.reason}`}`,
    );
  });

  // Specs are fetched once and cached, so replays are deterministic and offline.
  for (const cand of split.h2Candidates) {
    const entry = oracle.prs[cand.number];
    if (!entry) continue;
    specs[cand.number] ??= fetchPrSpec(split.repo, cand.number);
    entry.specChars = specBodyText(specs[cand.number]).length;
  }
  fs.writeFileSync(specsPath, JSON.stringify(specs, null, 2) + "\n", "utf8");
  fs.writeFileSync(oraclePath, JSON.stringify(oracle, null, 2) + "\n", "utf8");

  return oracle;
}
