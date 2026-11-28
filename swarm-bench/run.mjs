#!/usr/bin/env node
// Swarm shared-memory benchmark: `node swarm-bench/run.mjs [trials=3] [model=haiku] [maxSpendUsd=5]`
// Each swarm = 3 agents in parallel, isolated checkouts. Arms: "isolated" (no channel) and
// "shared" (ctx note + hook delivery of the blackboard). Pass = hidden run() tests pass after merge.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { agentEnv, claudeCliReplayRunner } from "../dist/eval/replay.js";
import { runPool } from "../dist/eval/harness.js";
import { agentPrompt, roles, scenarios } from "./scenarios.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const [trials = "3", model = "haiku", maxSpend = "5"] = process.argv.slice(2);
const outDir = path.join(here, "results", new Date().toISOString().replace(/[:.]/g, "-"));
const hooks = (events) => Object.fromEntries(events.map(([name, event, matcher]) => [name, [{ hooks: [{ type: "command", command: `ctx hook ${event}` }], ...(matcher && { matcher }) }]]));
const settings = { hooks: hooks([["PreToolUse", "pre-tool", "Edit|Write|MultiEdit|Read|Bash"], ["Stop", "stop"]]) };
const jsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

let spent = 0;
async function runSwarm({ scenario, arm, trial }) {
  if (spent >= Number(maxSpend)) return { scenario, arm, trial, skipped: "spend cap reached" };
  const shared = arm === "shared";
  const dir = path.join(outDir, `${scenario}-${arm}-${trial}`);
  fs.mkdirSync(dir, { recursive: true });
  const blackboard = path.join(dir, "blackboard.jsonl");
  const merged = path.join(dir, "merged");
  fs.cpSync(path.join(here, "project"), merged, { recursive: true });
  const started = Date.now();

  const agents = await Promise.all(Object.entries(roles).map(async ([role, file]) => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-swarm-")));
    const ws = path.join(root, "repo");
    fs.cpSync(path.join(here, "project"), ws, { recursive: true });
    fs.writeFileSync(path.join(ws, "PLAN.md"), scenarios[scenario].plan);
    const env = agentEnv(root);
    if (shared) {
      fs.mkdirSync(path.join(ws, ".claude"));
      fs.writeFileSync(path.join(ws, ".claude", "settings.json"), JSON.stringify(settings, null, 2));
      Object.assign(env, { CTX_BLACKBOARD: blackboard, CTX_AGENT: role });
    }
    const t0 = Date.now();
    const { rawOutput, ...res } = await claudeCliReplayRunner({
      workspaceDir: ws, env, model, maxTurns: 40, maxBudgetUsd: 0.5, timeoutMs: 8 * 60_000,
      taskPrompt: agentPrompt(role, scenarios[scenario].briefs[role], shared),
    });
    spent += res.costUsd ?? 0;
    fs.writeFileSync(path.join(dir, `${role}.output.jsonl`), rawOutput ?? "");
    fs.copyFileSync(path.join(ws, file), path.join(merged, file));
    const hookLog = jsonl(path.join(root, "hooks.jsonl")).filter((e) => e.phase === "end");
    fs.rmSync(root, { recursive: true, force: true });
    return {
      role, ...res, durationMs: Date.now() - t0,
      notesDelivered: hookLog.reduce((s, e) => s + (e.hotNotes ?? 0), 0),
      stopHolds: hookLog.filter((e) => e.event === "stop" && e.exitCode === 2).length,
      hookCalls: hookLog.length, hookMaxMs: Math.max(0, ...hookLog.map((e) => e.ms ?? 0)),
    };
  }));

  fs.mkdirSync(path.join(merged, "test"), { recursive: true });
  fs.writeFileSync(path.join(merged, "test", "hidden.test.js"), scenarios[scenario].hidden);
  const test = spawnSync("node", ["--test", "--test-reporter=tap", "test/hidden.test.js"], { cwd: merged, encoding: "utf8", timeout: 60_000 });
  fs.writeFileSync(path.join(dir, "hidden-test.log"), test.stdout + test.stderr);
  const notes = jsonl(blackboard).filter((n) => n.fact);
  const result = {
    scenario, arm, trial, pass: test.status === 0,
    testsPassed: Number(/^# pass (\d+)/m.exec(test.stdout)?.[1] ?? 0), testsTotal: Number(/^# tests (\d+)/m.exec(test.stdout)?.[1] ?? 0),
    costUsd: agents.reduce((s, a) => s + (a.costUsd ?? 0), 0), wallMs: Date.now() - started,
    notes: notes.map((n) => ({ author: n.author, kind: n.kind, fact: n.fact })), agents,
  };
  console.log(`${scenario}/${arm}/${trial}: ${result.pass ? "PASS" : "FAIL"} ${result.testsPassed}/${result.testsTotal}, $${result.costUsd.toFixed(3)}, ${Math.round(result.wallMs / 1000)}s, notes ${notes.length}, delivered ${agents.map((a) => a.notesDelivered).join("/")}, stop holds ${agents.reduce((s, a) => s + a.stopHolds, 0)}`);
  return result;
}

const only = process.env.SWARM_ONLY?.split(","); // e.g. SWARM_ONLY=drift for a smoke run
const jobs = [];
for (let trial = 1; trial <= Number(trials); trial++) for (const scenario of Object.keys(scenarios)) for (const arm of ["isolated", "shared"]) if (!only || only.includes(scenario)) jobs.push({ scenario, arm, trial });
const results = await runPool(jobs, 2, runSwarm);
fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify({ model, trials: Number(trials), spentUsd: spent, results }, null, 2));
console.log(`spent $${spent.toFixed(2)} -> ${path.join(outDir, "results.json")}`);
