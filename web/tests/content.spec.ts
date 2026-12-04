// Checks on the built files, ported from the old site's verify.mjs: links, banned text, share tags,
// benchmark numbers against docs/BENCHMARKS.md and the raw scorecards, and the quoted CLI output.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { build, pages, posts, repo, web } from './helpers';

const json = (file: string): any => JSON.parse(fs.readFileSync(path.join(repo, file), 'utf8'));
const decode = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const stripTags = (s: string) => s.replace(/<[^>]*>/g, ' ');
const meta = (html: string, name: string) => html.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1];

test('every internal link and anchor resolves', () => {
  const { base, root, files, read } = build();
  const html = files.filter((f) => f.endsWith('.html'));
  const ids = new Map(
    html.map((file) => {
      const list = [...read(file).matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
      expect(new Set(list).size, `${file}: duplicate ids`).toBe(list.length);
      return [file, list];
    }),
  );
  const origin = 'http://site.test';
  let checked = 0;
  for (const file of html) {
    const from = new URL(base + file.replace(/index\.html$/, ''), origin);
    for (const [, raw] of read(file).matchAll(/\b(?:href|src)="([^"]+)"/g)) {
      const url = new URL(decode(raw).replace(root + '/', base), from);
      if (url.origin !== origin) continue;
      expect(url.pathname.startsWith(base), `${file}: ${raw} is outside ${base}`).toBe(true);
      let target = decodeURIComponent(url.pathname.slice(base.length));
      if (target === '' || target.endsWith('/')) target += 'index.html';
      expect(files, `${file}: ${raw}`).toContain(target);
      if (url.hash) expect(ids.get(target) ?? [], `${file}: ${raw}`).toContain(decodeURIComponent(url.hash.slice(1)));
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(100);
});

test('no em dashes, hype words, local paths, email addresses or private repo names', () => {
  const { files, read } = build();
  const dogfood = json('.context/evals/scorecard.json').iterations.find((run: any) => run.iteration === 8).opusDogfood;
  const privateName = (Object.values(dogfood) as any[]).find((run) => run.pr === '4').detail.split('/')[2].slice('real-'.length);
  for (const file of files.filter((f) => /\.(html|css|js|xml|svg|txt|json)$/.test(f))) {
    const body = read(file);
    expect(body, `${file}: em dash`).not.toMatch(/\u2014|&mdash;|&#(?:8212|x2014);/i);
    expect(body, `${file}: hype word`).not.toMatch(/supercharg|revolutioni[sz]|next-gen|game.chang|cutting.edge|blazing|unleash|seamless|effortless|world.class/i);
    expect(body, `${file}: local path`).not.toMatch(/\/(?:Users|home)\/[\w.-]+\//);
    expect(body, `${file}: email address`).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
    expect(body.toLowerCase(), `${file}: private repo name`).not.toContain(privateName);
  }
});

test('no copy promises more than the hooks do', () => {
  // The Stop hook skips the repo rules and the test guard when stop_hook_active is set (src/runtime/hooks.ts),
  // and the seam check gives one repair round and lets an agent go when the snapshot wait times out
  // (tests/seam.test.ts). The prose-memory result is one total across 18 PRs, not a per-session one.
  // Codex has lifecycle hooks too; dowel only installs its own hooks in Claude Code.
  const overclaims = /cannot break the merge|every session|(?:on|at) (?:each|every) Stop|until (?:it|the problem) is fixed|guarantee|only Claude Code has|Claude Code has (?:lifecycle )?hooks/i;
  const { files, read } = build();
  for (const file of files.filter((f) => f.endsWith('.html'))) {
    const text = decode(stripTags(read(file))).replace(/\s+/g, ' ');
    expect(text.match(overclaims)?.[0], file).toBeUndefined();
  }
});

test('DESIGN.md states the sizes and timings the build uses', () => {
  const src = (file: string) => fs.readFileSync(path.join(web, file), 'utf8');
  const design = src('DESIGN.md');
  const css = src('src/styles/global.css');
  const cap = css.match(/\.wrap \{ width: min\((\d+)px/)![1];
  const h1 = css.match(/--text-h1: clamp\((\d+)px, [^,]+, (\d+)px\)/)!;
  const wordmark = src('src/components/Header.astro').match(/text-\[(\d+)px\]/)![1];
  const bars = Number(src('src/components/BenchSummary.astro').match(/duration: ([\d.]+)/)![1]) * 1000;
  expect(design).toContain(`Content width ${cap}px`);
  expect(design).toContain(`${h1[1]}px to ${h1[2]}px`);
  expect(design).toContain(`Wordmark | ${wordmark}px`);
  expect(design).toMatch(new RegExp(`Benchmark bars .*\\| ${bars}ms`));
});

test('every page has a canonical URL, share tags, the RSS link and a sitemap entry', () => {
  const { dir, root, read } = build();
  const sitemap = read('sitemap-0.xml');
  for (const url of pages()) {
    const html = read(url + 'index.html');
    const canonical = `${root}/${url}`;
    expect(html, url).toContain(`<link rel="canonical" href="${canonical}">`);
    expect(meta(html, 'og:url'), url).toBe(canonical);
    for (const tag of ['og:title', 'og:description', 'og:image:alt', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
      expect(meta(html, tag), `${url} ${tag}`).toBeTruthy();
    }
    expect(html, url).toMatch(/<link rel="alternate" type="application\/rss\+xml"[^>]*href="[^"]*\/rss\.xml"/);
    expect(sitemap, url).toContain(`<loc>${canonical}</loc>`);
    const image = fs.readFileSync(path.join(dir, meta(html, 'og:image')!.slice(root.length + 1)));
    expect(image.readUInt32BE(16), `${url} share image width`).toBeGreaterThanOrEqual(1200);
  }
  expect(read('404.html')).toContain('<meta name="robots" content="noindex">');
  expect(sitemap).not.toContain('404');
});

test('each blog post carries BlogPosting data', () => {
  const { root, read } = build();
  for (const post of posts()) {
    const html = read(`blog/${post.slug}/index.html`);
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)![1]);
    expect(data).toMatchObject({
      '@type': 'BlogPosting',
      headline: post.title,
      url: `${root}/blog/${post.slug}/`,
      image: `${root}/og/${post.slug}.png`,
    });
    expect(meta(html, 'og:type')).toBe('article');
  }
});

const numbers = (value: string) => value.match(/[+\-]?(?:\$)?\d+(?:\.\d+)?(?:\/\d+|%|s\b|×| pts)?/g) ?? [];
const signed = (value: number, unit: string, digits: number) => (value > 0 ? '+' : '') + value.toFixed(digits) + unit;
const dollars = (value: number) => '$' + value.toFixed(2);
const times = (value: number) => value.toFixed(1) + 's';
const ratio = (value: unknown, total = 1) => Number(Boolean(value)) + '/' + total;
const percent = (value: number) => (100 * value).toFixed(1) + '%';
const change = (left: number, right: number) => (right / left - 1) * 100;
const mean = (items: number[]) => items.reduce((sum, item) => sum + item, 0) / items.length;
const total = (items: any[], field: string) => items.reduce((sum, item) => sum + item[field], 0);

test('every benchmark number matches docs/BENCHMARKS.md and the raw scorecards', () => {
  const { read } = build();
  const report = fs.readFileSync(path.join(repo, 'docs/BENCHMARKS.md'), 'utf8');
  const lines = report.split('\n');
  // Each element marked data-report="N" may only show numbers that appear on line N of the report.
  const shown = new Map<number, string[]>();
  for (const file of ['index.html', 'benchmarks/index.html']) {
    for (const [, , n, body] of read(file).matchAll(/<(tr|p|li|span|caption)\b[^>]*data-report="(\d+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
      const line = Number(n);
      const values = numbers(decode(stripTags(body)));
      for (const value of values) expect(numbers(lines[line - 1]), `${file}, report line ${line}: ${value}`).toContain(value);
      shown.set(line, [...(shown.get(line) ?? []), ...values]);
    }
  }
  const contains = (line: number, ...values: unknown[]) => {
    for (const value of values) expect(shown.get(line) ?? [], `scorecard, report line ${line}`).toContain(String(value));
  };

  const devsim = json('.context/evals/devsim-scorecard.json');
  const [opus, sonnet] = devsim.runs.filter((run: any) => run.label.includes('dowel') && run.trials === 5);
  for (const [run, line] of [[opus, 24], [sonnet, 43]]) {
    const arms = ['isolated', 'ctx'].map((arm) => run.results.filter((r: any) => r.arm === arm));
    const row = line === 24 ? 28 : 47;
    const stage1 = arms.map((results) => mean(results.map((r: any) => r.stage1WallSeconds)));
    contains(line, run.trials, dollars(run.spendUsd));
    contains(row, ...arms.map((rs) => `${rs.filter((r: any) => r.stage2TypecheckOk).length}/${rs.length}`), signed(100 * (run.ctx.stage2TypecheckRate - run.isolated.stage2TypecheckRate), ' pts', 0));
    contains(row + 1, ...arms.map((rs) => total(rs, 'stage2E2ePassed') + '/' + total(rs, 'stage2E2eTotal')), signed(100 * (run.ctx.stage2E2ePassRate - run.isolated.stage2E2ePassRate), ' pts', 0));
    contains(row + 2, ...arms.map((rs) => total(rs, 'e2ePassed') + '/' + total(rs, 'e2eTotal')), signed(100 * (run.ctx.e2ePassRate - run.isolated.e2ePassRate), ' pts', 0));
    contains(row + 3, ...arms.map((rs) => `${rs.filter((r: any) => r.allPassed).length}/${rs.length}`), signed(100 * (run.ctx.fullSprintPassRate - run.isolated.fullSprintPassRate), ' pts', 0));
    const costs = [run.isolated.meanCostUsd, run.ctx.meanCostUsd];
    contains(line === 24 ? 35 : 51, ...costs.map(dollars), '+' + dollars(costs[1] - costs[0]));
    if (line === 24) {
      const handoff = arms.map((rs) => mean(rs.map((r: any) => r.handoffWallSeconds)));
      contains(32, ...arms.map((rs) => total(rs, 'baselineRegressions')));
      contains(33, ...handoff.map(times), signed(change(handoff[0], handoff[1]), '%', 1));
      contains(34, ...stage1.map(times), signed(change(stage1[0], stage1[1]), '%', 1));
    } else {
      contains(57, ...stage1.map(times));
    }
  }

  const { iterations } = json('.context/evals/scorecard.json');
  const haiku: any[] = Object.values(iterations.find((run: any) => run.iteration === 6).haiku.all);
  const { sonnetKy830, sonnetHono, frontierFable } = iterations.find((run: any) => run.iteration === '7-validation');
  const [kyIsolated, , kySeam] = sonnetKy830.arms;
  const hono = sonnetHono['5512'].paired;
  const opusHono = json('swarm-bench/results/real-hono/results-opus-goal-opus-v1.json').filter((run: any) => String(run.pr) === '5512');
  const { opusDogfood } = iterations.find((run: any) => run.iteration === 8);
  const { isolated: nextLeft, seam: nextRight } = (Object.values(opusDogfood) as any[]).find((run) => run.pr === '4');
  const { isolated: cacheLeft, seam: cacheRight } = opusDogfood.cacheLaneMonorepo;
  const [python] = json('.context/evals/greenfield-scorecard.json').runs;
  contains(67, ...haiku.flatMap((arm) => [arm.runs, arm.typecheck, percent(arm.hiddenTestMean)]), signed((haiku[2].hiddenTestMean - haiku[0].hiddenTestMean) * 100, ' pts', 1));
  contains(68, ...[kyIsolated, kySeam].flatMap((arm) => [arm.typecheck, percent(arm.hiddenTestMean), `${arm.zeroPassRuns}/${arm.runs}`]));
  contains(69, signed(hono.hiddenTestDiff * 100, ' pts', 1), `${hono.better}/${hono.pairs}`, ...opusHono.flatMap((arm: any) => [ratio(arm.buildOk), `${arm.f2pPassed}/${arm.f2pTotal}`]));
  contains(70, ratio(nextLeft.buildOk), ratio(nextRight.buildOk), nextLeft.f2p, nextRight.f2p);
  contains(71, (cacheLeft.wallSeconds / cacheRight.wallSeconds).toFixed(1) + '×', cacheLeft.wallSeconds + 's', cacheRight.wallSeconds + 's', signed(change(cacheLeft.costUsd, cacheRight.costUsd), '%', 1), cacheLeft.f2p, cacheRight.f2p);
  contains(72, opusDogfood.warrantgenPythonGreenfield.ctx.falseHolds, signed(python.lift.costDelta * 100, '%', 1), ...[python.isolated, python.ctx].flatMap((arm: any) => [`${arm.behavioralPassed}/${arm.behavioralTotal}`, `${arm.pytestPassed}/${arm.pytestTotal}`]));
  contains(73, ...frontierFable.ky830.arms.flatMap((arm: any) => arm.runsDetail));
  const zodRows: [number, string[]][] = [[74, ['r1']], [75, ['r2b-6422', 'r2c-6422']], [76, ['r2-6479', 'r2b-6479']]];
  for (const [line, labels] of zodRows) {
    const zod = labels.flatMap((label) => json(`swarm-bench/results/real-zod/results-opus-zod-${label}-isolated+seam.json`));
    const [zodLeft, zodRight] = ['isolated', 'seam'].map((arm) => zod.filter((run: any) => run.arm === arm));
    contains(line, ...[zodLeft, zodRight].flatMap((runs) => [`${runs.filter((r: any) => r.buildOk).length}/${runs.length}`, `${total(runs, 'f2pPassed')}/${total(runs, 'f2pTotal')}`, dollars(total(runs, 'costUsd'))]), signed(change(total(zodLeft, 'costUsd'), total(zodRight, 'costUsd')), '%', 1), total(zodRight, 'repairRounds'));
  }
  const prose = iterations.find((run: any) => run.iteration === 2).gate;
  expect(prose['3_costDeltaAtMost10pct_noHookTimeouts']).toMatch(/\+15\.8%/);
  expect(prose['1_hiddenTestLift_ciLowerBoundAbove0']).toMatch(/0 lift/);
  contains(82, 18, '+15.8%', '0%', '0/9');

  const page = decode(stripTags(read('benchmarks/index.html')));
  for (const [command] of report.matchAll(/^node .+$/gm)) expect(page, 'reproduce commands').toContain(command);
});

test('the benchmarks page carries every figure of the report tables, with none dropped', () => {
  const lines = fs.readFileSync(path.join(repo, 'docs/BENCHMARKS.md'), 'utf8').split('\n');
  // Numbers plus the per-trial pass and fail marks, so a dropped trial shows up too.
  const figures = (value: string) => [...numbers(value), ...(value.match(/[✓✗]/g) ?? [])].sort();
  const shown = new Map<number, string[]>();
  for (const [, , n, body] of build().read('benchmarks/index.html').matchAll(/<(tr|p|li)\b[^>]*data-report="(\d+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
    shown.set(Number(n), [...(shown.get(Number(n)) ?? []), ...figures(decode(stripTags(body)))]);
  }
  // Every table row (headers included, separators not) and every per-trial breakdown line.
  const rows = lines.flatMap((line, i) => (/^\|(?! :?-)|^Per-trial|^- \*\*(Isolated|`dowel`):/.test(line) ? [i + 1] : []));
  expect(rows.length).toBeGreaterThan(25);
  for (const n of rows) expect((shown.get(n) ?? []).sort(), `report line ${n}: ${lines[n - 1].slice(0, 60)}`).toEqual(figures(lines[n - 1]));
});

test('the CLI output quoted on the site still matches what dowel prints', async () => {
  test.skip(test.info().project.name !== 'dowel', 'Does not depend on the base path; runs once.');
  test.setTimeout(120_000);
  expect(fs.existsSync(path.join(repo, 'dist/cli/index.js')), 'Build the CLI first: npm run build at the repo root.').toBe(true);
  const { realOutput } = await import('../scripts/real-output.mjs');
  const live = await realOutput();
  // What the site claims: each worktree compiles, the merge does not, only the api agent is blocked,
  // the guard blocks the skipped test, and the shell workaround is denied.
  expect(live.seam).toMatchObject({ dataTscExit: 0, apiTscExit: 0, mergedExit: 2, exit: 2, dataStopExit: 0, fixedExit: 0 });
  expect(live.guard).toMatchObject({ status: 0, directExit: 1, directSame: true });
  expect(live.denial.exit).toBe(2);
  // The agents dowel detects depend on the machine running this.
  const mask = (out: any) => ({ ...out, guard: { ...out.guard, init: out.guard.init.replace(/(Detected agents\s*:).*/, '$1 *') } });
  const saved = JSON.parse(fs.readFileSync(path.join(web, 'src/data/real-output.json'), 'utf8'));
  expect(mask(live), 'Run npm run real-output to refresh the quoted output.').toEqual(mask(saved));
});
