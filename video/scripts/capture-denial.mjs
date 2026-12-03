#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeDeclarativeCheck} from '../../dist/engine/check-generator.js';

const cli = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));
const output = new URL('../src/data/captured-denial.json', import.meta.url);
const repo = mkdtempSync('/tmp/dowel-denial-');
const env = {...process.env, HOME: join(repo, 'home'), CTX_HOME: join(repo, 'local'), NO_COLOR: '1'};
for (const key of ['CLAUDE_PROJECT_DIR', 'CTX_BLACKBOARD', 'CTX_HOOK_LOG']) delete env[key];

const file = 'src/auth.ts';
const fixHint = 'Log the event without the token.';
const shell = "sed -i 's/token/raw/' src/auth.ts";
const capture = (hook, event, tool, input) => {
  const run = spawnSync(process.execPath, [cli, 'hook', hook], {
    cwd: repo, env, encoding: 'utf8', timeout: 10000,
    input: JSON.stringify({cwd: repo, session_id: 'demo', hook_event_name: event, tool_name: tool, tool_input: input}),
  });
  if (run.error) throw run.error;
  assert.equal(run.status, 2, run.stderr);
  assert.doesNotMatch(run.stdout + run.stderr, /Fix:|Log the event without the token\./);
  return {cmd: `dowel hook ${hook}`, stdout: run.stdout, stderr: run.stderr, exit: run.status};
};

try {
  const git = spawnSync('git', ['init', '-q'], {cwd: repo, env, encoding: 'utf8'});
  assert.equal(git.status, 0, git.stderr);
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, file), 'export function signIn(token: string) {\n  console.log(token);\n}\n');
  writeDeclarativeCheck(repo, {
    id: 'no-auth-log', lessonId: 'auth', scope: [file], exclude: [], severity: 'error',
    description: 'Keep tokens out of logs.',
    rule: {type: 'ast_forbid_call', callee: 'console.log', message: 'Keep tokens out of logs.', fixHint},
  });

  const first = capture('post-tool', 'PostToolUse', 'Edit', {file_path: file});
  const repeat = capture('post-tool', 'PostToolUse', 'Edit', {file_path: file});
  const workaround = capture('pre-tool', 'PreToolUse', 'Bash', {command: shell});
  assert.match(first.stderr, /DENIED \[no-auth-log\] src\/auth\.ts:2/);
  assert.doesNotMatch(first.stderr, /REPEAT DENIAL/);
  assert.match(repeat.stderr, /REPEAT DENIAL \(attempt 2,/);
  assert.match(workaround.stderr, /is a workaround and is blocked \(attempt 3\)/);

  const json = JSON.stringify({shell, first, repeat, workaround}, null, 2);
  assert.ok(!json.includes(repo), 'The capture includes the temporary repo path');
  // Escape the CLI separator in the JSON source while preserving decoded stderr byte for byte.
  writeFileSync(output, json.replaceAll('\u2014', '\\u2014') + '\n');
  console.log('Captured post-tool denial (exit 2), repeat (attempt 2), and Bash block (exit 2).');
} finally {
  rmSync(repo, {recursive: true, force: true});
}
