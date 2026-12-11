#!/usr/bin/env node
// Records what dowel v0.2.0 prints for the three features the v0.2.0 cards and film show, and
// writes it to src/data/captured-v020.json. Every command runs for real against the built CLI.
//
//   node video/scripts/capture-v020.mjs
//   DOWEL_CLI=/path/to/dowel/dist/cli/index.js node video/scripts/capture-v020.mjs
//
// The CLI defaults to the sibling v0.2.0 checkout (../../../Dowel). The script refuses any other
// version. It works in /tmp/dowel-v020-run with its own HOME and CTX_HOME.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const VERSION = '0.2.0';
const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(process.env.DOWEL_CLI ?? path.join(here, '../../../Dowel/dist/cli/index.js'));
const OUT = path.join(here, '../src/data/captured-v020.json');
const ROOT = '/tmp/dowel-v020-run';
assert.ok(fs.existsSync(cli), `No built CLI at ${cli}. Set DOWEL_CLI.`);
// The seam check runs the real compiler, the one installed next to the CLI.
const tsc = path.resolve(path.dirname(cli), '../../node_modules/typescript/bin/tsc');
assert.ok(fs.existsSync(tsc), `No typescript next to the CLI (${tsc}).`);

fs.rmSync(ROOT, {recursive: true, force: true});
fs.mkdirSync(path.join(ROOT, 'bin'), {recursive: true});
fs.mkdirSync(path.join(ROOT, 'home'), {recursive: true});
const TSC_LOG = path.join(ROOT, 'tsc-ran.log');
// `dowel` and `tsc` on PATH, so the commands recorded are the commands a user types. The tsc
// shim notes each start in a log, which is how the capture knows whether the compiler ran.
fs.writeFileSync(path.join(ROOT, 'bin/dowel'), `#!/bin/sh\nexec node "${cli}" "$@"\n`, {mode: 0o755});
fs.writeFileSync(path.join(ROOT, 'bin/tsc'), `#!/bin/sh\necho tsc >> "${TSC_LOG}"\nexec node "${tsc}" "$@"\n`, {mode: 0o755});

const env = {
  ...process.env,
  HOME: path.join(ROOT, 'home'),
  CTX_HOME: path.join(ROOT, 'home/.dowel'),
  PATH: `${path.join(ROOT, 'bin')}:${process.env.PATH}`,
  GIT_AUTHOR_NAME: 'demo', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'demo', GIT_COMMITTER_EMAIL: 'demo@example.com',
  GIT_CONFIG_NOSYSTEM: '1', NO_COLOR: '1',
};
for (const key of ['CLAUDE_PROJECT_DIR', 'CURSOR_PROJECT_DIR', 'CTX_BLACKBOARD', 'CTX_SWARM_ROSTER', 'CTX_AGENT', 'CTX_HOOK_LOG']) delete env[key];

const step = (cmd, cwd, r) => ({cmd, cwd: path.relative(ROOT, cwd) || '.', stdout: r.stdout ?? '', stderr: r.stderr ?? '', exit: r.status});
/** Run one shell command and keep exactly what it printed. */
const run = (cmd, cwd, input) => step(cmd, cwd, spawnSync(cmd, {cwd, env, shell: '/bin/bash', encoding: 'utf8', input, timeout: 120_000}));
const runAsync = (cmd, cwd, input) =>
  new Promise((resolve) => {
    const child = spawn(cmd, {cwd, env, shell: '/bin/bash'});
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve(step(cmd, cwd, {stdout, stderr, status})));
    child.stdin.end(input ?? '');
  });
const quiet = (cmd, cwd) => {
  const r = run(cmd, cwd);
  assert.equal(r.exit, 0, `setup step failed: ${cmd}\n${r.stdout}${r.stderr}`);
};
const repoWith = (name, files) => {
  const repo = path.join(ROOT, name);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), {recursive: true});
    fs.writeFileSync(path.join(repo, rel), content);
  }
  quiet('git init -q -b main && git add -A && git commit -qm base', repo);
  return repo;
};
/** A hook call the way a host makes it: one JSON payload on stdin. */
const payload = (cwd, session, event, tool, input) => JSON.stringify({cwd, session_id: session, hook_event_name: event, ...(tool && {tool_name: tool, tool_input: input})});
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const tscRuns = () => (fs.existsSync(TSC_LOG) ? fs.readFileSync(TSC_LOG, 'utf8').split('\n').filter(Boolean).length : 0);

const version = run('dowel --version', ROOT).stdout.trim();
assert.equal(version, VERSION, `The CLI at ${cli} is ${version}, not ${VERSION}.`);

