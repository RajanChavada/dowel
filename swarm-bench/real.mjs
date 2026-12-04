#!/usr/bin/env node
// Swarm benchmark on real multi-file PRs.
//   node swarm-bench/real.mjs <config.json> oracle
//   node swarm-bench/real.mjs <config.json> run <model> <maxSpendUsd> [prId,prId|all] [trials] [label] [arms]
// One real PR is split across the config's agents by path ownership. Each agent works in its own
// export of the PR's base commit (no .git). Arms: "isolated" (no channel), "shared" (ctx note,
// delivery on tool calls, hold at finish) and "seam" (shared, plus a typecheck of the merged work
// when an agent finishes, with one repair round). The agents' patches are merged with git, then the
// merged tree is build-checked and judged by the PR's own tests, which no agent saw.
// Everything a run writes goes under the config's outDir and tmpDir, so a private repo's data
// stays wherever its config says.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { agentEnv, claudeCliReplayRunner } from "../dist/eval/replay.js";
import { createWorkspace, diffAgainstBase, ensureDeps, loadSplit, overlayTestFiles, runTestFiles } from "../dist/eval/harness.js";
import { ownerOf } from "../dist/core/seam.js";

const [configPath, command, ...args] = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
// Paths in a config may be relative to this repo's root (bench/ is gitignored), so configs hold no machine paths.
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const abs = (p) => p && path.resolve(ROOT, p);
cfg.repo = abs(cfg.repo);
cfg.outDir = abs(cfg.outDir);
cfg.tmpDir = cfg.tmpDir ? abs(cfg.tmpDir) : path.join(os.tmpdir(), "ctx-swarm-real", cfg.name);
cfg.deps.split = abs(cfg.deps.split);
cfg.deps.nodeModules = abs(cfg.deps.nodeModules);
for (const c of cfg.deps.copies ?? []) c.from = abs(c.from);
const oraclePath = configPath.replace(/\.json$/, ".oracle.json");
fs.mkdirSync(cfg.tmpDir, { recursive: true });
process.env.TMPDIR = cfg.tmpDir; // createWorkspace puts checkouts under os.tmpdir()

const harness = { testCommand: cfg.testCommand, reporter: cfg.reporter };
const sh = (cmd, cwd, timeout = 30 * 60_000) => spawnSync(cmd, { cwd, shell: true, encoding: "utf8", timeout, maxBuffer: 1 << 28 });
const git = (cwd, ...a) => spawnSync("git", ["-c", "user.name=swarm", "-c", "user.email=swarm@localhost", ...a], { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
const clone = (from, to, symlinkNm = true) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.rmSync(to, { recursive: true, force: true });
  if (symlinkNm && path.basename(to) === "node_modules") {
    fs.symlinkSync(from, to, "dir");
  } else {
    execFileSync("cp", ["-cR", from, to], { stdio: "pipe" });
  }
};
const discard = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const jsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const isTest = (file) => new RegExp(cfg.testPathPattern).test(file);

/** node_modules for a commit: installed and cached by the split's harness, or a directory the config names. */
function rootNodeModules(sha) {
  if (!cfg.deps.split) return cfg.deps.nodeModules;
  const { harness: h, name } = loadSplit(cfg.deps.split);
  return ensureDeps(cfg.repo, sha, h, path.join(path.dirname(cfg.deps.split), ".deps", name));
}
/** Other installed or built directories a tree needs (workspace node_modules, build output). */
function addCopies(ws, symlinkNm = true) {
  for (const { from, to } of cfg.deps.copies ?? []) clone(from, path.join(ws, to), symlinkNm);
}
function checkout(sha) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(cfg.tmpDir, "ctx-ws-")));
  const ws = path.join(root, "repo");
  fs.mkdirSync(ws, { recursive: true });
  const arch = spawnSync("git", ["archive", "--format=tar", sha], { cwd: cfg.repo, maxBuffer: 1 << 28 });
  if (arch.status !== 0) throw new Error(`git archive failed: ${arch.stderr}`);
  spawnSync("tar", ["-xf", "-", "-C", ws], { input: arch.stdout });
  const nm = rootNodeModules(sha);
  if (nm) clone(nm, path.join(ws, "node_modules"));
  addCopies(ws);
  return { root, ws };
}

