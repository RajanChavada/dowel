// Runs the dowel CLI (the repo's own build, or $DOWEL_BIN) through the examples the site quotes,
// and prints what it really writes. `node scripts/real-output.mjs --write` saves src/data/real-output.json;
// tests/content.spec.ts runs it again and fails if the site's copy has drifted from the CLI.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quickstart } from '../src/data/quickstart.mjs';

const web = fileURLToPath(new URL('../', import.meta.url));
const repo = path.resolve(web, '..');
const cli = path.resolve(process.env.DOWEL_BIN ?? path.join(repo, 'dist/cli/index.js'));
const tsc = path.join(repo, 'node_modules/.bin/tsc');

const run = (cmd, args, opts) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, ...opts });
const bash = (script, cwd, env) => run('bash', ['-c', script], { cwd, env });

function withTemp(prefix, fn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const write = (root, files) => {
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
};

// Two agents in their own worktrees. data renames Order.amount; meanwhile api writes a new
// refundTotal() that reads order.amount. Each worktree compiles. The merge does not.
export const seamFiles = {
  oldOrder: 'export interface Order {\n  id: string;\n  amount: number;\n}\n',
  order: 'export interface Order {\n  id: string;\n  amountCents: number;\n}\n',
  refund: 'import type { Order } from "../types/order";\n\nexport function refundTotal(order: Order) {\n  return order.amount;\n}\n',
};
export const seamCommand = 'npx tsc --noEmit --pretty false';

function seam() {
  return withTemp('dowel-seam-', (dir) => {
    const command = `${tsc} --noEmit --pretty false`;
    const config = `repo: demo\nswarm:\n  seam_check_command: ${JSON.stringify(command)}\n  seam_wait_seconds: 5\n`;
    const tsconfig = JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ['src'] });
    const roster = { agents: { data: { owns: ['src/types/'] }, api: { owns: ['src/api/'] } } };
    const rosterPath = path.join(dir, 'run/roster.json');
    write(dir, { 'run/roster.json': JSON.stringify(roster) });
    const data = path.join(dir, 'data');
    const api = path.join(dir, 'api');
    write(data, { 'tsconfig.json': tsconfig, 'src/types/order.ts': seamFiles.order, '.context/config.yaml': config });
    write(api, { 'tsconfig.json': tsconfig, 'src/types/order.ts': seamFiles.oldOrder, 'src/api/refund.ts': seamFiles.refund, '.context/config.yaml': config });
    const dataTsc = bash(command, data);
    const apiTsc = bash(command, api);
    // What the scratch copy holds: api's checkout with data's owned folder on top.
    const merged = path.join(dir, 'merged');
    write(merged, { 'tsconfig.json': tsconfig, 'src/types/order.ts': seamFiles.order, 'src/api/refund.ts': seamFiles.refund });
    const mergedTsc = bash(command, merged);

    const stop = (agent, ws) => run(cli, ['hook', 'stop'], {
      cwd: ws,
      env: { ...process.env, CTX_HOME: path.join(dir, 'home'), CLAUDE_PROJECT_DIR: ws, CTX_SWARM_ROSTER: rosterPath, CTX_AGENT: agent, NODE_NO_WARNINGS: '1' },
      input: JSON.stringify({ session_id: agent, cwd: ws, stop_hook_active: true }),
    });
    const { publishSnapshot } = seamModule;
    publishSnapshot(data, path.join(dir, 'run/seam'), 'data', roster.agents.data.owns);
    const held = stop('api', api);
    const dataStop = stop('data', data);
    // The repair: api reads the new field. The merged copy now compiles.
    write(merged, { 'src/api/refund.ts': seamFiles.refund.replace('order.amount', 'order.amountCents') });
    const fixed = bash(command, merged);
    return {
      command: seamCommand,
      dataTscExit: dataTsc.status,
      apiTscExit: apiTsc.status,
      mergedTsc: mergedTsc.stdout.trim(),
      mergedExit: mergedTsc.status,
      stderr: held.stderr,
      exit: held.status,
      dataStopExit: dataStop.status,
      dataStopStderr: dataStop.stderr,
      fixedExit: fixed.status,
    };
  });
}

