#!/usr/bin/env node
// Runs a real two-agent dowel swarm on a throwaway repo and records what every command printed.
// Nothing in src/data/captured-demo.json is written by hand: the film renders CLI output from it verbatim.
//
//   node video/scripts/capture-demo.mjs            (uses ../dist/cli/index.js as `dowel`)
//
// It works in /tmp/dowel-demo-run with its own HOME, so it leaves nothing in your real home or repo.
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dowelRepo = path.resolve(here, '..', '..');
const OUT = path.resolve(here, '..', 'src', 'data', 'captured-demo.json');
const ROOT = '/tmp/dowel-demo-run';
const SEAM_COMMAND = 'npx tsc --noEmit --pretty false';

fs.rmSync(ROOT, {recursive: true, force: true});
fs.mkdirSync(path.join(ROOT, 'bin'), {recursive: true});
fs.mkdirSync(path.join(ROOT, 'home'), {recursive: true});
// `dowel` on PATH is the repo's own build, so the commands recorded are the commands a user types.
fs.writeFileSync(path.join(ROOT, 'bin', 'dowel'), `#!/bin/sh\nexec node "${path.join(dowelRepo, 'dist/cli/index.js')}" "$@"\n`, {mode: 0o755});

const env = {
  ...process.env,
  HOME: path.join(ROOT, 'home'),
  PATH: `${path.join(ROOT, 'bin')}:${process.env.PATH}`,
  GIT_AUTHOR_NAME: 'demo', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'demo', GIT_COMMITTER_EMAIL: 'demo@example.com',
  GIT_CONFIG_NOSYSTEM: '1', NO_COLOR: '1',
};
delete env.CLAUDE_PROJECT_DIR;

/** Run one shell command and keep exactly what it printed. */
const run = (cmd, cwd, input) => {
  const r = spawnSync(cmd, {cwd, env, shell: '/bin/bash', encoding: 'utf8', input, timeout: 120_000});
  return {cmd, cwd: path.relative(ROOT, cwd) || '.', stdout: r.stdout ?? '', stderr: r.stderr ?? '', exit: r.status};
};
const runAsync = (cmd, cwd, input) =>
  new Promise((resolve) => {
    const child = spawn(cmd, {cwd, env, shell: '/bin/bash'});
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (exit) => resolve({cmd, cwd: path.relative(ROOT, cwd) || '.', stdout, stderr, exit}));
    child.stdin.end(input ?? '');
  });
const quiet = (cmd, cwd) => {
  const r = run(cmd, cwd);
  if (r.exit !== 0) throw new Error(`setup step failed: ${cmd}\n${r.stdout}${r.stderr}`);
};

const FILES = {
  'package.json': JSON.stringify({name: 'refunds-demo', private: true, type: 'module'}, null, 2) + '\n',
  'tsconfig.json': JSON.stringify({compilerOptions: {target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, noEmit: true, skipLibCheck: true}, include: ['src']}, null, 2) + '\n',
  '.gitignore': 'node_modules\n',
  'src/types/order.ts': 'export interface Order {\n  id: string;\n  amount: number;\n}\n',
};
const ORDER_RENAMED = FILES['src/types/order.ts'].replace('amount: number', 'amountCents: number');
const REFUND = 'import type { Order } from "../types/order";\n\nexport function refundTotal(order: Order) {\n  return order.amount;\n}\n';
const REFUND_FIXED = REFUND.replace('order.amount', 'order.amountCents');

const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), {recursive: true});
  fs.writeFileSync(path.join(dir, rel), text);
};
const baseRepo = (dir) => {
  for (const [rel, text] of Object.entries(FILES)) write(dir, rel, text);
  fs.symlinkSync(path.join(dowelRepo, 'node_modules'), path.join(dir, 'node_modules')); // for tsc
  quiet('git init -q -b main && git add -A && git commit -q -m "base: Order has amount"', dir);
};

const cap = {
  capturedAt: new Date().toISOString(),
  tools: {
    node: process.version,
    git: run('git --version', ROOT).stdout.trim(),
    typescript: run('npx tsc --version', dowelRepo).stdout.trim(),
    dowel: run('dowel --version', ROOT).stdout.trim(),
  },
  seamCommand: SEAM_COMMAND,
  files: {orderBefore: FILES['src/types/order.ts'], orderAfter: ORDER_RENAMED, refundBroken: REFUND, refundFixed: REFUND_FIXED},
};