/** Every build command must exit 0. Returns the first failure's output tail. */
function buildCheck(ws) {
  for (const cmd of cfg.buildCheck) {
    const r = sh(cmd, ws);
    if (r.status !== 0) return { ok: false, failed: cmd, tail: (r.stdout + r.stderr).slice(-3000) };
  }
  return { ok: true };
}
const runHidden = (ws, pr) => runTestFiles(path.join(ws, cfg.testRoot ?? ""), harness, pr.runFiles);
const overlay = (ws, pr) => overlayTestFiles(cfg.repo, pr.mergeSha, pr.hiddenFiles, pr.deletedHidden ?? [], ws);

async function oracle() {
  const out = fs.existsSync(oraclePath) ? JSON.parse(fs.readFileSync(oraclePath, "utf8")) : {};
  for (const pr of cfg.prs) {
    if (out[pr.id]) continue;
    const base = checkout(pr.baseSha);
    const baseBuild = buildCheck(base.ws);
    overlay(base.ws, pr);
    const baseRun = await runHidden(base.ws, pr);
    const merge = checkout(pr.mergeSha);
    const mergeBuild = buildCheck(merge.ws);
    const mergeRun = await runHidden(merge.ws, pr);
    const passed = Object.keys(mergeRun.cases).filter((k) => mergeRun.cases[k] === "pass");
    out[pr.id] = {
      baseBuildOk: baseBuild.ok, mergeBuildOk: mergeBuild.ok, buildTail: baseBuild.tail ?? mergeBuild.tail,
      failToPass: passed.filter((k) => baseRun.cases[k] !== "pass"), passToPass: passed.filter((k) => baseRun.cases[k] === "pass"),
      mergeCases: Object.keys(mergeRun.cases).length, mergeErrors: mergeRun.errors, baseErrors: baseRun.errors,
    };
    fs.writeFileSync(oraclePath, JSON.stringify(out, null, 1));
    fs.writeFileSync(path.join(cfg.tmpDir, `oracle-${pr.id}.log`), mergeRun.log.slice(-20_000));
    for (const w of [base, merge]) discard(w.root);
    console.log(`${pr.id}: base build ${baseBuild.ok ? "ok" : "FAIL"}, merge build ${mergeBuild.ok ? "ok" : "FAIL"}, fail-to-pass ${out[pr.id].failToPass.length}, pass-to-pass ${out[pr.id].passToPass.length}, merge errors ${mergeRun.errors.length}`);
  }
}

const SHARED = 'Shared notes (Owner-Authority Protocol): to tell the other agents something, run `ctx note "<fact>"` ONCE per contract decision. Notes they post appear automatically with your tool results. Rule: ONLY the owner of a path decides its exported names, types, and signatures — do NOT rename your exports to chase a peer\'s guess, and as a consumer always adapt to the owner\'s posted contract. Give exact names, types, and import paths.';

function agentPrompt(pr, roles, role, shared) {
  const list = (paths) => paths.map((p) => `\`${p}\``).join(", ");
  const others = Object.entries(roles).filter(([r]) => r !== role);
  return [
    `You are the ${role} agent, one of ${Object.keys(roles).length} agents implementing the pull request below at the same time, each in a separate checkout of this repository at the same starting commit.`,
    `# ${pr.title}\n\n${pr.body}`,
    `Your part: you own ${list(roles[role].owns)}. Make every change this pull request needs inside those paths. Do not edit anything outside them: ${others.map(([r, s]) => `the ${r} agent owns ${list(s.owns)}`).join(" and ")}, and they are changing those files right now. The checkouts are merged with git afterwards, so an edit outside your paths can conflict with its owner's work.`,
    "Do not add or edit test files: tests are handled separately. The merged result must build, and it is judged by the project's tests, including tests you cannot see. There is no git history here. Do not look up the upstream repository, its pull requests or its published packages.",
    cfg.agentHint,
    shared && SHARED,
  ].filter(Boolean).join("\n\n");
}

