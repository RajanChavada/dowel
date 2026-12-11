// Hook latency, Stop latency on a large repo, and concurrent swarm joins, for docs/BENCHMARKS.md.
// Usage: npm run build && npm run build:plugin && node evals/perf/run.mjs [files=20000]
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const files = Number(process.argv[2] ?? 20000);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dowel-perf-"));
const env = { ...process.env, CTX_HOME: path.join(tmp, "home") };
for (const k of ["CLAUDE_PROJECT_DIR", "CURSOR_PROJECT_DIR", "CTX_BLACKBOARD", "CTX_SWARM_ROSTER", "CTX_AGENT", "CTX_HOOK_LOG"]) delete env[k];
const clis = { npm: path.join(root, "dist/cli/index.js"), plugin: path.join(root, "plugin/dist/cli.mjs") };

// 20k loose objects would start background maintenance that repacks them while the clones below copy them.
const git = (cwd, ...args) => execFileSync("git", ["-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", "user.name=bench", "-c", "user.email=bench@example.invalid", ...args], { cwd, stdio: "ignore" });
const ms = (fn) => {
  const t = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - t) / 1e6;
};
const rows = [];
const row = (probe, xs, floor = "") => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (pct) => Math.round(s[Math.max(0, Math.ceil((pct * s.length) / 100) - 1)]);
  rows.push(`| ${probe} | ${s.length} | ${q(50)} ms | ${q(90)} ms | ${floor} |`);
};
const times = (n, fn) => Array.from({ length: n }, (_, i) => ms(() => fn(i)));
const hook = (cli, repo, event, payload) => {
  const res = spawnSync(process.execPath, [cli, "hook", event], { cwd: repo, input: JSON.stringify({ session_id: "perf", cwd: repo, ...payload }), env, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`hook ${event} exited ${res.status}: ${res.stderr}`);
};

// A repo of `files` small TS files in folders of 100, with one regex check.
const big = path.join(tmp, "big");
for (let i = 0; i < files; i++) {
  const dir = path.join(big, "src", `m${Math.floor(i / 100)}`);
  if (i % 100 === 0) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `f${i}.ts`), `export const v${i} = ${i};\n// filler line\n`);
}
fs.mkdirSync(path.join(big, ".context/checks"), { recursive: true });
fs.writeFileSync(path.join(big, ".context/config.yaml"), "repo: perf/big\n");
fs.writeFileSync(
  path.join(big, ".context/checks/no-todo.check.json"),
  JSON.stringify({ id: "no-todo", lessonId: "l", scope: ["src/**/*.ts"], description: "no TODO", rule: { type: "regex_forbid", pattern: "TODO", message: "Resolve the TODO." } }),
);
git(big, "init", "-q");
git(big, "add", "-A");
git(big, "commit", "-qm", "init");
const dirty = (repo) => {
  for (let i = 0; i < 5; i++) fs.appendFileSync(path.join(repo, `src/m${i * 37}/f${i * 3700}.ts`), "// edited\n");
  for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(repo, `src/m1/new${i}.ts`), "export const n = 1;\n");
};
const clone = (name) => {
  const dir = path.join(tmp, name);
  execFileSync("git", ["clone", "-q", "--no-hardlinks", big, dir]);
  return dir;
};

row("`node -e 0` (floor)", times(21, () => execFileSync(process.execPath, ["-e", "0"])));
const status = Array.from({ length: 7 }, (_, i) => {
  const repo = clone(`status-${i}`);
  dirty(repo);
  return ms(() => git(repo, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames"));
});
row(`\`git status\` alone, ${files} files, fresh clone (Stop floor)`, status);
for (const [name, cli] of Object.entries(clis)) {
  const load = times(21, () => execFileSync(process.execPath, [cli, "--version"], { env }));
  const floor = `${Math.round([...load].sort((a, b) => a - b)[10])} ms CLI load`;
  const read = { tool_name: "Read", tool_input: { file_path: path.join(big, "src/m0/f0.ts") } };
  const edit = { tool_name: "Edit", tool_input: { file_path: path.join(big, "src/m0/f0.ts") } };
  row(`${name}: PreToolUse (Read)`, times(21, () => hook(cli, big, "pre-tool", read)), floor);
  row(`${name}: PostToolUse (Edit, one regex rule)`, times(21, () => hook(cli, big, "post-tool", edit)), floor);

  const warm = clone(`warm-${name}`);
  dirty(warm);
  hook(cli, warm, "stop", {});
  row(`${name}: Stop, ${files} files, 8 changed, warm`, times(11, () => hook(cli, warm, "stop", {})), floor);
  const cold = Array.from({ length: 7 }, (_, i) => {
    const repo = clone(`cold-${name}-${i}`);
    hook(cli, repo, "pre-tool", {});
    dirty(repo);
    return ms(() => hook(cli, repo, "stop", {}));
  });
  row(`${name}: Stop, ${files} files, 8 changed, fresh clone`, cold, floor);
}

// 8 lanes join one worktree-free swarm at the same moment; every lane must land in the roster.
let complete = 0;
const trials = 20;
for (let t = 0; t < trials; t++) {
  const shared = path.join(tmp, `shared-${t}`);
  await Promise.all(
    Array.from({ length: 8 }, (_, i) => {
      const lane = path.join(tmp, `race-${t}`, `lane${i}`);
      fs.mkdirSync(lane, { recursive: true });
      const args = [clis.npm, "swarm", "join", "--name", "race", "--agent", `lane${i}`, "--owns", `src/l${i}/`, "--repo", lane, "--shared-state", shared];
      return new Promise((resolve) => spawn(process.execPath, args, { env, stdio: "ignore" }).on("exit", resolve));
    }),
  );
  if (fs.readdirSync(path.join(shared, "race", "roster.d")).length === 8) complete++;
}

console.log("| Probe | n | Median | p90 | Floor |\n| :--- | ---: | ---: | ---: | :--- |");
console.log(rows.join("\n"));
console.log(`\nConcurrent swarm joins: ${complete} of ${trials} trials kept all 8 lanes in the roster.`);
fs.rmSync(tmp, { recursive: true, force: true });
