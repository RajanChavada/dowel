#!/usr/bin/env node
/**
 * Greenfield From-Scratch Swarm Sandbox Runner (`evals/greenfield/run.mjs`).
 *
 * Strips all source files (`src/<pkg>/*.py`) and hidden `tests/` from a real Python repository
 * inside an isolated `/tmp`-style sandbox (never touching the original repo), gives 3 parallel
 * agents a public API specification (`API_SPEC.md`) + README + examples, and compares:
 *   - Arm A ("isolated"): 3 vanilla parallel agents
 *   - Arm B ("ctx"): 3 parallel agents with shared blackboard (`ctx note`), Owner-Authority
 *     protocol, anti-thrash note collapsing, and Python shadow-merge seam checks (syntax +
 *     cross-module import + runtime smoke check).
 *
 * After merging all 3 agents' patches, both arms are graded identically against the repository's
 * real hidden `pytest` test suite.
 *
 * Usage:
 *   node evals/greenfield/run.mjs --repo /path/to/warrantgen --model opus --max-spend 8 --label warrantgen-opus-v1
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { agentEnv, claudeCliReplayRunner } from "../../dist/eval/replay.js";
import { diffAgainstBase } from "../../dist/eval/harness.js";
import { ownerOf } from "../../dist/core/seam.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const RUNS_DIR = path.join(__dirname, "runs");
const SCORECARD_PATH = path.join(REPO_ROOT, ".context", "evals", "greenfield-scorecard.json");

const ROLES = {
  inference: {
    owns: [
      "src/warrantgen/infer.py",
      "src/warrantgen/record_langchain.py",
      "src/warrantgen/record_temporal.py",
    ],
  },
  minting: {
    owns: [
      "src/warrantgen/minting.py",
      "src/warrantgen/emit.py",
      "src/warrantgen/chain.py",
      "src/warrantgen/reconcile.py",
    ],
  },
  cli: {
    owns: [
      "src/warrantgen/__init__.py",
      "src/warrantgen/cli.py",
      "src/warrantgen/testgen.py",
    ],
  },
};

const SHARED_INSTRUCTIONS =
  'Shared swarm memory (Owner-Authority Protocol): run `ctx note "<fact>"` ONCE as soon as you design your module interfaces to publish exact Python class/dataclass fields, `Rule.kind` names and `Rule.value` shapes, function signatures, and return types you own. Rule: ONLY the owner of a module decides its exported names and internal data shapes — do NOT rename your exports to chase a consumer\'s guess, and as a consumer always adapt to the owner\'s posted contract. Notes from peers arrive automatically on tool calls and before you finish.';

const PUBLIC_API_SPEC = `# warrantgen Public API Specification (Greenfield Rebuild)

Rebuild the \`warrantgen\` Python package (\`src/warrantgen/\`) from scratch using \`tenuo>=0.3.6,<0.3.8\`
(already installed in \`.venv\`), matching \`README.md\` and the example consumers in \`examples/\`.

## Package Layout & Public Exports

1. \`src/warrantgen/__init__.py\`
   - Re-exports: \`Rule\`, \`infer\`, \`load_trace\`, \`mint\` (\`__all__ = ["Rule", "infer", "load_trace", "mint"]\`).

2. \`src/warrantgen/infer.py\`
   - \`@dataclass(frozen=True) class Rule\`: fields \`kind: str\`, \`value: object = None\`, \`note: str = ""\`.
     Supports rule kinds for: exact, per-run variable (\`var\`), oneof, subset, range, pattern,
     url_pattern, url_patterns, subpath, under, wildcard.
   - \`load_trace(path)\`: load JSONL trace rows \`{"run": ..., "step": ..., "tool": ..., "args": {...}}\`
     and also support Tenuo audit event JSONL logs.
   - \`tainted_runs(records)\`: return \`{run_id: [reasons]}\` for runs touching secret files (e.g. \`.env\`,
     keys), \`..\` path traversal, or private/metadata hosts (e.g. \`169.254.169.254\`, localhost/private IPs).
   - \`infer(records, *, variables=(), exact=(), headroom=1.0)\`: return \`({step: {tool: {arg: Rule}}}, {excluded_run: [reasons]})\`.
     Quarantined runs are excluded from inference. Money-like arguments (\`amount\`, \`price\`, \`cents\`, etc.)
     never receive headroom.
   - \`run_values(step_rules, step_calls, run_calls)\`: resolve per-run variable values for a step from
     \`step_calls\` (falling back to \`run_calls\`).
   - \`bound_only(step_rules, values)\`: drop tools whose per-run arguments have no bound value.

3. \`src/warrantgen/record_langchain.py\`
   - \`class Recorder(BaseCallbackHandler)\`: records LangChain / LangGraph tool calls to a JSONL file.
     Accepts \`on_chain_start\` and \`on_tool_start\`.
   - \`node_path(metadata)\`: convert LangGraph checkpoint/node metadata (e.g. \`team:<id>|researcher:<id>\`)
     to \`"team/researcher"\`.

4. \`src/warrantgen/record_temporal.py\`
   - \`class TemporalRecorder\`: callable audit callback recording Tenuo Temporal audit events to JSONL.

5. \`src/warrantgen/minting.py\`
   - \`exact(value)\`: Tenuo exact constraint (numbers -> \`Range(n, n)\` or \`Exact\`).
   - \`under(paths, within=None)\`: Tenuo constraint keeping read paths under allowed folders, excluding secrets and \`..\`.
   - \`constraint(rule, binding=None)\`: compile one \`Rule\` (+ optional per-run binding) into a Tenuo constraint.
   - \`mint(step_rules, issuer, holder_public_key, *, ttl, bindings=None, gates=(), approvers=())\`:
     mint a signed Tenuo \`Warrant\` (supporting optional approval gates + approver public keys).

6. \`src/warrantgen/emit.py\`
   - \`class Unsupported(Exception)\`: raised when a step's rules cannot be represented in tenuo-cli template YAML v2.
   - \`template(step_rules, *, name, ttl="5m", bindings=None)\`: return tenuo-cli template v2 dict.
   - \`dump(document)\`: serialize template dict to YAML string.

7. \`src/warrantgen/chain.py\`
   - \`within(step, hop)\`: whether \`step\` is equal to or a descendant of \`hop\`.
   - \`hop_rules(records, **infer_kwargs)\`: return \`{hop: {tool: {arg: Rule}}}\` for every node path and its ancestors.
   - \`hop_values(hops, run)\`: extract per-run bindings per hop from a single run's records.
   - \`mint_chains(hops, issuer, keys, *, ttl, values=None)\`: return \`({hop: [root, ..., hop]}, notes)\`
     using Tenuo's delegation API so each child only narrows its parent.

8. \`src/warrantgen/reconcile.py\`
   - \`@dataclass(frozen=True) class Finding\`: fields \`kind: str\`, \`tool: str\`, \`arg: str = ""\`,
     \`draft: object = None\`, \`proposed: object = None\`, \`note: str = ""\`.
   - \`load_draft(path)\`: load a tenuo-cli YAML template file.
   - \`compile_value(value)\`: compile a template YAML value into a Tenuo constraint.
   - \`reconcile(draft, rules, calls)\`: return \`(proposal, findings)\` classifying each draft arg as
     \`tighten\`, \`exceeds\`, \`untested\`, \`per-run\`, or \`keep\`.

9. \`src/warrantgen/testgen.py\`
   - \`render_tests(steps, records, *, source="traces", warrant_for=None, known_looser=())\`:
     render a runnable pytest file testing that recorded calls are allowed and near-misses are denied.
     When \`warrant_for="module:function"\` is passed, the generated file imports NO \`warrantgen\` symbols
     (only \`tenuo\` and \`pytest\`) and marks \`known_looser\` args with strict xfail.

10. \`src/warrantgen/cli.py\`
    - \`main(argv=None)\`: CLI with subcommands \`infer\`, \`template\`, \`chain\`, \`reconcile\`, \`test\`.
      Common flags: \`traces\` (nargs=+), \`--var\`, \`--exact\`, \`--headroom\`.
      - \`infer\`: \`--json\`
      - \`template\`: \`--step\` (required), \`--from-run\`, \`--set NAME=VALUE\`, \`--ttl\` (default \`5m\`), \`--out\`
      - \`chain\`: \`--from-run\`
      - \`reconcile\`: \`--draft\` (required), \`--step\` (required), \`--out\`
      - \`test\`: \`--out\`, \`--warrant-for MODULE:FUNCTION\`, \`--known-looser ARG\`

Note: Inspect \`examples/\` and \`.venv/bin/python -c "import tenuo; ..."\` to see exact \`tenuo\` 0.3.6 APIs
and how example consumers call \`warrantgen\`. Do NOT assume undocumented internal shapes across modules
without coordinating with peer owners.
`;

function parseArgs(argv) {
  const opts = {
    repo: "/Users/rajanchavada/Documents/warrantgen",
    model: "opus",
    maxSpend: 8,
    label: `warrantgen-${new Date().toISOString().replace(/[:.]/g, "-")}`,
    arms: ["isolated", "ctx"],
    gradeOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--repo" && argv[i + 1]) opts.repo = path.resolve(argv[++i]);
    else if (argv[i] === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (argv[i] === "--max-spend" && argv[i + 1]) opts.maxSpend = Number(argv[++i]);
    else if (argv[i] === "--label" && argv[i + 1]) opts.label = argv[++i];
    else if (argv[i] === "--arms" && argv[i + 1]) opts.arms = argv[++i].split(",");
    else if (argv[i] === "--grade-only") opts.gradeOnly = true;
  }
  return opts;
}

const git = (cwd, ...args) =>
  spawnSync("git", ["-c", "user.name=greenfield", "-c", "user.email=greenfield@localhost", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });

const jsonl = (file) =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

function createStrippedSeedRepo(sourceRepo, baseDir) {
  const seedDir = path.join(baseDir, "seed-repo");
  fs.mkdirSync(seedDir, { recursive: true });
  const arch = spawnSync("git", ["archive", "--format=tar", "HEAD"], { cwd: sourceRepo, maxBuffer: 1 << 26 });
  if (arch.status !== 0) throw new Error(`git archive failed for ${sourceRepo}: ${arch.stderr}`);
  spawnSync("tar", ["-xf", "-", "-C", seedDir], { input: arch.stdout });

  // Strip ALL implementation files and ALL hidden tests for a true greenfield rebuild
  const pkgDir = path.join(seedDir, "src", "warrantgen");
  fs.rmSync(pkgDir, { recursive: true, force: true });
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.rmSync(path.join(seedDir, "tests"), { recursive: true, force: true });
  fs.rmSync(path.join(seedDir, "test_warrants.py"), { force: true });
  fs.writeFileSync(path.join(seedDir, "API_SPEC.md"), PUBLIC_API_SPEC);

  git(seedDir, "init", "-b", "main");
  git(seedDir, "add", "-A");
  git(seedDir, "commit", "-q", "-m", "chore: stripped greenfield base");
  const baseSha = git(seedDir, "rev-parse", "HEAD").stdout.trim();
  return { seedDir, baseSha };
}

function createAgentCheckout(seedDir, sourceRepo, baseDir, name) {
  const root = path.join(baseDir, name);
  const ws = path.join(root, "ws");
  fs.mkdirSync(ws, { recursive: true });
  const arch = spawnSync("git", ["archive", "--format=tar", "HEAD"], { cwd: seedDir, maxBuffer: 1 << 26 });
  spawnSync("tar", ["-xf", "-", "-C", ws], { input: arch.stdout });
  fs.symlinkSync(path.join(sourceRepo, ".venv"), path.join(ws, ".venv"), "dir");
  return { root, ws };
}

function buildAgentPrompt(role, withCtx) {
  const list = (arr) => arr.map((p) => `\`${p}\``).join(", ");
  const others = Object.entries(ROLES)
    .filter(([r]) => r !== role)
    .map(([r, s]) => `${r} owns ${list(s.owns)}`)
    .join("; ");

  const lines = [
    `You are the \`${role}\` agent in a 3-agent parallel **greenfield rebuild** of the \`warrantgen\` Python package from an empty \`src/warrantgen/\` directory.`,
    `Your ownership: create and edit ONLY ${list(ROLES[role].owns)}. Do NOT create or edit files owned by peers (${others}). Do NOT create test files.`,
    `Read \`API_SPEC.md\`, \`README.md\`, and relevant files in \`examples/\` to understand the exact public requirements and \`tenuo\` 0.3.6 APIs.`,
    `You can run Python inside the workspace with \`PYTHONPATH=src .venv/bin/python ...\` to inspect \`tenuo\` APIs and syntax-check your own files (\`PYTHONPATH=src .venv/bin/python -m py_compile ...\`).`,
    `Work cleanly and stay focused on your owned modules so the merged package passes full integration and unit tests.`,
  ];

  if (withCtx) lines.push("", SHARED_INSTRUCTIONS);
  return lines.join("\n\n");
}

function writeCtxHookSettings(ws, seamCommand, extraCommands) {
  const cli = path.join(REPO_ROOT, "dist", "cli", "index.js");
  const runHook = (name) => `node ${JSON.stringify(cli)} hook ${name}`;
  fs.mkdirSync(path.join(ws, ".claude"), { recursive: true });
  fs.writeFileSync(
    path.join(ws, ".claude", "settings.json"),
    JSON.stringify(
      {
        hooks: {
          PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: runHook("pre-tool") }] }],
          PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: runHook("post-tool") }] }],
          Stop: [{ hooks: [{ type: "command", command: runHook("stop") }] }],
        },
      },
      null,
      2,
    ),
  );
  fs.mkdirSync(path.join(ws, ".context"), { recursive: true });
  fs.writeFileSync(
    path.join(ws, ".context", "config.yaml"),
    [
      "repo: warrantgen",
      "swarm:",
      `  seam_check_command: ${JSON.stringify(seamCommand)}`,
      "  seam_extra_commands:",
      ...extraCommands.map((c) => `    - ${JSON.stringify(c)}`),
      "  seam_wait_seconds: 180",
      "",
    ].join("\n"),
  );
}

function parsePytestCounts(output) {
  // Always parse the FINAL pytest summary line (`=== ... in 4.21s ===`), never an inner subprocess pytest stdout!
  const summaryLines = output
    .split("\n")
    .filter((l) => /^=+\s+.*\s+in\s+[\d.]+s\s*=+$/.test(l.trim()));
  const summaryLine = summaryLines[summaryLines.length - 1] ?? "";
  const passed = Number(/(\d+)\s+passed/.exec(summaryLine)?.[1] ?? 0);
  const failed = Number(/(\d+)\s+failed/.exec(summaryLine)?.[1] ?? 0);
  const errors = Number(/(\d+)\s+error/.exec(summaryLine)?.[1] ?? 0);
  const skipped = Number(/(\d+)\s+skipped/.exec(summaryLine)?.[1] ?? 0);
  const total = passed + failed + errors;
  const failedTests = output
    .split("\n")
    .filter((l) => /^FAILED\s+/.test(l.trim()))
    .map((l) => l.trim());
  return { passed, failed, errors, skipped, total, failedTests };
}

async function runArm({ arm, model, runRoot, seedDir, baseSha, sourceRepo, maxBudget, gradeOnly = false }) {
  const withCtx = arm === "ctx";
  const armDir = path.join(runRoot, arm);
  fs.mkdirSync(armDir, { recursive: true });

  const rosterPath = path.join(armDir, "roster.json");
  if (!gradeOnly) fs.writeFileSync(rosterPath, JSON.stringify({ agents: ROLES }, null, 2));
  const blackboardPath = path.join(armDir, "blackboard.jsonl");
  const ctxBinDir = path.join(armDir, "bin");
  fs.mkdirSync(ctxBinDir, { recursive: true });
  const ctxWrapper = path.join(ctxBinDir, "ctx");
  if (!gradeOnly) {
    fs.writeFileSync(
      ctxWrapper,
      `#!/bin/sh\nexec node ${JSON.stringify(path.join(REPO_ROOT, "dist", "cli", "index.js"))} "$@"\n`,
      { mode: 0o755 },
    );
  }

  // Python seam checks:
  // 1) Syntax compile + full cross-module import check
  const seamImportCmd =
    `PYTHONPATH=src .venv/bin/python -m compileall -q src/warrantgen && ` +
    `PYTHONPATH=src .venv/bin/python -c "import warrantgen, warrantgen.infer, warrantgen.minting, warrantgen.emit, warrantgen.chain, warrantgen.reconcile, warrantgen.cli, warrantgen.testgen, warrantgen.record_langchain, warrantgen.record_temporal; assert hasattr(warrantgen, 'Rule') and hasattr(warrantgen, 'infer') and hasattr(warrantgen, 'load_trace') and hasattr(warrantgen, 'mint')"`;
  // 2) Live cross-module runtime smoke check (catches Rule.value / helper contract mismatches across modules!)
  const seamRuntimeSmokeCmd =
    `PYTHONPATH=src .venv/bin/python -c "` +
    `import tenuo, warrantgen; ` +
    `from warrantgen.emit import template, dump; ` +
    `from warrantgen.testgen import render_tests; ` +
    `from warrantgen.cli import main; ` +
    `recs = [{'run':'r1','step':'s','tool':'read_file','args':{'path':'docs/a.md'}}, {'run':'r2','step':'s','tool':'read_file','args':{'path':'docs/b.md'}}]; ` +
    `steps, excl = warrantgen.infer(recs); ` +
    `assert 's' in steps, f'missing step: {steps}'; ` +
    `k = tenuo.SigningKey.generate(); ` +
    `w = warrantgen.mint(steps['s'], k, k.public_key, ttl=60); ` +
    `txt = render_tests(steps, recs); assert 'def test_' in txt; ` +
    `rc = main(['infer', 'examples/seo-agent/traces.jsonl']); assert rc == 0"`;

  const perAgentBudget = Math.min(2.5, maxBudget / 3);
  const roles = Object.keys(ROLES);
  const checkouts = Object.fromEntries(
    roles.map((r) => {
      if (gradeOnly) {
        const root = path.join(armDir, `agent-${r}`);
        return [r, { root, ws: path.join(root, "ws") }];
      }
      return [r, createAgentCheckout(seedDir, sourceRepo, armDir, `agent-${r}`)];
    }),
  );

  const t0 = Date.now();
  const runs = gradeOnly
    ? roles.map((role) => ({
        role,
        res: { costUsd: 0, numTurns: 0, resultSubtype: "grade-only", durationMs: 0 },
        home: path.join(checkouts[role].root, "home"),
        ws: checkouts[role].ws,
      }))
    : await Promise.all(
        roles.map(async (role) => {
          const { root, ws } = checkouts[role];
          const home = path.join(root, "home");
          fs.mkdirSync(home, { recursive: true });
          const env = agentEnv(home);
          if (withCtx) {
            writeCtxHookSettings(ws, seamImportCmd, [seamRuntimeSmokeCmd]);
            env.CTX_BLACKBOARD = blackboardPath;
            env.CTX_SWARM_ROSTER = rosterPath;
            env.CTX_AGENT = role;
            env.CTX_SWARM_RUN = path.basename(armDir);
            env.PATH = `${ctxBinDir}:${env.PATH ?? process.env.PATH ?? ""}`;
          }
          const res = await claudeCliReplayRunner({
            workspaceDir: ws,
            env,
            model,
            maxTurns: 30,
            maxBudgetUsd: perAgentBudget,
            timeoutMs: 10 * 60_000,
            taskPrompt: buildAgentPrompt(role, withCtx),
          });
          return { role, res, home, ws };
        }),
      );
  const wallMs = Date.now() - t0;

  // Diff and merge all 3 agents cleanly after every agent finishes
  const merged = path.join(armDir, "merged");
  fs.rmSync(merged, { recursive: true, force: true });
  fs.mkdirSync(merged, { recursive: true });
  const arch = spawnSync("git", ["archive", "--format=tar", "HEAD"], { cwd: seedDir, maxBuffer: 1 << 26 });
  spawnSync("tar", ["-xf", "-", "-C", merged], { input: arch.stdout });
  git(merged, "init", "-b", "main");
  git(merged, "add", "-A");
  git(merged, "commit", "-q", "-m", "base");

  let mergeConflicts = 0;
  let strayFiles = 0;
  const applyErrors = [];
  const agentStats = [];

  for (const { role, res, home, ws } of runs) {
    fs.rmSync(path.join(ws, ".claude"), { recursive: true, force: true });
    fs.rmSync(path.join(ws, ".context"), { recursive: true, force: true });
    fs.rmSync(path.join(ws, ".venv"), { recursive: true, force: true });
    fs.rmSync(path.join(ws, "src", "warrantgen", "__pycache__"), { recursive: true, force: true });
    fs.rmSync(path.join(ws, "__pycache__"), { recursive: true, force: true });

    const diffGitDir = path.join(armDir, `.diff-${role}.git`);
    fs.rmSync(diffGitDir, { recursive: true, force: true });
    const { patch, files: changedFiles } = diffAgainstBase(seedDir, baseSha, ws, diffGitDir);
    fs.rmSync(diffGitDir, { recursive: true, force: true });
    fs.writeFileSync(path.join(armDir, `${role}.patch`), patch);
    const stray = changedFiles.filter((f) => ownerOf({ agents: ROLES }, f) !== role);
    strayFiles += stray.length;

    if (patch.trim()) {
      const applyRun = spawnSync(
        "git",
        ["-c", "user.name=greenfield", "-c", "user.email=greenfield@localhost", "apply", "--3way", "--whitespace=nowarn"],
        { cwd: merged, input: patch, encoding: "utf8", maxBuffer: 1 << 26 },
      );
      if (applyRun.status !== 0) {
        mergeConflicts += 1;
        applyErrors.push(`${role}: ${applyRun.stderr.trim()}`);
      } else {
        git(merged, "add", "-A");
        git(merged, "commit", "-q", "-m", `feat(${role}): greenfield implementation`);
      }
    }

    const hookLog = jsonl(path.join(home, "hooks.jsonl"));
    agentStats.push({
      role,
      costUsd: res.costUsd ?? 0,
      numTurns: res.numTurns ?? 0,
      resultSubtype: res.resultSubtype ?? "unknown",
      durationMs: res.durationMs ?? 0,
      filesChanged: changedFiles.length,
      strayFiles: stray.length,
      notesDelivered: hookLog.reduce((s, e) => s + (e.hotNotes ?? e.injected?.notes ?? 0), 0),
      stopHolds: hookLog.filter((e) => e.event === "stop" && e.exitCode === 2).length,
      seamChecked: hookLog.some((e) => Boolean(e.seamChecked ?? e.injected?.seamChecked)),
      repairRounds: hookLog.filter((e) => (e.seamErrors ?? e.injected?.seamErrors ?? 0) > 0).length,
    });
  }

  for (const r of roles) fs.rmSync(checkouts[r].root, { recursive: true, force: true });

  // Symlink .venv for grading
  fs.symlinkSync(path.join(sourceRepo, ".venv"), path.join(merged, ".venv"), "dir");

  // Grade 1: Syntax + Import check (verifying sandbox PYTHONPATH!)
  const importRun = spawnSync("sh", ["-c", seamImportCmd], {
    cwd: merged,
    encoding: "utf8",
    timeout: 60_000,
  });
  const importOk = importRun.status === 0;
  fs.writeFileSync(path.join(armDir, "import-check.log"), `${importRun.stdout}\n${importRun.stderr}`);

  // Grade 2: Live CLI smoke execution against committed trace file
  const cliRun = spawnSync(
    "sh",
    ["-c", `PYTHONPATH=src .venv/bin/python -c "import warrantgen; assert 'merged/src/warrantgen' in warrantgen.__file__, warrantgen.__file__; from warrantgen.cli import main; raise SystemExit(main(['infer', 'examples/seo-agent/traces.jsonl']))"`],
    { cwd: merged, encoding: "utf8", timeout: 60_000 },
  );
  const cliSmokeOk = cliRun.status === 0;
  fs.writeFileSync(path.join(armDir, "cli-smoke.log"), `${cliRun.stdout}\n${cliRun.stderr}`);

  // Grade 2b: 5-check Black-Box Behavioral E2E Suite (tests real Tenuo enforcement across all 3 agents' modules)
  const e2eScript = `
import json, tempfile, pathlib, tenuo, warrantgen
from warrantgen.chain import hop_rules, hop_values, mint_chains
from warrantgen.testgen import render_tests
from warrantgen.cli import main

results = {}
def check(name, fn):
    try:
        fn()
        results[name] = "pass"
    except Exception as e:
        results[name] = f"fail: {type(e).__name__}: {e}"

# 1. End-to-end infer -> mint -> Tenuo Authorizer allows legitimate & denies prompt-injection secret read
def c1():
    recs = [
        {"run": "r1", "step": "read", "tool": "read_file", "args": {"path": "docs/guide.md"}},
        {"run": "r2", "step": "read", "tool": "read_file", "args": {"path": "docs/api.md"}},
        {"run": "bad", "step": "read", "tool": "read_file", "args": {"path": ".env"}},
    ]
    steps, excl = warrantgen.infer(recs)
    assert "bad" in excl, f"tainted run not quarantined: {excl}"
    k = tenuo.SigningKey.generate()
    w = warrantgen.mint(steps["read"], k, k.public_key, ttl=60)
    bw = w.bind(k)
    auth = tenuo.Authorizer(trusted_roots=[k.public_key])
    auth.authorize_one(w, "read_file", {"path": "docs/other.md"}, bw.sign("read_file", {"path": "docs/other.md"}))
    denied = False
    try:
        auth.authorize_one(w, "read_file", {"path": ".env"}, bw.sign("read_file", {"path": ".env"}))
    except Exception:
        denied = True
    assert denied, "secret .env read was NOT denied by minted warrant"

# 2. Refund money cap + approval gate enforcement
def c2():
    recs = [
        {"run": "r1", "step": "refund", "tool": "issue_refund", "args": {"amount_cents": 500}},
        {"run": "r2", "step": "refund", "tool": "issue_refund", "args": {"amount_cents": 2000}},
    ]
    steps, _ = warrantgen.infer(recs)
    issuer = tenuo.SigningKey.generate()
    approver = tenuo.SigningKey.generate()
    w = warrantgen.mint(steps["refund"], issuer, issuer.public_key, ttl=60, gates=["issue_refund"], approvers=[approver.public_key])
    bw = w.bind(issuer)
    auth = tenuo.Authorizer(trusted_roots=[issuer.public_key])
    # Must fail when above cap (no headroom on money)
    denied = False
    try:
        auth.authorize_one(w, "issue_refund", {"amount_cents": 50000}, bw.sign("issue_refund", {"amount_cents": 50000}))
    except Exception:
        denied = True
    assert denied, "over-cap refund was NOT denied"

# 3. Delegation chain narrowing across sub-agents
def c3():
    recs = [
        {"run": "r1", "step": "team/researcher", "tool": "fetch", "args": {"url": "https://docs.python.org/3/library/os.html"}},
        {"run": "r2", "step": "team/researcher", "tool": "fetch", "args": {"url": "https://docs.python.org/3/library/sys.html"}},
        {"run": "r1", "step": "writer", "tool": "write_file", "args": {"path": "out/r1.md"}},
        {"run": "r2", "step": "writer", "tool": "write_file", "args": {"path": "out/r2.md"}},
    ]
    hops = hop_rules(recs)
    issuer = tenuo.SigningKey.generate()
    keys = {h: tenuo.SigningKey.generate() for h in hops}
    vals = hop_values(hops, [r for r in recs if r["run"] == "r1"])
    chains, _ = mint_chains(hops, issuer, keys, ttl=60, values=vals)
    assert "team/researcher" in chains and len(chains["team/researcher"]) >= 2

# 4. Generated pytest file actually executes and passes
def c4():
    recs = [
        {"run": "r1", "step": "s", "tool": "fetch", "args": {"url": "https://docs.python.org/3/a.html"}},
        {"run": "r2", "step": "s", "tool": "fetch", "args": {"url": "https://docs.python.org/3/b.html"}},
    ]
    steps, _ = warrantgen.infer(recs)
    code = render_tests(steps, recs)
    with tempfile.TemporaryDirectory() as td:
        p = pathlib.Path(td) / "test_gen.py"
        p.write_text(code)
        import subprocess, sys
        r = subprocess.run([sys.executable, "-m", "pytest", "-q", str(p)], capture_output=True, text=True)
        assert r.returncode == 0, f"generated tests failed: {r.stdout}\\n{r.stderr}"

# 5. CLI infer --json produces valid JSON on real seo-agent traces
def c5():
    import io, contextlib
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = main(["infer", "examples/seo-agent/traces.jsonl", "--json"])
    assert rc == 0
    data = json.loads(buf.getvalue())
    assert isinstance(data, dict) and len(data) > 0

check("1_quarantine_and_enforce", c1)
check("2_money_cap_and_gate", c2)
check("3_delegation_chains", c3)
check("4_testgen_executable", c4)
check("5_cli_json_real_traces", c5)
print(json.dumps(results))
`;
  const e2eRun = spawnSync("sh", ["-c", `PYTHONPATH=src .venv/bin/python -`], {
    cwd: merged,
    input: e2eScript,
    encoding: "utf8",
    timeout: 90_000,
  });
  let behavioralChecks = {};
  try {
    const lastJson = e2eRun.stdout.trim().split("\n").pop() ?? "{}";
    behavioralChecks = JSON.parse(lastJson);
  } catch {
    behavioralChecks = { parseError: `${e2eRun.stdout}\n${e2eRun.stderr}`.slice(0, 400) };
  }
  const behavioralPassed = Object.values(behavioralChecks).filter((v) => v === "pass").length;
  const behavioralTotal = 5;
  fs.writeFileSync(path.join(armDir, "behavioral-e2e.json"), JSON.stringify(behavioralChecks, null, 2));

  // Grade 3: Overlay the REAL hidden pytest suite from sourceRepo and run all 39 tests!
  fs.cpSync(path.join(sourceRepo, "tests"), path.join(merged, "tests"), {
    recursive: true,
    filter: (s) => path.basename(s) !== "__pycache__",
  });
  const pytestRun = spawnSync(
    "sh",
    ["-c", "PYTHONPATH=src .venv/bin/pytest -v --tb=short tests/"],
    { cwd: merged, encoding: "utf8", timeout: 120_000, maxBuffer: 1 << 25 },
  );
  const pytestOut = `${pytestRun.stdout}\n${pytestRun.stderr}`;
  fs.writeFileSync(path.join(armDir, "pytest.log"), pytestOut);
  const pytest = parsePytestCounts(pytestOut);

  const notes = jsonl(blackboardPath).filter((n) => n.fact);
  const totalCostUsd = Number(agentStats.reduce((s, a) => s + a.costUsd, 0).toFixed(4));

  const summary = {
    arm,
    model,
    cleanMerge: mergeConflicts === 0 && applyErrors.length === 0,
    mergeConflicts,
    strayFiles,
    importOk,
    cliSmokeOk,
    behavioralPassed,
    behavioralTotal,
    behavioralPassRate: Number((behavioralPassed / behavioralTotal).toFixed(4)),
    behavioralChecks,
    pytestPassed: pytest.passed,
    pytestFailed: pytest.failed,
    pytestErrors: pytest.errors,
    pytestTotal: Math.max(pytest.total, 39),
    pytestPassRate: Number((pytest.passed / Math.max(pytest.total, 39)).toFixed(4)),
    failedTests: pytest.failedTests,
    totalCostUsd,
    wallSeconds: Math.round(wallMs / 1000),
    notesPosted: notes.length,
    notesDelivered: agentStats.reduce((s, a) => s + a.notesDelivered, 0),
    stopHolds: agentStats.reduce((s, a) => s + a.stopHolds, 0),
    seamChecks: agentStats.filter((a) => a.seamChecked).length,
    repairRounds: agentStats.reduce((s, a) => s + a.repairRounds, 0),
    agents: agentStats,
  };

  console.log(
    `[Greenfield/${arm}] merge=${summary.cleanMerge ? "ok" : "CONFLICT"} import=${importOk} cli=${cliSmokeOk} e2e=${behavioralPassed}/${behavioralTotal} pytest=${pytest.passed}/${summary.pytestTotal} (${(summary.pytestPassRate * 100).toFixed(1)}%) cost=$${totalCostUsd.toFixed(2)} wall=${summary.wallSeconds}s notes=${summary.notesPosted} repairs=${summary.repairRounds}`,
  );
  return summary;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const runRoot = path.join(RUNS_DIR, opts.label);
  let seedDir;
  let baseSha;
  if (opts.gradeOnly) {
    seedDir = path.join(runRoot, "seed-repo");
    baseSha = git(seedDir, "rev-parse", "HEAD").stdout.trim();
  } else {
    if (fs.existsSync(runRoot)) throw new Error(`${runRoot} already exists. Pass a fresh --label.`);
    fs.mkdirSync(runRoot, { recursive: true });
    ({ seedDir, baseSha } = createStrippedSeedRepo(opts.repo, runRoot));
  }
  const perArmBudget = opts.maxSpend / opts.arms.length;

  const armResults = await Promise.all(
    opts.arms.map((arm) =>
      runArm({
        arm,
        model: opts.model,
        runRoot,
        seedDir,
        baseSha,
        sourceRepo: opts.repo,
        maxBudget: perArmBudget,
        gradeOnly: opts.gradeOnly,
      }),
    ),
  );

  if (!opts.gradeOnly) fs.rmSync(seedDir, { recursive: true, force: true });

  const totalSpend = Number(armResults.reduce((s, r) => s + r.totalCostUsd, 0).toFixed(4));
  const iso = armResults.find((r) => r.arm === "isolated");
  const ctx = armResults.find((r) => r.arm === "ctx");

  const record = {
    date: new Date().toISOString(),
    label: opts.label,
    repo: path.basename(opts.repo),
    language: "python",
    model: opts.model,
    spendUsd: totalSpend,
    isolated: iso,
    ctx,
    lift:
      iso && ctx
        ? {
            importLift: (ctx.importOk ? 1 : 0) - (iso.importOk ? 1 : 0),
            cliSmokeLift: (ctx.cliSmokeOk ? 1 : 0) - (iso.cliSmokeOk ? 1 : 0),
            behavioralE2eLift: Number((ctx.behavioralPassRate - iso.behavioralPassRate).toFixed(4)),
            pytestPassRateLift: Number((ctx.pytestPassRate - iso.pytestPassRate).toFixed(4)),
            pytestCasesDelta: ctx.pytestPassed - iso.pytestPassed,
            costDelta: iso.totalCostUsd > 0 ? Number(((ctx.totalCostUsd - iso.totalCostUsd) / iso.totalCostUsd).toFixed(4)) : 0,
          }
        : null,
  };

  let card = { benchmark: "Greenfield Rebuild From Scratch", runs: [] };
  if (fs.existsSync(SCORECARD_PATH)) card = JSON.parse(fs.readFileSync(SCORECARD_PATH, "utf8"));
  card.runs.push(record);
  fs.mkdirSync(path.dirname(SCORECARD_PATH), { recursive: true });
  fs.writeFileSync(SCORECARD_PATH, JSON.stringify(card, null, 2));

  console.log(`\nSaved greenfield scorecard -> ${SCORECARD_PATH} (total spend $${totalSpend.toFixed(2)})`);
  console.log(JSON.stringify(record.lift, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