const hookEntries = Object.fromEntries(
  [["PreToolUse", "pre-tool", "Edit|Write|MultiEdit|Read|Bash"], ["Stop", "stop"]].map(([name, event, matcher]) => [
    name,
    // a finished agent may wait in its Stop hook for the others' first pass (seam check)
    [{ hooks: [{ type: "command", command: `ctx hook ${event}`, ...(event === "stop" && { timeout: 900 }) }], ...(matcher && { matcher }) }],
  ]),
);

/** All checkouts are made before any agent starts, so the agents of both arms begin together. */
function prepare(pr, arm, runName) {
  const shared = arm !== "isolated";
  const dir = path.join(cfg.outDir, runName);
  // a run directory holds live swarm state (notes, seam snapshots and markers): never start on top of an old one
  if (fs.existsSync(dir)) throw new Error(`${dir} already exists. Use a new label.`);
  fs.mkdirSync(dir, { recursive: true });
  const blackboard = path.join(dir, "blackboard.jsonl");
  const rosterPath = path.join(dir, "roster.json");
  if (arm === "seam") fs.writeFileSync(rosterPath, JSON.stringify({ agents: pr.roles ?? cfg.roles }, null, 1));
  const seats = Object.keys(pr.roles ?? cfg.roles).map((role) => {
    const { root, ws } = checkout(pr.baseSha);
    const env = agentEnv(root);
    const settingsPath = path.join(ws, ".claude", "settings.json");
    // a repo that ships its own agent settings keeps them in both arms; ours are added, then taken out again
    const original = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, "utf8") : null;
    if (shared) {
      const own = original ? JSON.parse(original) : {};
      const merged = { ...own, hooks: { ...own.hooks } };
      for (const [event, entries] of Object.entries(hookEntries)) merged.hooks[event] = [...(merged.hooks[event] ?? []), ...entries];
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(settingsPath, JSON.stringify(merged, null, 2));
      Object.assign(env, { CTX_BLACKBOARD: blackboard, CTX_AGENT: role });
    }
    if (arm === "seam") {
      // untracked and excluded from the agent's diff, like the hook settings
      const seamCmd = cfg.seamCheck ?? (cfg.buildCheck ?? []).map((c) => `(${c})`).join(" && ");
      fs.mkdirSync(path.join(ws, ".context"), { recursive: true });
      fs.writeFileSync(path.join(ws, ".context", "config.yaml"), `repo: ${cfg.name}\nswarm:\n  seam_check_command: ${JSON.stringify(seamCmd)}\n  seam_wait_seconds: 600\n`);
      env.CTX_SWARM_ROSTER = rosterPath;
    }
    const restore = () => {
      if (!shared) return;
      if (original === null) fs.unlinkSync(settingsPath);
      else fs.writeFileSync(settingsPath, original);
    };
    return { role, root, ws, env, restore };
  });
  return { arm, shared, dir, blackboard, seats };
}

async function runAgents(pr, swarm, model, agentBudget) {
  const roles = pr.roles ?? cfg.roles;
  const started = Date.now();
  // Nothing synchronous may run in here: while this process is blocked it stops reading the other
  // agents' output, their pipes fill, and a stalled agent session can end without a result.
  swarm.runs = await Promise.all(swarm.seats.map(async ({ role, ws, env }) => {
    const t0 = Date.now();
    const res = await claudeCliReplayRunner({
      workspaceDir: ws, env, model, maxTurns: 60, maxBudgetUsd: agentBudget, timeoutMs: 25 * 60_000,
      taskPrompt: agentPrompt(pr, roles, role, swarm.shared),
    });
    return { ...res, durationMs: Date.now() - t0 };
  }));
  swarm.agentWallMs = Date.now() - started;
}

