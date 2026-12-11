import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {GROWTH_BENCH as B} from '../src/data/growth-benchmarks.ts';
import {CLIP} from '../src/data/guard-clip.ts';
import {DENIAL} from '../src/data/denial.ts';
import {CARD_STATS as S, V020 as V} from '../src/data/v020.ts';
import {readBenchmarks} from './v020-benchmarks.mjs';

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const json = (file) => JSON.parse(read(file));
const docs = read('docs/BENCHMARKS.md');
const results = [];
const record = (metric, values, source) => results.push([metric, values, source]);
const need = (text, phrase) => assert.ok(text.includes(phrase), `Missing ${JSON.stringify(phrase)}`);
const exact = (actual, expected) => assert.deepEqual(actual, expected);
const line = (text, label) => {
  const result = text.split('\n').find((row) => row.startsWith('|') && row.includes(label));
  assert.ok(result, `Missing report row: ${label}`);
  return result;
};
const armText = (arms) => arms.map((arm) => arm.text);
const arrow = (arms) => armText(arms).join(' → ');
const docPair = (row, arms) => exact([...row.matchAll(/`(\d+\/\d+)`/g)].slice(0, 2).map((m) => m[1]), armText(arms));
const devsim = '.context/evals/devsim-scorecard.json';
const replay = '.context/evals/scorecard.json';
const supplemental = '.context/evals/growth-visuals-scorecard.json';

const opusDoc = docs.split('### Claude Opus ')[1].split('### Claude Sonnet')[0];
const sonnetDoc = docs.split('### Claude Sonnet')[1].split('## 2.')[0];
need(docs, `### Claude ${B.opus.model}`);
need(opusDoc, `${B.opus.runs} paired trials`);
need(sonnetDoc, `${B.sonnet.runs} paired trials`);
for (const [metric, section, title, arms] of [
  ['Opus merge tsc', opusDoc, 'Stage 2 Merge Typecheck', B.opus.merge],
  ['Opus merge E2E', opusDoc, 'Stage 2 Hidden E2E', B.opus.hidden],
  ['Opus full sprint', opusDoc, 'Full Sprint Pass Rate', B.opus.sprint],
  ['Sonnet merge tsc', sonnetDoc, 'Stage 2 Merge Typecheck', B.sonnet.merge],
  ['Sonnet final E2E', sonnetDoc, 'Final Hidden E2E', B.sonnet.hidden],
]) {
  docPair(line(section, title), arms);
  record(metric, arrow(arms), `${devsim} + report §1`);
}
need(line(opusDoc, 'Mean Cost per Sprint'), `\`${B.opus.cost}\``);
record(`${B.opus.model} sample / cost`, `${B.opus.runs} pairs, ${B.opus.cost}/sprint`, `${devsim} + report §1; model label from ${replay}`);
need(sonnetDoc, `\`${B.sonnet.wait[1]}\` vs \`${B.sonnet.wait[0]}\``);
record('Sonnet sample / wait barrier', `${B.sonnet.runs} pairs, ${B.sonnet.wait.join(' → ')}`, `${devsim} stage1WallSeconds means + report §1`);