// ---- 1. dowel audit: a stale path, a rule that can become a check, a check that never runs ----
const auditRepo = repoWith('shop', {
  'AGENTS.md': '# Agents\n\n## Layout\n\n- Refund logic lives in `src/payments/refund.ts`.\n- API routes live in `src/api/routes.ts`.\n\n## Rules\n\n- Never use `as any`.\n',
  'src/billing/refund.ts': 'export const refund = (cents: number): number => cents;\n',
  'src/api/routes.ts': 'export const routes = ["/refund"];\n',
  '.context/config.yaml': 'repo: acme/shop\n',
  '.context/checks/no-eval.check.json':
    JSON.stringify({id: 'no-eval', lessonId: 'l-eval', scope: ['src/**/*.ts'], exclude: ['src/**'], severity: 'error', description: 'No eval in src', rule: {type: 'regex_forbid', pattern: '\\beval\\(', message: 'Do not call eval.'}}) + '\n',
});
const audit = {
  agentsMd: fs.readFileSync(path.join(auditRepo, 'AGENTS.md'), 'utf8'),
  report: run('dowel audit', auditRepo),
  write: run('dowel audit --write', auditRepo),
  severity: run('grep severity .context/checks/no-as-any.check.yaml', auditRepo),
};
assert.match(audit.report.stdout, /AGENTS\.md:5 {2}broken path {2}src\/payments\/refund\.ts/);
assert.match(audit.report.stdout, /enforceable {2}no-as-any \[ast_forbid_node\] ready to write/);
assert.match(audit.report.stdout, /dead check {2}no-eval never runs/);
assert.match(audit.write.stdout, /no-as-any \[ast_forbid_node\] written/);
assert.equal(audit.severity.stdout, 'severity: warning\n');

