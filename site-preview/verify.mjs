import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const site = join(root, 'site');
const text = file => readFileSync(join(root, file), 'utf8');
const json = file => JSON.parse(text(file));
const source = file => json('.context/evals/' + file + '-scorecard.json');
const report = () => text('docs/BENCHMARKS.md');
const files = readdirSync(site, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => relative(site, join(entry.parentPath, entry.name)));
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.mp4': 'video/mp4',
  '.svg': 'image/svg+xml',
  '.vtt': 'text/vtt',
};

export async function preview() {
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const file = decodeURIComponent(url.pathname.replace(/^\/(?:dowel\/)?/, '')) || 'index.html';
    if (!files.includes(file)) {
      response.writeHead(404).end();
      return;
    }
    const body = readFileSync(join(site, file));
    const type = mime[extname(file)] ?? 'application/octet-stream';
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    if (range && Number(range[1]) < body.length) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
      response.writeHead(206, {
        'Content-Type': type,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${body.length}`,
      }).end(body.subarray(start, end + 1));
      return;
    }
    response.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length }).end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => server.close(),
  };
}

const stripTags = value => value.replace(/<[^>]*>/g, ' ');
const decodeCode = value => value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
const numbers = value => value.match(/[+\-]?(?:\$)?\d+(?:\.\d+)?(?:\/\d+|%|s\b|×| pts)?/g) ?? [];
const signed = (value, unit, digits) => (value > 0 ? '+' : '') + value.toFixed(digits) + unit;
const dollars = value => '$' + value.toFixed(2);
const times = value => value.toFixed(1) + 's';
const seconds = value => value + 's';
const ratio = (value, total = 1) => Number(Boolean(value)) + '/' + total;
const percent = value => (100 * value).toFixed(1) + '%';
const costChange = (left, right) => (right / left - 1) * 100;
const mean = items => items.reduce((sum, item) => sum + item, 0) / items.length;
const total = (items, field) => items.reduce((sum, item) => sum + item[field], 0);

function verifyBenchmarks() {
  const html = text('site/benchmarks.html');
  const rows = new Map([...html.matchAll(/<(tr|p|article) [^>]*data-report="(\d+)"[^>]*>([\s\S]*?)<\/\1>/g)]
    .map(([, , line, body]) => [Number(line), numbers(stripTags(body))]));
  const reportLines = report().split('\n');
  for (const [line, values] of rows) {
    const documented = numbers(reportLines[line - 1]);
    for (const value of values) assert.ok(documented.includes(value), `report line ${line}: ${value}`);
  }
  const contains = (line, ...values) => {
    const actual = rows.get(line);
    for (const value of values) assert.ok(actual.includes(String(value)), `scorecard line ${line}: ${value}`);
  };

  const [opus, sonnet] = source('devsim').runs.filter(run => run.label.includes('dowel') && run.trials === 5);
  for (const [run, line] of [[opus, 24], [sonnet, 43]]) {
    const arms = ['isolated', 'ctx'].map(arm => run.results.filter(result => result.arm === arm));
    const second = line === 24 ? 28 : 47;
    const merge = arms.map(results => `${results.filter(result => result.stage2TypecheckOk).length}/${results.length}`);
    const stage2 = arms.map(results => total(results, 'stage2E2ePassed') + '/' + total(results, 'stage2E2eTotal'));
    const final = arms.map(results => total(results, 'e2ePassed') + '/' + total(results, 'e2eTotal'));
    const full = arms.map(results => `${results.filter(result => result.allPassed).length}/${results.length}`);
    const costs = [run.isolated.meanCostUsd, run.ctx.meanCostUsd];
    const stage1 = arms.map(results => mean(results.map(result => result.stage1WallSeconds)));
    contains(line, run.trials, dollars(run.spendUsd));
    contains(second, ...merge, signed(100 * (run.ctx.stage2TypecheckRate - run.isolated.stage2TypecheckRate), ' pts', 0));
    contains(second + 1, ...stage2, signed(100 * (run.ctx.stage2E2ePassRate - run.isolated.stage2E2ePassRate), ' pts', 0));
    contains(second + 2, ...final, signed(100 * (run.ctx.e2ePassRate - run.isolated.e2ePassRate), ' pts', 0));
    contains(second + 3, ...full, signed(100 * (run.ctx.fullSprintPassRate - run.isolated.fullSprintPassRate), ' pts', 0));
    contains(line === 24 ? 35 : 51, ...costs.map(dollars), '+' + dollars(costs[1] - costs[0]));
    if (line === 24) {
      const handoff = arms.map(results => mean(results.map(result => result.handoffWallSeconds)));
      contains(32, ...arms.map(results => total(results, 'baselineRegressions')));
      contains(33, ...handoff.map(times), signed(costChange(...handoff), '%', 1));
      contains(34, ...stage1.map(times), signed(costChange(...stage1), '%', 1));
    } else {
      contains(57, ...stage1.map(times));
    }
  }

  const { iterations } = json('.context/evals/scorecard.json');
  const haiku = Object.values(iterations.find(run => run.iteration === 6).haiku.all);
  const { sonnetKy830, sonnetHono, frontierFable } = iterations.find(run => run.iteration === '7-validation');
  const [kyIsolated, , kySeam] = sonnetKy830.arms;
  const hono = sonnetHono['5512'].paired;
  const opusHono = json('swarm-bench/results/real-hono/results-opus-goal-opus-v1.json').filter(run => String(run.pr) === '5512');
  const { opusDogfood } = iterations.find(run => run.iteration === 8);
  const { isolated: nextLeft, seam: nextRight } = Object.values(opusDogfood).find(run => run.pr === '4');
  const { isolated: cacheLeft, seam: cacheRight } = opusDogfood.cacheLaneMonorepo;
  const [python] = source('greenfield').runs;
  const fable = frontierFable.ky830;
  contains(67, ...haiku.flatMap(arm => [arm.runs, arm.typecheck, percent(arm.hiddenTestMean)]),
    signed((haiku[2].hiddenTestMean - haiku[0].hiddenTestMean) * 100, ' pts', 1));
  contains(68, ...[kyIsolated, kySeam].flatMap(arm => [arm.typecheck, percent(arm.hiddenTestMean), `${arm.zeroPassRuns}/${arm.runs}`]));
  contains(69, signed(hono.hiddenTestDiff * 100, ' pts', 1), `${hono.better}/${hono.pairs}`,
    ...opusHono.flatMap(arm => [ratio(arm.buildOk), `${arm.f2pPassed}/${arm.f2pTotal}`]));
  contains(70, ratio(nextLeft.buildOk), ratio(nextRight.buildOk), nextLeft.f2p, nextRight.f2p);
  contains(71, (cacheLeft.wallSeconds / cacheRight.wallSeconds).toFixed(1) + '×',
    seconds(cacheLeft.wallSeconds), seconds(cacheRight.wallSeconds),
    signed(costChange(cacheLeft.costUsd, cacheRight.costUsd), '%', 1), cacheLeft.f2p, cacheRight.f2p);
  contains(72, opusDogfood.warrantgenPythonGreenfield.ctx.falseHolds, signed(python.lift.costDelta * 100, '%', 1),
    ...[python.isolated, python.ctx].flatMap(arm => [`${arm.behavioralPassed}/${arm.behavioralTotal}`, `${arm.pytestPassed}/${arm.pytestTotal}`]));
  contains(73, ...fable.arms.flatMap(arm => arm.runsDetail));
  const prose = iterations.find(run => run.iteration === 2).gate;
  assert.match(prose['3_costDeltaAtMost10pct_noHookTimeouts'], /\+15\.8%/);
  assert.match(prose['1_hiddenTestLift_ciLowerBoundAbove0'], /0 lift/);
  contains(79, 18, '+15.8%', '0%', '0/9');

  const commands = [...report().matchAll(/^node .+$/gm)].map(match => match[0]);
  for (const command of commands) assert.ok(html.includes(command), command);
  console.log(`Benchmark parity: PASS (${rows.size} report rows, all 3 scorecards; prose review denominator from report)`);
}

async function verifyLinks(origin) {
  const anchors = new Map();
  for (const file of files.filter(file => file.endsWith('.html'))) {
    const ids = [...text('site/' + file).matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, file + ': duplicate IDs');
    anchors.set(file, ids);
  }
  const dogfood = json('.context/evals/scorecard.json').iterations.find(run => run.iteration === 8).opusDogfood;
  const privateName = Object.values(dogfood).find(run => run.pr === '4').detail.split('/')[2].slice('real-'.length);
  const textFiles = files.filter(file => /\.(html|css|js|vtt|svg)$/.test(file));
  for (const file of textFiles) {
    const body = text('site/' + file);
    assert.ok(!/[\u2014]|&mdash;|&#(?:8212|x2014);/i.test(body), file + ': em dash');
    assert.ok(!body.includes('/' + 'Users' + '/'), file + ': local path');
    assert.ok(!body.toLowerCase().includes(privateName), file + ': private repo name');
  }

  for (const base of ['/', '/dowel/']) {
    const home = await fetch(origin + base);
    assert.equal(home.status, 200, home.url);
    await home.arrayBuffer();
    for (const file of files) {
      const response = await fetch(origin + base + file);
      assert.equal(response.status, 200, response.url);
      await response.arrayBuffer();
    }
    let links = 0;
    for (const file of anchors.keys()) {
      const body = text('site/' + file);
      for (const [, href] of body.matchAll(/\b(?:href|src|poster)="([^"]+)"/g)) {
        const target = new URL(href, origin + base + file);
        if (target.origin !== origin) continue;
        assert.ok(target.pathname.startsWith(base) && (href.startsWith('./') || href.startsWith('#')), `${file}: ${href}`);
        const targetFile = target.pathname.slice(base.length) || 'index.html';
        assert.ok(files.includes(targetFile), `${file}: ${href}`);
        if (target.hash) assert.ok(anchors.get(targetFile)?.includes(decodeURIComponent(target.hash.slice(1))), `${file}: ${href}`);
        links++;
      }
    }
    console.log(`${base}: HTTP 200 for entry + ${files.length} files; ${links} internal links checked, 0 broken links or anchors`);
  }
  console.log(`Text checks: ${textFiles.length} files, 0 em dashes, 0 local paths, 0 private repo names`);
}

function smokeQuickstart() {
  const draft = text('site/quickstart.html');
  const commands = [...draft.matchAll(/<code data-run>([\s\S]*?)<\/code>/g)].map(match => decodeCode(match[1]));
  const expected = name => decodeCode(draft.match(new RegExp(`<code id="${name}-output">([\\s\\S]*?)<\\/code>`))[1]);
  const scratch = mkdtempSync('/tmp/dowel-site-verify-');
  try {
    symlinkSync(join(root, 'dist/cli/index.js'), join(scratch, 'dowel'));
    const started = performance.now();
    const result = spawnSync('bash', ['-c', commands.join('\n\n')], {
      cwd: scratch,
      env: { ...process.env, PATH: scratch + ':' + process.env.PATH, CTX_HOME: scratch, NODE_NO_WARNINGS: '1' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    const seconds = (performance.now() - started) / 1_000;
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    const [initialization, agents, created, hooks, indexed, pass, exit, end] = result.stdout.split('\n');
    assert.match(initialization, /^Initialized Agent Context Layer in \/(?:private\/)?tmp\/dowel-quickstart\.\w+$/);
    assert.match(agents, /^  Detected agents : .+$/);
    assert.equal(created, '  Files created   : .context/config.yaml, .context/always.md, .context/evals/scorecard.json');
    assert.equal(hooks, '  Hooks & MCP     : hooks=true, mcp=true');
    assert.equal(indexed, '  Indexed         : 0 lessons, 0 summaries');
    assert.equal(pass, expected('baseline'));
    assert.equal(result.stderr + exit, expected('block'));
    assert.equal(end, '');
    const repo = initialization.split(' in ')[1];
    try {
      const manual = spawnSync(process.execPath, [join(root, 'dist/cli/index.js'), 'guard'], {
        cwd: repo, env: { ...process.env, CTX_HOME: scratch, NODE_NO_WARNINGS: '1' }, encoding: 'utf8',
      });
      assert.equal(manual.status, 1);
      assert.equal(manual.stdout, '');
      assert.equal(manual.stderr, result.stderr + '\n');
      console.log([initialization, agents, created, hooks, indexed, pass].join('\n'));
      console.log(result.stderr + exit);
      console.log('Direct dowel guard: exit 1, same diagnosis');
      console.log(`Quickstart with dowel already built: ${seconds.toFixed(2)}s`);
    } finally {
      rmSync(repo, { recursive: true });
    }
  } finally {
    rmSync(scratch, { recursive: true });
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await preview();
  try {
    await verifyLinks(server.origin);
    verifyBenchmarks();
    smokeQuickstart();
  } finally {
    server.close();
  }
}