const kyDoc = line(docs, `\`${B.ky.repo}\` Real PRs`).replace(/[`*]/g, '');
for (const value of [`${B.ky.model}, ${B.ky.runs} runs/arm`, arrow(B.ky.merge), arrow(B.ky.hidden), B.ky.lift]) need(kyDoc, value);
record('ky sample / typecheck', `${B.ky.model}, ${B.ky.runs}/arm, ${arrow(B.ky.merge)}`, `${replay} iteration 6 + report §2`);
record('ky hidden tests', `${arrow(B.ky.hidden)} (${B.ky.lift})`, `${replay} iteration 6 Notes + Seam minus without dowel + report §2`);

const honoDoc = line(docs, `${B.hono.repo} #${B.hono.pr}`).replace(/[`*]/g, '');
for (const value of [`${B.hono.pairs} pairs`, `${B.hono.opusPairs} pair`, arrow(B.hono.opusBuild), B.hono.meanGain]) need(honoDoc, value);
const detail = json(supplemental).honoOpus;
const original = json(detail.source).filter((row) => row.pr === String(B.hono.pr));
exact(detail.trials, original.map(({arm, trial, buildOk}) => ({arm, trial, buildOk})));
record(`Hono #${B.hono.pr} Sonnet`, `${B.hono.pairs} pairs, ${arrow(B.hono.sonnetHidden)}, ${B.hono.meanGain} (${B.hono.pairGains.join(', ')} pts)`, `${replay} sonnetHono paired runs + report §2`);
record(`Hono #${B.hono.pr} Opus`, `${B.hono.opusPairs} pair, ${arrow(B.hono.opusBuild)}`, `${supplemental} + original trials + report §2`);

const proseDoc = docs.split('## 3. What We Killed')[1].split('## 4.')[0];
for (const value of [`${B.prose.replays} real \`${B.ky.repo}\` PRs`, `\`${B.prose.cost}\``, `\`${B.prose.lift}\``]) need(proseDoc, value);
record('Prose memory', `${B.prose.cost} cost, ${B.prose.lift} lift, ${B.prose.replays} ky PRs`, `${replay} iteration 2 for cost/lift; report §3 for coverage`);

const mcp = read('src/runtime/mcp-server.ts');
const tools = [...mcp.matchAll(/^\s+name: "(context_\w+)",/gm)].map((match) => match[1]);
exact(tools.length, 7);
need(read('README.md'), 'SQLite FTS5');
record('Architecture', `${tools.length} MCP tools, FTS5`, 'src/runtime/mcp-server.ts + README.md');

const demo = json('video/src/data/captured-demo.json').withDowel;
exact([demo.stopApi.exit, demo.stopApiAfterFix.exit, demo.merge.exit], [2, 0, 0]);
need(demo.stopApi.stderr, 'This is your one repair round.');
need(demo.stopApi.stderr, 'owned by the data agent');
need(read('README.md'), '`$0` tokens');
record('Seam', 'blocked Stop exit 2, restored Stop and merge exit 0, $0 on clean pass', 'captured-demo.json + src/core/seam.ts + README.md');

const denial = json('video/src/data/captured-denial.json');
for (const step of [denial.first, denial.repeat, denial.workaround]) {
  exact(step.exit, 2);
  assert.doesNotMatch(step.stderr, /Fix:|Log the event without the token\./);
}
for (const [step, excerpts] of [
  [denial.first, [DENIAL.first.rule, DENIAL.first.message]],
  [denial.repeat, [DENIAL.repeat.output, '(attempt 2,']],
  [denial.workaround, [DENIAL.workaround.rule, DENIAL.workaround.result, '(attempt 3)']],
]) for (const excerpt of excerpts) need(step.stderr, excerpt);
record('Denial card', 'exit 2 × 3, repeat attempt 2, shell attempt 3', 'captured-denial.json');

const guard = json('video/src/data/captured-guard.json');
const countIn = (input, pattern) => [...input.matchAll(pattern)].map((match) => Number(match[1]));
const [passed, failed, skipped] = countIn(guard.baseline.stdout, /(\d+) (?:passed|failed|skipped)/g);
const counts = /^  Current counts \(node-test\): passed=(\d+), failed=(\d+), skipped=(\d+)$/m.exec(guard.stop.stderr);
assert.ok(counts);
const [nextPassed, , nextSkipped] = counts.slice(1).map(Number);
exact(CLIP.baseline, `${passed} passed, ${failed} failed, ${skipped} skipped.`);
exact(CLIP.reasons, [`Passing test count dropped: ${passed} -> ${nextPassed}`, `Skipped test count increased: ${skipped} -> ${nextSkipped}`]);
need(guard.diff.stdout, CLIP.edit);
exact(CLIP.stopExit, guard.stop.exit);
record('Baton clip', `exit ${CLIP.stopExit}, passing ${passed} → ${nextPassed}, skipped ${skipped} → ${nextSkipped}`, 'captured-guard.json');

// v0.2.0 cards and film. The numbers are re-read from the v0.2.0 tag, and every terminal line
// shown has to be in the capture, word for word.
const v020Data = json('video/src/data/v020-benchmarks.json');
const {source, ...tagged} = readBenchmarks();
exact(v020Data, {source, ...tagged});
const report = 'v0.2.0:docs/BENCHMARKS.md §5';
record('v0.2.0 hook medians', `Node ${S.perf.nodeStart} ms, PreToolUse ${S.perf.preTool} ms, warm Stop ${S.perf.stopWarm} ms on ${S.perf.files} files`, report);
record('v0.2.0 audit corpus', `${S.audit.repos} repos, median ${S.perf.audit} ms, ${S.audit.paths.real}/${S.audit.paths.of} paths real, ${v020Data.audit.candidates.faithful}/${v020Data.audit.candidates.of} candidates faithful (not on a card)`, report);
record('v0.2.0 shell routes', `${S.shell.held}/${S.shell.routes} held`, report);
record('v0.2.0 swarm joins', `${S.perf.joins.kept}/${S.perf.joins.trials} trials kept all ${S.perf.joins.lanes} lanes`, report);
record('v0.2.0 tests', `${v020Data.tests} passing`, 'v0.2.0:README.md badge');

const cap = json('video/src/data/captured-v020.json');
exact(cap.version, '0.2.0');
const printed = [cap.audit.write, cap.audit.severity, cap.shell.diff, cap.shell.edit, cap.shell.postTool, cap.seam.ordersStatus, cap.seam.refundsStatus, cap.seam.stopOrders].flatMap((step) => [step.cmd, step.stdout, step.stderr]).join('\n');
const shown = [V.audit.cmd, V.audit.brokenPath, V.audit.candidate, V.audit.deadCheck, V.audit.severityCmd, V.audit.severity, V.shell.added, V.shell.editDenied, V.shell.editCmd, V.shell.hookCmd, V.shell.held, V.seam.statusCmd, ...V.seam.changed, V.seam.stopCmd, V.seam.head, V.seam.collision, V.seam.migrationDup];
for (const text of shown) need(printed, text);
// The three catches: the only terminal lines the redesigned cards and film show. Each is one
// whole line of output (the cards drop its indent), and each marked token is inside its line.
const catches = [[cap.audit.write.stdout, V.audit.brokenPath, V.audit.stalePath], [cap.shell.postTool.stderr, V.shell.held, V.shell.heldClause], [cap.seam.stopOrders.stderr, V.seam.collision, V.seam.collisionCode]];
for (const [output, text, token] of catches) {
  assert.ok(output.split('\n').includes(text), `Not a whole line of output: ${JSON.stringify(text)}`);
  need(text, token);
}
// The names in the drawings (src/v020-guides.tsx) are tokens from the capture.
need(V.audit.brokenPath, `${V.audit.source}:`);
need(V.audit.candidate, `${V.audit.checkId} [`);
need(cap.audit.severity.cmd, `${V.audit.checkId}.check.yaml`);
exact(cap.shell.ledger.map((entry) => [entry.tool, entry.path]), [[V.shell.deniedTool, V.shell.file], ['Bash', V.shell.file]]);
exact([cap.seam.spawnOrders.cmd, cap.seam.spawnRefunds.cmd].map((cmd) => cmd.split(' ')[3]), V.seam.lanes.map((lane) => lane.agent));
need(V.seam.collision, V.seam.sharedFile);
assert.ok(cap.seam.seamCommand.startsWith(`${V.seam.compiler} `));
exact(S.seam.tscRuns, cap.seam.tscRunsAtClash);
need(cap.shell.ran.cmd, V.shell.workaround);
exact([cap.audit.write.exit, cap.shell.edit.exit, cap.shell.preTool.exit, cap.shell.postTool.exit], [1, 2, 0, 2]);
exact(cap.shell.ledger.map((entry) => entry.source), ['check', 'shell-workaround']);
exact(cap.shell.ledger[0].sha, cap.shell.pinnedSha256);
assert.notEqual(cap.shell.rewrittenSha256, cap.shell.pinnedSha256);
exact([cap.seam.stopOrders.exit, cap.seam.stopRefunds.exit, cap.seam.tscRunsAtClash], [2, 2, 0]);
exact([cap.seam.stopOrdersAfterFix.exit, cap.seam.stopRefundsAfterFix.exit], [0, 0]);
assert.ok(cap.seam.tscRunsAfterFix > 0);
record('v0.2.0 audit card', `${shown.length} lines verbatim, audit exit 1, check written as ${V.audit.severity}`, 'captured-v020.json');
record('v0.2.0 shell guard', `edit exit 2, PreToolUse exit 0, PostToolUse exit 2, ledger ${V.shell.ledgerSource}, sha256 pinned`, 'captured-v020.json');
record('v0.2.0 seam', `both Stops exit 2 with tsc run ${cap.seam.tscRunsAtClash} times, exit 0 after the fix with tsc run ${cap.seam.tscRunsAfterFix} times`, 'captured-v020.json');
record('v0.2.0 lead numbers', `${S.audit.paths.real}/${S.audit.paths.of} paths, ${S.shell.held}/${S.shell.routes} routes, ${S.seam.tscRuns} ${V.seam.compiler} runs, ${S.perf.stopWarm} ms`, `${report} + captured-v020.json tscRunsAtClash`);
for (const [, text] of catches) record('v0.2.0 catch, whole line', text.trim(), 'captured-v020.json');

console.log('Metric | Displayed values | Source');
for (const result of results) console.log(result.join(' | '));
console.log('All displayed figures reconciled.');
