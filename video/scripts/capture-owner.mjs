#!/usr/bin/env node
// Records who receives a broken import in a dowel v0.1.3 swarm, for the v0.1.3 retrospective film
// and cards, and writes src/data/captured-owner.json. Every command runs for real: git, the
// built dowel CLI and the TypeScript compiler installed next to it. Nothing is a stand-in.
//
//   node video/scripts/capture-owner.mjs <v0.1.3 dist/cli/index.js> [<v0.1.2 dist/cli/index.js>]
//
// One base commit, two agents: api drops the `list` alias from src/api/routes.ts and client adds
// src/api-client.ts, which imports `list`. Then:
//   1. without dowel  each branch typechecks, Git merges them, and the same tsc fails
//   2. with dowel     the same edits in a fresh swarm (api owns src/api, client owns
//                     src/api-client.ts), both first Stops at once: only client is blocked
//   3. repair         a demo edit to client only, then a fresh merge and the same tsc
// With a second CLI it also runs step 2 on v0.1.2 as a control, which matched owned paths by text
// prefix. The control is kept in the proof folder only; the film does not compare versions.
//
// The JSON holds no timestamps and the commits have fixed dates, so a repeat run writes the same
// bytes. Raw output, hook records and the control go to out/v0.1.3-owner/proof (ignored by git).
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const VERSION = '0.1.3';
const CONTROL_VERSION = '0.1.2';
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '../src/data/captured-owner.json');
const PROOF = path.join(here, '../out/v0.1.3-owner/proof');

const [cliArg, controlArg] = process.argv.slice(2);
assert.ok(cliArg, 'Usage: node video/scripts/capture-owner.mjs <v0.1.3 dist/cli/index.js> [<v0.1.2 dist/cli/index.js>]');
const cli = fs.realpathSync(cliArg);
const controlCli = controlArg ? fs.realpathSync(controlArg) : null;
// The compiler is the TypeScript package installed beside the CLI, linked onto PATH as is.
const tsc = fs.realpathSync(path.resolve(path.dirname(cli), '../../node_modules/typescript/bin/tsc'));
const tsPackage = JSON.parse(fs.readFileSync(path.resolve(path.dirname(tsc), '../package.json'), 'utf8'));
assert.equal(tsPackage.name, 'typescript', `${tsc} is not the TypeScript compiler`);

// Every fixture command runs in a directory made here, now, under the system temp dir: never in
// this checkout or any other. `inScratch` is checked before each command and each write.
const TMP = fs.realpathSync(os.tmpdir());
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'dowel-owner-')));
const CHECKOUT = fs.realpathSync(path.join(here, '../..'));
assert.ok(path.dirname(ROOT) === TMP && path.basename(ROOT).startsWith('dowel-owner-'), `scratch ${ROOT} is not a new directory in ${TMP}`);
assert.deepEqual(fs.readdirSync(ROOT), [], `scratch ${ROOT} is not empty`);
assert.ok(!`${ROOT}/`.startsWith(`${CHECKOUT}/`) && !`${CHECKOUT}/`.startsWith(`${ROOT}/`), `scratch ${ROOT} overlaps the checkout`);
// Only a scratch that passed the checks above is removed, and it is removed however the run ends.
process.on('exit', () => fs.rmSync(ROOT, {recursive: true, force: true}));
const inScratch = (dir) => {
  const resolved = path.resolve(dir);
  assert.ok(resolved === ROOT || resolved.startsWith(`${ROOT}${path.sep}`), `refusing to touch ${resolved}: it is outside the scratch directory`);
  return resolved;
};
const HOME = path.join(ROOT, 'home');
fs.mkdirSync(HOME);
/** `dowel` and `tsc` on PATH are symlinks to the real files, so a recorded command is the command that ran. */
const binFor = (name, dowel) => {
  const bin = path.join(ROOT, name);
  fs.mkdirSync(bin);
  fs.symlinkSync(dowel, path.join(bin, 'dowel'));
  fs.symlinkSync(tsc, path.join(bin, 'tsc'));
  return bin;
};