/** After every agent of both arms has finished: read each checkout's diff and hook log, then delete it. */
function collect(pr, swarm) {
  const roles = pr.roles ?? cfg.roles;
  swarm.agents = swarm.seats.map(({ role, root, ws, restore }, i) => {
    const { rawOutput, durationMs, ...res } = swarm.runs[i];
    restore();
    const gitDir = path.join(root, "diff.git");
    const diff = diffAgainstBase(cfg.repo, pr.baseSha, ws, gitDir);
    fs.writeFileSync(path.join(swarm.dir, `${role}.output.jsonl`), rawOutput ?? "");
    fs.writeFileSync(path.join(swarm.dir, `${role}.patch`), diff.patch); // exactly as git printed it
    const hookLog = jsonl(path.join(root, "hooks.jsonl")).filter((e) => e.phase === "end");
    discard(root);
    const source = diff.files.filter((f) => !isTest(f));
    return {
      role, ...res, durationMs, filesChanged: source.length,
      strayFiles: source.filter((f) => ownerOf({ agents: roles }, f) !== role).length,
      notesDelivered: hookLog.reduce((s, e) => s + (e.hotNotes ?? 0), 0),
      stopHolds: hookLog.filter((e) => e.event === "stop" && e.exitCode === 2).length,
      seamChecked: hookLog.some((e) => e.seamChecked),
      repairRounds: hookLog.filter((e) => e.seamErrors > 0).length,
    };
  });
}