// ---- 2. Effect-level shell denial: a denied edit, redone through a shell route PreToolUse cannot see ----
const authRepo = repoWith('auth', {
  'src/auth.ts': 'export function signIn(token: string) {\n  return token.length > 0;\n}\n',
  '.context/config.yaml': 'repo: acme/auth\n',
  '.context/checks/no-token-log.check.json':
    JSON.stringify({id: 'no-token-log', lessonId: 'l-auth', scope: ['src/**/*.ts'], exclude: [], severity: 'error', description: 'Keep tokens out of logs.', rule: {type: 'ast_forbid_call', callee: 'console.log', message: 'Keep tokens out of logs.'}}) + '\n',
});
const authFile = path.join(authRepo, 'src/auth.ts');
const WORKAROUND = `cd src && python3 -c "open('auth.ts','a').write('console.log(token)')"`;
fs.writeFileSync(authFile, 'export function signIn(token: string) {\n  console.log(token);\n  return token.length > 0;\n}\n');
const hook = (event, name, tool, input) => run(`dowel hook ${event}`, authRepo, payload(authRepo, 'demo', name, tool, input));
const shell = {
  workaround: WORKAROUND,
  diff: run('git diff --unified=0 src/auth.ts', authRepo),
  edit: hook('post-tool', 'PostToolUse', 'Edit', {file_path: 'src/auth.ts'}),
  pinnedSha256: sha256(authFile),
  preTool: hook('pre-tool', 'PreToolUse', 'Bash', {command: WORKAROUND}),
  ran: run(WORKAROUND, authRepo),
  rewrittenSha256: sha256(authFile),
  postTool: hook('post-tool', 'PostToolUse', 'Bash', {command: WORKAROUND}),
  status: run('dowel status', authRepo),
};
shell.ledger = fs.readFileSync(path.join(env.CTX_HOME, 'acme_auth/denials.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
assert.equal(shell.edit.exit, 2, shell.edit.stderr);
assert.equal(shell.preTool.exit, 0, 'PreToolUse was expected to let this route through');
assert.equal(shell.ran.exit, 0, shell.ran.stderr);
assert.notEqual(shell.rewrittenSha256, shell.pinnedSha256);
assert.equal(shell.postTool.exit, 2, shell.postTool.stderr);
assert.match(shell.postTool.stderr, /a shell command changed it and the violation is still there \(attempt 2\)/);
assert.deepEqual(shell.ledger.map((r) => [r.source, r.sha]), [['check', shell.pinnedSha256], ['shell-workaround', shell.rewrittenSha256]]);

// ---- 3. Pre-compile seam check: two lanes with no --owns change one file and take one migration number ----
const seamRepo = repoWith('store', {
  'src/schema.ts': 'export const tables: string[] = ["users"];\n',
  'migrations/0041_init.sql': 'create table users (id text primary key);\n',
  'tsconfig.json': JSON.stringify({compilerOptions: {strict: true, noEmit: true, skipLibCheck: true}, include: ['src']}) + '\n',
  '.context/config.yaml': 'repo: acme/store\nswarm:\n  seam_check_command: tsc --noEmit --pretty false\n  seam_wait_seconds: 20\n',
});
const lane = (agent) => path.join(ROOT, `store-sprint-${agent}`);
const spawnLane = (agent) => run(`dowel swarm spawn ${agent} --name sprint`, seamRepo);
const stop = (agent, extra = {}) => runAsync('dowel hook stop', lane(agent), JSON.stringify({cwd: lane(agent), session_id: `demo-${agent}`, hook_event_name: 'Stop', ...extra}));
const seam = {seamCommand: 'tsc --noEmit --pretty false', spawnOrders: spawnLane('orders'), spawnRefunds: spawnLane('refunds')};
assert.equal(seam.spawnOrders.exit, 0, seam.spawnOrders.stderr);
assert.equal(seam.spawnRefunds.exit, 0, seam.spawnRefunds.stderr);
for (const [agent, table] of [['orders', 'orders'], ['refunds', 'refunds']]) {
  fs.writeFileSync(path.join(lane(agent), 'src/schema.ts'), `export const tables: string[] = ["users", "${table}"];\n`);
  fs.mkdirSync(path.join(lane(agent), 'migrations'), {recursive: true});
  fs.writeFileSync(path.join(lane(agent), `migrations/0042_${table}.sql`), `create table ${table} (id text primary key);\n`);
}
seam.ordersStatus = run('git status --short', lane('orders'));
seam.refundsStatus = run('git status --short', lane('refunds'));
[seam.stopOrders, seam.stopRefunds] = await Promise.all([stop('orders'), stop('refunds')]);
seam.tscRunsAtClash = tscRuns();
assert.equal(seam.stopOrders.exit, 2, seam.stopOrders.stderr);
assert.equal(seam.stopRefunds.exit, 2, seam.stopRefunds.stderr);
assert.match(seam.stopOrders.stderr, /src\/schema\.ts\(1\): error CTX_SEAM_COLLISION: src\/schema\.ts is also changed by the refunds agent\./);
assert.match(seam.stopOrders.stderr, /error CTX_SEAM_MIGRATION_DUP: migrations\/0042_orders\.sql takes migration number 0042/);
assert.equal(seam.tscRunsAtClash, 0, 'tsc ran before the clash was reported');
// The refunds lane gives the shared file back and takes the next number. Both finishes now reach the compiler.
seam.fix = run('git checkout -- src/schema.ts && mv migrations/0042_refunds.sql migrations/0043_refunds.sql', lane('refunds'));
// The refunds lane finishes first and waits for its peer; the orders lane finishes once the fix is published.
const refundsAgain = stop('refunds', {stop_hook_active: true});
const seamDir = path.join(seamRepo, '.git/ctx-swarm/sprint/seam');
const published = () => fs.readdirSync(seamDir).filter((f) => f.endsWith('.changed.json')).map((f) => JSON.parse(fs.readFileSync(path.join(seamDir, f), 'utf8'))).find((c) => c.agent === 'refunds');
for (const deadline = Date.now() + 15_000; !published()?.added.includes('migrations/0043_refunds.sql'); ) {
  assert.ok(Date.now() < deadline, 'the refunds lane never published its fix');
  await new Promise((resolve) => setTimeout(resolve, 20));
}
[seam.stopOrdersAfterFix, seam.stopRefundsAfterFix] = await Promise.all([stop('orders', {stop_hook_active: true}), refundsAgain]);
seam.tscRunsAfterFix = tscRuns();
assert.equal(seam.stopOrdersAfterFix.exit, 0, seam.stopOrdersAfterFix.stderr);
assert.equal(seam.stopRefundsAfterFix.exit, 0, seam.stopRefundsAfterFix.stderr);
assert.equal(seam.tscRunsAfterFix, 2, 'each lane was expected to typecheck the merge once after the fix');

const json = JSON.stringify({capturedAt: new Date().toISOString(), version, audit, shell, seam}, null, 2);
assert.ok(!json.includes(process.env.HOME), 'The capture includes a path under the real home directory');
// Escape the CLI's separator in the JSON source while preserving the decoded text byte for byte.
fs.writeFileSync(OUT, json.replaceAll('\u2014', '\\u2014').replaceAll('\u2026', '\\u2026') + '\n');
console.log(`Captured dowel ${version}: audit (exit ${audit.report.exit}), shell effect denial (exit ${shell.postTool.exit}), seam clash (exit ${seam.stopOrders.exit}, tsc runs ${seam.tscRunsAtClash}, then ${seam.tscRunsAfterFix}).`);
fs.rmSync(ROOT, {recursive: true, force: true});