function audit() {
  return withTemp('dowel-audit-', (cwd) => {
    const instructions = '# Project\n\nRead `docs/api.md` before editing.\nRun `npm run verify` after changes.\n';
    write(cwd, { 'AGENTS.md': instructions, 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
    const file = run('cat', ['AGENTS.md'], { cwd });
    const result = run(cli, ['audit'], { cwd });
    return { instructions: file.stdout, catExit: file.status, stdout: result.stdout, exit: result.status };
  });
}

function guard() {
  return withTemp('dowel-guard-', (bin) => {
    fs.symlinkSync(cli, path.join(bin, 'dowel'));
    for (const agent of ['.claude', '.cursor', '.codex']) fs.mkdirSync(path.join(bin, agent));
    const env = { ...process.env, HOME: bin, PATH: `${bin}:${process.env.PATH}`, CTX_HOME: bin, NODE_NO_WARNINGS: '1' };
    const result = bash([quickstart.init, quickstart.pin, 'echo "$?"', quickstart.skip].join('\n\n'), bin, env);
    const lines = result.stdout.split('\n');
    const scratch = lines[0].split(' in ')[1];
    const direct = run(cli, ['guard'], { cwd: scratch, env });
    fs.rmSync(scratch, { recursive: true, force: true });
    return {
      status: result.status,
      init: lines.slice(1, 5).join('\n'),
      baseline: lines[5],
      baselineExit: Number(lines[6]),
      block: result.stderr + lines[7],
      directExit: direct.status,
      directSame: direct.stderr === result.stderr + '\n',
    };
  });
}

// A Claude Code agent is denied an edit, then tries the same write through sed.
async function denial() {
  const { writeDeclarativeCheck } = await import(path.join(repo, 'dist/engine/check-generator.js'));
  return withTemp('dowel-denial-', (dir) => {
    const ws = path.join(dir, 'repo');
    write(ws, { 'src/auth/login.ts': 'export const login = (jwt: string) => { console.log(jwt); return Boolean(jwt); };\n' });
    writeDeclarativeCheck(ws, {
      id: 'no-console-in-auth', lessonId: 'auth-logging', scope: ['src/auth/**/*.ts'], exclude: [], severity: 'error',
      description: 'No console.log in src/auth',
      rule: { type: 'ast_forbid_call', callee: 'console.log', message: 'Do not log in src/auth.', fixHint: 'Use the redacting logger.' },
    });
    const env = { ...process.env, CTX_HOME: path.join(dir, 'home'), NODE_NO_WARNINGS: '1' };
    const hook = (event, payload) => run(cli, ['hook', event], { cwd: ws, env, input: JSON.stringify({ session_id: 's1', cwd: ws, ...payload }) });
    const edit = hook('post-tool', { tool_name: 'Edit', tool_input: { file_path: path.join(ws, 'src/auth/login.ts') } });
    const command = "sed -i 's/console.log/console.info/' src/auth/login.ts";
    const sed = hook('pre-tool', { tool_name: 'Bash', tool_input: { command } });
    const checkYaml = fs.readFileSync(path.join(ws, '.context/checks/no-console-in-auth.check.yaml'), 'utf8');
    return { checkYaml, editExit: edit.status, command, stderr: sed.stderr, exit: sed.status };
  });
}

// Two worktrees from one commit; data posts the new contract.
function note() {
  return withTemp('dowel-note-', (dir) => {
    const main = path.join(dir, 'app');
    write(main, { 'src/types/order.ts': seamFiles.order.replace('amountCents', 'amount') });
    const env = { ...process.env, CTX_HOME: path.join(dir, 'home'), NODE_NO_WARNINGS: '1', GIT_AUTHOR_NAME: 'demo', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'demo', GIT_COMMITTER_EMAIL: 'demo@example.com' };
    bash('git init -q && git add -A && git commit -qm init', main, env);
    for (const [agent, owns] of [['data', 'src/types/'], ['api', 'src/api/']]) {
      run(cli, ['swarm', 'spawn', agent, '--name', 'sprint', '--owns', owns], { cwd: main, env });
    }
    const worktree = (agent) => {
      const list = bash('git worktree list --porcelain', main, env).stdout;
      return list.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).find((p) => p.includes(agent) && p !== main);
    };
    const fact = 'Order.amount is now Order.amountCents, an integer in cents (src/types/order.ts).';
    const posted = run(cli, ['note', fact], { cwd: worktree('data'), env });
    const api = worktree('api');
    const pre = run(cli, ['hook', 'pre-tool'], { cwd: api, env: { ...env, CLAUDE_PROJECT_DIR: api }, input: JSON.stringify({ session_id: 's2', cwd: api, tool_name: 'Read', tool_input: { file_path: path.join(api, 'src/api/refund.ts') } }) });
    return { fact, posted: posted.stdout.trim(), postedExit: posted.status, peer: pre.stdout.trim(), peerErr: pre.stderr.trim() };
  });
}

let seamModule;
export async function realOutput() {
  seamModule = await import(path.join(repo, 'dist/core/seam.js'));
  return { seam: seam(), guard: guard(), denial: await denial(), note: note(), audit: audit() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = await realOutput();
  const json = JSON.stringify(out, null, 2) + '\n';
  if (process.argv.includes('--write')) fs.writeFileSync(path.join(web, 'src/data/real-output.json'), json);
  process.stdout.write(json);
}