const DATE = '2026-12-10T12:00:00Z';
const baseEnv = {...process.env, HOME, CTX_HOME: path.join(HOME, '.dowel'), NO_COLOR: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_MERGE_AUTOEDIT: 'no'};
Object.assign(baseEnv, {GIT_AUTHOR_NAME: 'demo', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'demo', GIT_COMMITTER_EMAIL: 'demo@example.com', GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE});
for (const key of ['CLAUDE_PROJECT_DIR', 'CURSOR_PROJECT_DIR', 'CTX_BLACKBOARD', 'CTX_SWARM_ROSTER', 'CTX_AGENT', 'CTX_HOOK_LOG', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete baseEnv[key];
const envWith = (bin, extra = {}) => ({...baseEnv, PATH: `${bin}:${process.env.PATH}`, ...extra});

const RAW = [];
/** One shell command, kept exactly as printed. `where` names the checkout without its path. */
const record = (cmd, where, r) => {
  const step = {cmd, where, stdout: r.stdout ?? '', stderr: r.stderr ?? '', exit: r.status};
  RAW.push(step);
  return step;
};
const run = (env, cmd, cwd, where, input) => record(cmd, where, spawnSync(cmd, {cwd: inScratch(cwd), env, shell: '/bin/sh', encoding: 'utf8', input, timeout: 120_000}));
const runAsync = (env, cmd, cwd, where, input) =>
  new Promise((resolve) => {
    const child = spawn(cmd, {cwd: inScratch(cwd), env, shell: '/bin/sh'});
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve(record(cmd, where, {stdout, stderr, status})));
    child.stdin.end(input ?? '');
  });
const ok = (step) => {
  assert.equal(step.exit, 0, `setup step failed: ${step.cmd}\n${step.stdout}${step.stderr}`);
  return step;
};
const write = (file, text) => {
  fs.mkdirSync(path.dirname(inScratch(file)), {recursive: true});
  fs.writeFileSync(file, text);
};
const read = (file) => fs.readFileSync(file, 'utf8');

// ---- The fixture ------------------------------------------------------------------------------
const ROUTES = 'src/api/routes.ts';
const CLIENT = 'src/api-client.ts';
const BASE = {
  'package.json': '{\n  "name": "shop",\n  "private": true,\n  "type": "module"\n}\n',
  // No ambient @types from any folder above the fixture.
  'tsconfig.json': '{\n  "compilerOptions": {"strict": true, "noEmit": true, "module": "nodenext", "target": "es2022", "types": [], "skipLibCheck": true},\n  "include": ["src"]\n}\n',
  [ROUTES]: 'export const all = ["/health", "/orders"];\nexport const list = all;\n',
};
const EDIT = {
  api: {file: ROUTES, text: 'export const all = ["/health", "/orders"];\n', message: 'Drop the list alias'},
  client: {file: CLIENT, text: 'import { list } from "./api/routes.js";\nexport const first = list[0];\n', message: 'Read the first route'},
};
const REPAIR = {file: CLIENT, text: 'import { all as list } from "./api/routes.js";\nexport const first = list[0];\n', message: 'Import all as list'};
const OWNS = {api: 'src/api', client: CLIENT};
const TSC = 'tsc --noEmit --pretty false';
// Two quiet merges rather than one octopus merge, which prints its progress even with -q.
const MERGE = 'git merge -q api && git merge -q client';
const DIFF = 'git diff --unified=0 main -- src';
const SWARM = 'sprint';
const CONFIG = `swarm:\n  seam_check_command: ${TSC}\n  seam_wait_seconds: 60\n`;

/** A repo with the base commit, and one worktree per agent on its own branch. */
const repoWithAgents = (env, name) => {
  const dir = path.join(ROOT, name);
  const main = path.join(dir, 'main');
  for (const [rel, text] of Object.entries(BASE)) write(path.join(main, rel), text);
  ok(run(env, 'git init -q -b main && git add -A && git commit -qm base', main, `${name}/main`));
  const wt = {main};
  for (const agent of ['api', 'client']) {
    wt[agent] = path.join(dir, agent);
    ok(run(env, `git worktree add -q -b ${agent} ../${agent}`, main, `${name}/main`));
  }
  return {dir, wt, base: ok(run(env, 'git rev-parse --short HEAD', main, `${name}/main`)).stdout.trim()};
};
const commitEdit = (env, cwd, where, edit) => {
  write(path.join(cwd, edit.file), edit.text);
  ok(run(env, `git add src && git commit -qm "${edit.message}"`, cwd, where));
};
/** A fresh detached checkout of the base, used once for one merge. */
const freshMerge = (env, repo, name) => {
  ok(run(env, `git worktree add -q --detach ../${name} main`, repo.wt.main, 'main'));
  return path.join(repo.dir, name);
};
const hookLog = (file) => (fs.existsSync(file) ? read(file).trim().split('\n').map((line) => JSON.parse(line)) : []);
const payload = (cwd, agent) => JSON.stringify({cwd, session_id: `demo-${agent}`, hook_event_name: 'Stop', stop_hook_active: false});

/** Joins api then client, applies both edits, and runs both agents' first Stop at the same time. */
const swarmRun = async (env, name) => {
  const repo = repoWithAgents(env, name);
  const join = {};
  for (const agent of ['api', 'client']) {
    write(path.join(repo.wt[agent], '.context/config.yaml'), CONFIG);
    join[agent] = ok(run(env, `dowel swarm join --name ${SWARM} --agent ${agent} --owns ${OWNS[agent]}`, repo.wt[agent], `${name}/${agent}`));
    commitEdit(env, repo.wt[agent], `${name}/${agent}`, EDIT[agent]);
  }
  const diff = {api: run(env, DIFF, repo.wt.api, `${name}/api`), client: run(env, DIFF, repo.wt.client, `${name}/client`)};
  const logs = {api: path.join(repo.dir, 'hook-api.jsonl'), client: path.join(repo.dir, 'hook-client.jsonl')};
  const stop = (agent) => runAsync({...env, CTX_HOOK_LOG: logs[agent]}, 'dowel hook stop', repo.wt[agent], `${name}/${agent}`, payload(repo.wt[agent], agent));
  const [api, client] = await Promise.all([stop('api'), stop('client')]);
  const seamDir = path.join(repo.wt.main, '.git/ctx-swarm', SWARM);
  return {
    repo,
    join,
    diff,
    stop: {api, client},
    hooks: {api: hookLog(logs.api), client: hookLog(logs.client)},
    roster: JSON.parse(read(path.join(seamDir, 'roster.json'))),
    markers: {api: fs.existsSync(path.join(seamDir, 'seam/api.checked')), client: fs.existsSync(path.join(seamDir, 'seam/client.checked'))},
  };
};

const lines = (text) => text.split('\n').filter((line) => line.length > 0);
const diffLines = (step) => lines(step.stdout).filter((line) => /^[+-](?![+-]{2} )/.test(line));
const end = (records) => {
  const ends = records.filter((r) => r.event === 'stop' && r.phase === 'end');
  assert.equal(ends.length, 1, `expected one Stop end record, found ${ends.length}`);
  return ends[0];
};
const DIAGNOSTIC = /^(\S+)\((\d+)(?:,\d+)?\): error (TS\d+): (.*)$/;
const diagnostics = (text) => lines(text).filter((line) => DIAGNOSTIC.test(line));

// ---- 0. The tools -----------------------------------------------------------------------------
const BIN = binFor('bin', cli);
const env = envWith(BIN);
const controlEnv = controlCli ? envWith(binFor('bin-control', controlCli)) : null;
const version = ok(run(env, 'dowel --version', ROOT, '.')).stdout.trim();
assert.equal(version, VERSION, `The CLI is ${version}, not ${VERSION}.`);
// The control's version is checked before any fixture too. Unrecorded, so the recorded steps keep
// their order; the control records its own check where its run starts.
if (controlEnv) {
  const early = spawnSync('dowel --version', {cwd: inScratch(ROOT), env: controlEnv, shell: '/bin/sh', encoding: 'utf8', timeout: 120_000});
  assert.equal(early.status, 0, `dowel --version failed for the control CLI:\n${early.stderr}`);
  assert.equal(early.stdout.trim(), CONTROL_VERSION, `The control CLI is ${early.stdout.trim()}, not ${CONTROL_VERSION}.`);
}
const compiler = ok(run(env, 'tsc --version', ROOT, '.')).stdout.trim();
assert.equal(compiler, `Version ${tsPackage.version}`);

// ---- 1. Without dowel: each branch passes its own typecheck, Git merges, tsc fails -----------
const plain = repoWithAgents(env, 'plain');
const own = {};
for (const agent of ['api', 'client']) {
  commitEdit(env, plain.wt[agent], `plain/${agent}`, EDIT[agent]);
  own[agent] = {diff: ok(run(env, DIFF, plain.wt[agent], `plain/${agent}`)), tsc: run(env, TSC, plain.wt[agent], `plain/${agent}`)};
  assert.equal(own[agent].tsc.exit, 0, `${agent}'s own typecheck failed:\n${own[agent].tsc.stdout}`);
  assert.equal(own[agent].tsc.stdout + own[agent].tsc.stderr, '', `${agent}'s own typecheck printed output`);
}
assert.deepEqual(diffLines(own.api.diff), ['-export const list = all;']);
assert.deepEqual(diffLines(own.client.diff), ['+import { list } from "./api/routes.js";', '+export const first = list[0];']);
const plainMerge = freshMerge(env, plain, 'merge');
const without = {merge: run(env, MERGE, plainMerge, 'plain/merge'), tsc: run(env, TSC, plainMerge, 'plain/merge')};
assert.equal(without.merge.exit, 0, `Git did not merge cleanly:\n${without.merge.stdout}${without.merge.stderr}`);
assert.equal(without.merge.stdout + without.merge.stderr, '', 'git merge printed output');
assert.equal(without.tsc.exit, 2, `the merged typecheck exited ${without.tsc.exit}, expected 2`);
const withoutErrors = diagnostics(without.tsc.stdout);
assert.deepEqual(withoutErrors, [`${CLIENT}(1,10): error TS2305: Module '"./api/routes.js"' has no exported member 'list'.`], `expected one diagnostic in ${CLIENT}`);

// ---- 2. With dowel v0.1.3: the same edits in a fresh swarm, both first Stops together -------
const ROUTED = [`${CLIENT}(1): error TS2305: Module '"./api/routes.js"' has no exported member 'list'.`];
/**
 * What a swarm on either version is held to: the base and both edits of the run without dowel;
 * exit 2 and exactly the one diagnostic for the `blocked` agent, exit 0 and none for the other;
 * and one real Stop end record each that checked the seam, skipped nothing and agrees.
 */
const checkSwarm = (s, label, blocked) => {
  assert.equal(s.repo.base, plain.base, `${label}: the swarm did not start from the same base commit`);
  const ends = {};
  for (const agent of ['api', 'client']) {
    const caught = agent === blocked;
    const stop = s.stop[agent];
    assert.equal(s.diff[agent].stdout, own[agent].diff.stdout, `${label}: ${agent}'s swarm edit differs from the run without dowel`);
    assert.equal(stop.exit, caught ? 2 : 0, `${label}: ${agent}'s Stop exited ${stop.exit}:\n${stop.stderr}`);
    assert.deepEqual(diagnostics(stop.stderr), caught ? ROUTED : [], `${label}: ${agent} did not receive ${caught ? 'exactly the one diagnostic' : 'no diagnostic'}`);
    ends[agent] = end(s.hooks[agent]);
    assert.deepEqual([ends[agent].exitCode, ends[agent].seamChecked, ends[agent].seamErrors], [caught ? 2 : 0, true, caught ? 1 : 0], `${label}: ${agent}'s Stop end record`);
    assert.equal(ends[agent].skipped, undefined, `${label}: ${agent}'s hook skipped a check: ${ends[agent].skipped}`);
  }
  return ends;
};
const swarm = await swarmRun(env, 'swarm');
assert.deepEqual(Object.fromEntries(Object.entries(swarm.roster.agents).map(([a, v]) => [a, v.owns])), {api: [OWNS.api], client: [OWNS.client]});
assert.match(swarm.join.api.stdout, /^ {2}Owns {7}: src\/api$/m);
assert.match(swarm.join.client.stdout, /^ {2}Owns {7}: src\/api-client\.ts$/m);
assert.match(swarm.join.client.stdout, /^ {2}Agents {5}: 2 \(api, client\)$/m);
// The client's file broke, so the client is blocked with the error and the api module's exports.
// The api agent's file compiles, so it is not blocked and gets no error.
const hookEnd = checkSwarm(swarm, VERSION, 'client');
const {api: apiStop, client: clientStop} = swarm.stop;
assert.match(clientStop.stderr, /^\[dowel\] The work of all agents was merged and typechecked, and it does not compile in your files\. .* This is your one repair round\.$/m);
const peerHead = `  ${ROUTES} (owned by the api agent) currently reads:`;
const peerLine = '    1 | export const all = ["/health", "/orders"];';
assert.deepEqual(lines(clientStop.stderr).slice(-2), [peerHead, peerLine], 'the peer detail is not the api file as merged');
assert.equal(apiStop.stdout + apiStop.stderr, '', 'api was expected to receive nothing');
// One round per agent: both markers are set, so a later Stop proves nothing about compiling.
assert.deepEqual(swarm.markers, {api: true, client: true});

// ---- 3. Repair: a demo edit to the client only, then a fresh merge and the same compiler ----
const apiBefore = ok(run(env, 'git rev-parse --short HEAD', swarm.repo.wt.api, 'swarm/api')).stdout.trim();
write(path.join(swarm.repo.wt.client, REPAIR.file), REPAIR.text);
const repairDiff = ok(run(env, 'git diff --unified=0', swarm.repo.wt.client, 'swarm/client'));
assert.deepEqual(diffLines(repairDiff), ['-import { list } from "./api/routes.js";', '+import { all as list } from "./api/routes.js";']);
ok(run(env, `git commit -qam "${REPAIR.message}"`, swarm.repo.wt.client, 'swarm/client'));
assert.equal(ok(run(env, 'git status --porcelain -- src', swarm.repo.wt.api, 'swarm/api')).stdout, '', 'the api checkout changed');
const revisions = {api: ok(run(env, 'git rev-parse --short api', swarm.repo.wt.main, 'swarm/main')).stdout.trim(), client: ok(run(env, 'git rev-parse --short client', swarm.repo.wt.main, 'swarm/main')).stdout.trim()};
assert.equal(revisions.api, apiBefore, 'the api branch moved after its Stop');
const repairMerge = freshMerge(env, swarm.repo, 'merge');
const repaired = {merge: run(env, MERGE, repairMerge, 'swarm/merge'), tsc: run(env, TSC, repairMerge, 'swarm/merge')};
assert.equal(repaired.merge.exit, 0, `Git did not merge the repair:\n${repaired.merge.stdout}${repaired.merge.stderr}`);
assert.equal(repaired.merge.stdout + repaired.merge.stderr, '', 'git merge printed output');
assert.equal(read(path.join(repairMerge, ROUTES)), EDIT.api.text, 'the fresh merge does not hold the unchanged api edit');
assert.equal(read(path.join(repairMerge, CLIENT)), REPAIR.text, 'the fresh merge does not hold the repaired client file');
assert.equal(repaired.tsc.exit, 0, `the repaired merge does not typecheck:\n${repaired.tsc.stdout}`);
assert.equal(repaired.tsc.stdout + repaired.tsc.stderr, '', 'tsc printed output on the repaired merge');

// ---- 4. Control: the same swarm on v0.1.2, which matched owned paths by text prefix ---------
let control = null;
if (controlEnv) {
  const controlVersion = ok(run(controlEnv, 'dowel --version', ROOT, '.')).stdout.trim();
  assert.equal(controlVersion, CONTROL_VERSION, `The control CLI is ${controlVersion}, not ${CONTROL_VERSION}.`);
  const c = await swarmRun(controlEnv, 'control');
  // api joined first with the bare path src/api, which is a text prefix of src/api-client.ts, so
  // api receives the client's error and the client passes.
  checkSwarm(c, CONTROL_VERSION, 'api');
  control = {version: controlVersion, stop: c.stop, hookEnd: {api: c.hooks.api.at(-1) ?? null, client: c.hooks.client.at(-1) ?? null}};
}

// ---- Write: only what the film and cards show and what proves it ------------------------------
/** The join output without the two lines that print the swarm's folder. */
const joinShown = (step) => {
  const kept = step.stdout.split('\n').filter((line) => !line.includes(ROOT));
  assert.deepEqual(step.stdout.split('\n').filter((line) => line.includes(ROOT)).map((line) => line.split(':')[0].trim()), ['Blackboard', 'Roster']);
  return {cmd: step.cmd, stdout: kept.join('\n'), exit: step.exit};
};
const shown = (step) => ({cmd: step.cmd, stdout: step.stdout, stderr: step.stderr, exit: step.exit});
const capture = {
  version,
  compiler,
  files: {routes: ROUTES, client: CLIENT},
  base: {commit: plain.base, routes: BASE[ROUTES]},
  without: {
    api: {diff: shown(own.api.diff), tsc: shown(own.api.tsc)},
    client: {diff: shown(own.client.diff), tsc: shown(own.client.tsc)},
    merge: shown(without.merge),
    tsc: shown(without.tsc),
  },
  dowel: {
    config: CONFIG,
    join: {api: joinShown(swarm.join.api), client: joinShown(swarm.join.client)},
    roster: Object.fromEntries(Object.entries(swarm.roster.agents).map(([a, v]) => [a, v.owns])),
    stop: {api: shown(apiStop), client: shown(clientStop)},
    // From the hook's own end record ($CTX_HOOK_LOG): what each Stop checked and routed.
    checked: Object.fromEntries(['api', 'client'].map((a) => [a, {exit: hookEnd[a].exitCode, seamChecked: hookEnd[a].seamChecked, seamErrors: hookEnd[a].seamErrors, skipped: hookEnd[a].skipped ?? null}])),
    oneRound: swarm.markers,
  },
  repair: {
    diff: shown(repairDiff),
    revisions,
    apiUnchanged: revisions.api === apiBefore,
    merge: shown(repaired.merge),
    tsc: shown(repaired.tsc),
  },
};
const json = JSON.stringify(capture, null, 2) + '\n';
for (const secret of [ROOT, os.tmpdir(), fs.realpathSync(os.tmpdir()), os.homedir(), cli, path.dirname(path.dirname(path.dirname(cli))), tsc, '/private/', '/Users/', '/var/folders/']) {
  assert.ok(!json.includes(secret), 'The capture includes a local path');
}
fs.writeFileSync(OUT, json);

fs.mkdirSync(PROOF, {recursive: true});
const sha = createHash('sha256').update(json).digest('hex');
fs.writeFileSync(path.join(PROOF, 'raw-steps.json'), JSON.stringify({steps: RAW, hooks: swarm.hooks, control}, null, 2) + '\n');
const summary = [
  `dowel ${version}, TypeScript ${tsPackage.version}, base ${plain.base}`,
  `without dowel: own tsc api exit ${own.api.tsc.exit}, client exit ${own.client.tsc.exit}; git merge exit ${without.merge.exit}; merged tsc exit ${without.tsc.exit}: ${withoutErrors[0]}`,
  `with dowel: client Stop exit ${clientStop.exit} (seamChecked ${hookEnd.client.seamChecked}, seamErrors ${hookEnd.client.seamErrors}); api Stop exit ${apiStop.exit} (seamChecked ${hookEnd.api.seamChecked}, seamErrors ${hookEnd.api.seamErrors}); markers api ${swarm.markers.api}, client ${swarm.markers.client}`,
  `peer detail: ${peerLine.trim()}`,
  `repair: api ${revisions.api} unchanged, client ${revisions.client}; fresh git merge exit ${repaired.merge.exit}; tsc exit ${repaired.tsc.exit}, ${repaired.tsc.stdout.length + repaired.tsc.stderr.length} bytes of output`,
  control ? `control ${control.version}: api Stop exit ${control.stop.api.exit} with the client's error, client Stop exit ${control.stop.client.exit}` : 'control: not run (no v0.1.2 CLI given)',
  `captured-owner.json sha256 ${sha}`,
].join('\n');
fs.writeFileSync(path.join(PROOF, 'summary.txt'), summary + '\n');
console.log(summary);
