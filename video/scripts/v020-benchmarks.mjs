#!/usr/bin/env node
// Reads the v0.2.0 measured numbers out of docs/BENCHMARKS.md section 5 and the README test
// badge, both at the v0.2.0 tag, and writes them to src/data/v020-benchmarks.json.
// Nothing is measured here and nothing is typed in: a number that is not in the tagged report
// fails the script. scripts/verify-numbers.mjs re-reads the tag and compares.
//
//   node video/scripts/v020-benchmarks.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const TAG = 'v0.2.0';
const cwd = fileURLToPath(new URL('.', import.meta.url));
const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'});

export const readBenchmarks = () => {
  const report = git('show', `${TAG}:docs/BENCHMARKS.md`).split('## 5. v0.2.0 Measured Performance & Guardrail Benchmarks')[1];
  assert.ok(report, `${TAG}:docs/BENCHMARKS.md has no section 5`);
  const num = (pattern, source = report) => {
    const match = pattern.exec(source);
    assert.ok(match, `Missing in the ${TAG} report: ${pattern}`);
    return match.slice(1).map((value) => Number(value.replaceAll(',', '')));
  };
  const row = (probe) => {
    const [n, median, p90] = num(new RegExp(`^\\| ${probe.replace(/[()]/g, '\\$&')} \\| (\\d+) \\| (\\d+) ms \\| (\\d+) ms \\|`, 'm'));
    return {n, median, p90};
  };
  const [files] = num(/scratch repo of ([\d,]+) two-line TypeScript files/);
  const [trials, lanes] = num(/runs (\d+) trials\. Each starts (\d+) `dowel swarm join/);
  const [kept, of] = num(/\*\*(\d+) of (\d+) trials kept all 8 lanes\.\*\*/);
  const [repos] = num(/### `dowel audit` on (\d+) public repos/);
  const [pathsReal, paths, candidatesFaithful, candidates, runs, runRepos, perRepo, median, p90, slowest] = num(
    /\*\*Precision: broken paths (\d+) of (\d+), rule candidates (\d+) of (\d+)\. Latency: n=(\d+) \((\d+) repos × (\d+) runs\), median (\d+) ms, p90 (\d+) ms, slowest (\d+) ms\.\*\*/,
  );
  const [routes] = num(/The corpus is (\d+) commands that rewrite a file with an open denial/);
  const [held] = num(/\*\*`PostToolUse` holds all (\d+)\*\* \(exit 2, recorded as a `shell-workaround` denial\)/);
  const [tests] = num(/\[!\[Tests: (\d+) passing\]/, git('show', `${TAG}:README.md`));
  assert.deepEqual([trials, lanes, of, runRepos, runs], [of, 8, trials, repos, repos * perRepo]);
  return {
    source: {tag: TAG, commit: git('rev-parse', `${TAG}^{commit}`).trim(), files: ['docs/BENCHMARKS.md section 5', 'README.md tests badge']},
    hooks: {
      files,
      nodeStart: row('`node -e 0`'),
      preTool: row('npm: `PreToolUse` (Read)'),
      postTool: row('npm: `PostToolUse` (Edit, one regex rule)'),
      stopWarm: row('npm: `Stop`, warm'),
      stopFresh: row('npm: first `Stop` in a fresh clone'),
    },
    joins: {kept, trials, lanes},
    audit: {repos, runs, median, p90, slowest, paths: {real: pathsReal, of: paths}, candidates: {faithful: candidatesFaithful, of: candidates}},
    shell: {held, routes},
    tests,
  };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const data = readBenchmarks();
  writeFileSync(new URL('../src/data/v020-benchmarks.json', import.meta.url), JSON.stringify(data, null, 2) + '\n');
  console.log(`Read ${data.source.tag} (${data.source.commit.slice(0, 7)}): warm Stop ${data.hooks.stopWarm.median} ms on ${data.hooks.files} files, audit ${data.audit.median} ms on ${data.audit.repos} repos, ${data.shell.held}/${data.shell.routes} shell routes, ${data.joins.kept}/${data.joins.trials} joins, ${data.tests} tests.`);
}