/** Merge the agents' patches with git, build-check the result, then run the PR's own tests on it. */
async function score(pr, swarm, model, truth, trial) {
  const roles = pr.roles ?? cfg.roles;
  const { dir, arm, agents } = swarm;
  // one branch per agent holding its patch (test files dropped), merged in turn onto the base
  const merged = path.join(cfg.tmpDir, `merge-${pr.id}-${arm}-${Date.now()}`);
  git(cfg.tmpDir, "clone", "-q", "--shared", "--no-checkout", cfg.repo, merged);
  const applyErrors = [];
  for (const role of Object.keys(roles)) {
    git(merged, "checkout", "-q", "-f", "-B", `agent-${role}`, pr.baseSha);
    const patch = fs.readFileSync(path.join(dir, `${role}.patch`), "utf8");
    const tests = [...patch.matchAll(/^diff --git a\/(.+?) b\//gm)].map((m) => m[1]).filter(isTest);
    if (patch.trim()) {
      const r = spawnSync("git", ["apply", "--index", "--whitespace=nowarn", ...tests.map((f) => `--exclude=${f}`), "-"], { cwd: merged, input: patch, encoding: "utf8" });
      if (r.status !== 0) applyErrors.push(`${role}: ${r.stderr.slice(0, 200)}`);
    }
    git(merged, "commit", "-q", "--allow-empty", "-m", role);
  }
  git(merged, "checkout", "-q", "-f", "-B", "merged", pr.baseSha);
  const conflicts = [];
  for (const role of Object.keys(roles)) {
    if (git(merged, "merge", "-q", "--no-edit", `agent-${role}`).status === 0) continue;
    for (const file of git(merged, "diff", "--name-only", "--diff-filter=U").stdout.split("\n").filter(Boolean)) {
      conflicts.push({ file, incoming: role });
      // the path's owner wins; a path nobody owns keeps what is already merged
      const side = ownerOf({ agents: roles }, file) === role ? "--theirs" : "--ours";
      if (git(merged, "checkout", side, "--", file).status !== 0) fs.rmSync(path.join(merged, file), { force: true });
    }
    git(merged, "add", "-A");
    git(merged, "commit", "-q", "--no-edit");
  }

  const nm = rootNodeModules(pr.baseSha);
  // Real cp -cR copy in score() so Vitest resolves workspace-local paths cleanly
  if (nm) clone(nm, path.join(merged, "node_modules"), false);
  addCopies(merged, false);
  const build = buildCheck(merged);
  overlay(merged, pr);
  const run = await runHidden(merged, pr);
  fs.writeFileSync(path.join(dir, "build.log"), build.tail ?? "ok");
  fs.writeFileSync(path.join(dir, "hidden-test.log"), run.log);
  discard(merged);

  const f2pPassed = truth.failToPass.filter((k) => run.cases[k] === "pass").length;
  const p2pRegressions = truth.passToPass.filter((k) => run.cases[k] !== "pass").length;
  const notes = jsonl(swarm.blackboard).filter((n) => n.fact);
  const result = {
    pr: pr.id, arm, model, trial, dir: path.basename(dir),
    cleanMerge: conflicts.length === 0 && applyErrors.length === 0, conflictFiles: conflicts.length, applyErrors,
    buildOk: build.ok,
    f2pPassed, f2pTotal: truth.failToPass.length, p2pRegressions, p2pTotal: truth.passToPass.length, testErrors: run.errors.length,
    prPass: build.ok && run.errors.length === 0 && p2pRegressions === 0 && f2pPassed === truth.failToPass.length,
    costUsd: agents.reduce((s, a) => s + (a.costUsd ?? 0), 0), unknownCostAgents: agents.filter((a) => a.costUsd === null).length,
    agentWallMs: swarm.agentWallMs, notesPosted: notes.length, notesDelivered: agents.reduce((s, a) => s + a.notesDelivered, 0),
    stopHolds: agents.reduce((s, a) => s + a.stopHolds, 0),
    seamChecks: agents.filter((a) => a.seamChecked).length, repairRounds: agents.reduce((s, a) => s + a.repairRounds, 0), strayFiles: agents.reduce((s, a) => s + a.strayFiles, 0), agents,
  };
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(result, null, 1));
  console.log(`${pr.id}/${arm}: merge ${result.cleanMerge ? "clean" : `${conflicts.length} conflict(s), ${applyErrors.length} apply error(s)`}, build ${build.ok ? "ok" : "FAIL"}, f2p ${f2pPassed}/${result.f2pTotal}, regressions ${p2pRegressions}/${result.p2pTotal}, $${result.costUsd.toFixed(2)}, ${Math.round(swarm.agentWallMs / 1000)}s, notes ${notes.length}, delivered ${result.notesDelivered}, holds ${result.stopHolds}, seam checks ${result.seamChecks}, repairs ${result.repairRounds}, stray ${result.strayFiles}`);
  return result;
}

/**
 * `trials` paired runs per PR. Each call writes its own results file (named by `label`), so several
 * calls can run side by side on different PRs without sharing a file.
 */
async function run(model, maxSpend, only, trials, label, arms) {
  const truth = JSON.parse(fs.readFileSync(oraclePath, "utf8"));
  fs.mkdirSync(cfg.outDir, { recursive: true });
  const resultsPath = path.join(cfg.outDir, `results-${model}-${label}-${arms.join("+")}.json`);
  const results = [];
  let spent = 0;
  let dearestPair = 0;
  for (const pr of cfg.prs) {
    if (only && !only.includes(String(pr.id))) continue;
    for (let trial = 1; trial <= trials; trial++) {
      // hard cap: the agents of one trial share whatever is left, so the round cannot exceed maxSpend
      const left = Number(maxSpend) - spent;
      const agentBudget = Math.min(2.5, left / (3 * arms.length));
      if (agentBudget < 0.02 || left < 1.5 * dearestPair) {
        console.log(`${pr.id} trial ${trial}: skipped, $${left.toFixed(2)} left of the cap`);
        continue;
      }
      // <repo>-<pr>-<model>-<arm>-<run>: one directory per swarm, never shared between models, arms or runs
      const swarms = arms.map((arm) => prepare(pr, arm, `${cfg.name}-${pr.id}-${model}-${arm}-${label}-t${trial}`));
      await Promise.all(swarms.map((swarm) => runAgents(pr, swarm, model, agentBudget)));
      // Everything that blocks this process (diffs, deleting checkouts, build and test commands) waits
      // until no agent is running: a blocked parent stops draining the agents' output and stalls them.
      const pair = [];
      for (const swarm of swarms) collect(pr, swarm);
      for (const swarm of swarms) pair.push(await score(pr, swarm, model, truth[pr.id], trial));
      const cost = pair.reduce((s, r) => s + r.costUsd, 0);
      spent += cost;
      dearestPair = Math.max(dearestPair, cost);
      results.push(...pair);
      fs.writeFileSync(resultsPath, JSON.stringify(results, null, 1));
    }
  }
  console.log(`spent $${spent.toFixed(2)} -> ${resultsPath}`);
}

if (command === "oracle") await oracle();
else if (command === "run") {
  const only = args[2] && args[2] !== "all" ? args[2].split(",") : undefined;
  await run(args[0] ?? "sonnet", args[1] ?? "2", only, Number(args[3] ?? 1), args[4] ?? new Date().toISOString().replace(/[:.]/g, "-"), (args[5] ?? "isolated,shared").split(","));
} else throw new Error("usage: real.mjs <config.json> oracle | run <model> <maxSpendUsd> [prIds|all] [trials] [label] [arms]");