// ---- 1. Without dowel: two plain branches, each checked on its own, then merged. ---------------
{
  const dir = path.join(ROOT, 'without');
  baseRepo(dir);
  const w = (cap.without = {});

  quiet('git checkout -q -b agent/data main', dir);
  write(dir, 'src/types/order.ts', ORDER_RENAMED);
  w.dataDiff = run('git diff', dir);
  w.dataLocal = run('npx tsc --noEmit', dir);
  quiet('git commit -q -am "data: amount -> amountCents"', dir);

  quiet('git checkout -q -b agent/api main', dir);
  write(dir, 'src/api/refund.ts', REFUND);
  quiet('git add -A', dir);
  w.apiDiff = run('git diff --cached', dir);
  w.apiLocal = run('npx tsc --noEmit', dir);
  quiet('git commit -q -m "api: refundTotal"', dir);

  quiet('git checkout -q main', dir);
  w.merge = run('git merge agent/data agent/api && npx tsc --noEmit', dir);
}

// ---- 2. With dowel: the same two edits in a swarm, each agent ending its turn through the Stop hook.
{
  const dir = path.join(ROOT, 'refunds');
  baseRepo(dir);
  const d = (cap.withDowel = {});

  d.init = run('dowel init', dir);
  // The seam check is opt-in: one line of config names the typecheck to run on the shadow merge.
  const configPath = path.join(dir, '.context', 'config.yaml');
  const YAML = (await import(path.join(dowelRepo, 'node_modules', 'yaml', 'dist', 'index.js'))).default;
  const config = YAML.parse(fs.readFileSync(configPath, 'utf8')) ?? {};
  config.swarm = {...(config.swarm ?? {}), seam_check_command: SEAM_COMMAND};
  fs.writeFileSync(configPath, YAML.stringify(config));
  d.configLine = `swarm.seam_check_command: ${SEAM_COMMAND}`;
  quiet('git add -A && git commit -q -m "dowel init"', dir);

  // --branch gives the swarm the same branch names as the plain run, so both merges read alike.
  d.spawnData = run('dowel swarm spawn data --name refunds \\\n    --owns src/types/ --branch agent/data', dir);
  d.spawnApi = run('dowel swarm spawn api --name refunds \\\n    --owns src/api/ --branch agent/api', dir);
  d.worktrees = run('git worktree list', dir);
  const worktreeOf = (branch) => {
    const line = d.worktrees.stdout.split('\n').find((l) => l.includes(`[${branch}]`));
    if (!line) throw new Error(`no worktree on ${branch}:\n${d.worktrees.stdout}`);
    return line.split(/\s+/)[0];
  };
  const dataWt = worktreeOf('agent/data');
  const apiWt = worktreeOf('agent/api');
  d.branches = {data: 'agent/data', api: 'agent/api'};

  // The same two edits.
  write(dataWt, 'src/types/order.ts', ORDER_RENAMED);
  d.dataDiff = run('git diff', dataWt);
  d.dataLocal = run('npx tsc --noEmit', dataWt);

  write(apiWt, 'src/api/refund.ts', REFUND);
  quiet('git add src/api/refund.ts', apiWt);
  d.apiDiff = run('git diff --cached', apiWt);
  d.apiLocal = run('npx tsc --noEmit', apiWt);

  // Both agents try to end their turn. Claude Code runs `dowel hook stop` with this payload on stdin.
  const payload = (wt, session, active) => JSON.stringify({hook_event_name: 'Stop', session_id: session, cwd: wt, stop_hook_active: active});
  // Run side by side, as they would be: each publishes its files, waits for the other, then checks the shadow merge.
  const dataStop = runAsync('dowel hook stop', dataWt, payload(dataWt, 'data-1', false));
  const apiStop = runAsync('dowel hook stop', apiWt, payload(apiWt, 'api-1', false));
  [d.stopData, d.stopApi] = await Promise.all([dataStop, apiStop]);

  // The api agent repairs its own file and stops again.
  write(apiWt, 'src/api/refund.ts', REFUND_FIXED);
  d.fixDiff = run('git diff', apiWt);
  d.stopApiAfterFix = run('dowel hook stop', apiWt, payload(apiWt, 'api-1', true));

  quiet('git commit -q -am "data: amount -> amountCents"', dataWt);
  quiet('git add -A src && git commit -q -m "api: refundTotal"', apiWt);
  d.merge = run('git merge agent/data agent/api && npx tsc --noEmit', dir);
}

fs.mkdirSync(path.dirname(OUT), {recursive: true});
fs.writeFileSync(OUT, JSON.stringify(cap, null, 2) + '\n');
console.log(`wrote ${OUT}`);
