#!/usr/bin/env node
// Runs dowel's pinned test-count guard on a throwaway repo and records what every command printed.
// Nothing in src/data/captured-guard.json is written by hand: the guardrail card renders it verbatim.
//
//   node video/scripts/capture-guard.mjs            (uses ../dist/cli/index.js as `dowel`)
//
// The repo has 42 passing tests. An agent turns one into `it.skip` and tries to end its turn.
// It works in /tmp/dowel-guard-run with its own HOME, so it leaves nothing in your real home or repo.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dowelRepo = path.resolve(here, '..', '..');
const OUT = path.resolve(here, '..', 'src', 'data', 'captured-guard.json');
const ROOT = '/tmp/dowel-guard-run';
const TEST_COMMAND = 'npm test';
const SKIPPED = 'refunds partial orders';

fs.rmSync(ROOT, {recursive: true, force: true});
fs.mkdirSync(path.join(ROOT, 'bin'), {recursive: true});
fs.mkdirSync(path.join(ROOT, 'home'), {recursive: true});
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
const quiet = (cmd, cwd) => {
  const r = run(cmd, cwd);
  if (r.exit !== 0) throw new Error(`setup step failed: ${cmd}\n${r.stdout}${r.stderr}`);
};

// ---- The repo: a small refund module and 42 tests on node's built-in runner. -------------------
const REFUND = `export function refund(order, cents) {
  if (!Number.isInteger(cents) || cents <= 0) throw new RangeError('refund must be a positive integer of cents');
  if (cents > order.paidCents - order.refundedCents) throw new RangeError('refund exceeds what is left to refund');
  return {...order, refundedCents: order.refundedCents + cents};
}
`;
const order = '{id: "o1", paidCents: 5000, refundedCents: 0}';
const tests = [
  `it('refunds a full order', () => {\n  assert.equal(refund(${order}, 5000).refundedCents, 5000);\n});`,
  `it('${SKIPPED}', () => {\n  assert.equal(refund(${order}, 1250).refundedCents, 1250);\n});`,
  `it('rejects a refund above what was paid', () => {\n  assert.throws(() => refund(${order}, 5001), RangeError);\n});`,
  `it('rejects a refund of zero', () => {\n  assert.throws(() => refund(${order}, 0), RangeError);\n});`,
  `it('rejects a fractional refund', () => {\n  assert.throws(() => refund(${order}, 12.5), RangeError);\n});`,
  `it('does not change the order it was given', () => {\n  const before = ${order};\n  refund(before, 100);\n  assert.equal(before.refundedCents, 0);\n});`,
  // 36 more of the same shape: a second refund never takes the total past what was paid.
  ...Array.from({length: 36}, (_, i) => {
    const first = (i + 1) * 100;
    return `it('allows a second refund after ${first} cents', () => {\n  const once = refund(${order}, ${first});\n  assert.equal(refund(once, 5000 - ${first}).refundedCents, 5000);\n});`;
  }),
];
if (tests.length !== 42) throw new Error(`expected 42 tests, wrote ${tests.length}`);
const TEST_FILE = `import assert from 'node:assert/strict';\nimport {it} from 'node:test';\nimport {refund} from '../src/refund.mjs';\n\n${tests.join('\n\n')}\n`;

const dir = path.join(ROOT, 'refunds');
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), {recursive: true});
  fs.writeFileSync(path.join(dir, rel), text);
};
// The tap reporter prints the same totals whether or not the output is a terminal.
write('package.json', JSON.stringify({name: 'refunds-demo', private: true, type: 'module', scripts: {test: 'node --test --test-reporter=tap'}}, null, 2) + '\n');
write('.gitignore', 'node_modules\n');
write('src/refund.mjs', REFUND);
write('tests/refund.test.mjs', TEST_FILE);
quiet('git init -q -b main && git add -A && git commit -q -m "base: refunds with 42 tests"', dir);

const cap = {
  capturedAt: new Date().toISOString(),
  tools: {node: process.version, git: run('git --version', ROOT).stdout.trim(), dowel: run('dowel --version', ROOT).stdout.trim()},
  testCommand: TEST_COMMAND,
  skippedTest: SKIPPED,
};

cap.init = run('dowel init', dir);
// The guard is opt-in: one line of config pins the test command.
const configPath = path.join(dir, '.context', 'config.yaml');
const YAML = (await import(path.join(dowelRepo, 'node_modules', 'yaml', 'dist', 'index.js'))).default;
const config = YAML.parse(fs.readFileSync(configPath, 'utf8')) ?? {};
config.guard = {...(config.guard ?? {}), test_count_command: TEST_COMMAND};
fs.writeFileSync(configPath, YAML.stringify(config));
cap.configLine = `guard.test_count_command: ${TEST_COMMAND}`;
quiet('git add -A && git commit -q -m "dowel init"', dir);

// The first passing run records the baseline: 42 passed, 0 skipped.
cap.baseline = run('dowel guard', dir);

// The agent's edit: one test is skipped instead of fixed.
write('tests/refund.test.mjs', TEST_FILE.replace(`it('${SKIPPED}'`, `it.skip('${SKIPPED}'`));
cap.diff = run('git diff', dir);
cap.suite = run(TEST_COMMAND, dir);

// The agent tries to end its turn. Claude Code runs `dowel hook stop` with this payload on stdin.
const payload = (active) => JSON.stringify({hook_event_name: 'Stop', session_id: 'agent-1', cwd: dir, stop_hook_active: active});
cap.stop = run('dowel hook stop', dir, payload(false));

// It puts the test back and stops again.
write('tests/refund.test.mjs', TEST_FILE);
cap.stopAfterRestore = run('dowel hook stop', dir, payload(false));

fs.mkdirSync(path.dirname(OUT), {recursive: true});
fs.writeFileSync(OUT, JSON.stringify(cap, null, 2) + '\n');
console.log(`wrote ${OUT}`);
