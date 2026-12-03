import devsim from '../../../.context/evals/devsim-scorecard.json' with {type: 'json'};
import replays from '../../../.context/evals/scorecard.json' with {type: 'json'};
import details from '../../../.context/evals/growth-visuals-scorecard.json' with {type: 'json'};

const requireValue = <T>(value: T | undefined, source: string): T => {
  if (value === undefined) throw new Error(`Missing benchmark data: ${source}`);
  return value;
};
const requireNumber = (value: number | undefined): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Expected a finite benchmark value');
  return value;
};
const count = (match: number, total: number) => ({text: `${match}/${total}`, fraction: match / total});
const passCount = <T>(rows: T[], pass: (row: T) => boolean) => count(rows.filter(pass).length, rows.length);
const ratio = (text: string) => {
  const match = /^(\d+)\/(\d+)\*?$/.exec(text);
  if (!match || Number(match[2]) <= 0) throw new Error(`Invalid benchmark ratio: ${text}`);
  return count(Number(match[1]), Number(match[2]));
};
const percent = (fraction: number) => ({text: `${(fraction * 100).toFixed(1)}%`, fraction});
const points = (fraction: number, digits: number) => `+${(fraction * 100).toFixed(digits)}`;
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

const sprint = (label: string) => {
  const run = requireValue(devsim.runs.find((row) => row.label === label), label);
  const arms = ['isolated', 'ctx'].map((name) => {
    const rows = run.results.filter((trial) => trial.arm === name);
    if (!rows.length || rows.length !== run.trials || rows.some((row) => typeof row.stage2TypecheckOk !== 'boolean' || typeof row.allPassed !== 'boolean')) {
      throw new Error(`Invalid trials for ${label}, ${name}`);
    }
    const sum = (key: 'stage2E2ePassed' | 'stage2E2eTotal' | 'e2ePassed' | 'e2eTotal') =>
      rows.reduce((total, row) => total + requireNumber((row as Partial<Record<typeof key, number>>)[key]), 0);
    return {
      merge: passCount(rows, (row) => row.stage2TypecheckOk),
      mergeTests: count(sum('stage2E2ePassed'), sum('stage2E2eTotal')),
      finalTests: count(sum('e2ePassed'), sum('e2eTotal')),
      sprint: passCount(rows, (row) => row.allPassed),
      seconds: mean(rows.map((row) => requireNumber(row.stage1WallSeconds))),
      cost: mean(rows.map((row) => requireNumber(row.totalCostUsd))),
    };
  });
  return {trials: run.trials, arms};
};

const opus = sprint('devsim-dowel-opus-5trials');
const sonnet = sprint('devsim-dowel-sonnet-5trials');
const iteration = (id: number) => requireValue(replays.iterations.find((row) => row.iteration === id), `iteration ${id}`);
const haiku = requireValue(iteration(6).haiku, 'ky Haiku run').all;
const ky = [haiku.noSharing, haiku.sharedNotes, requireValue(haiku.notesPlusSeamCheck, 'ky Notes + Seam')];
const kyRuns = requireNumber(ky[0].runs);
if (ky.some((arm) => arm.runs !== kyRuns)) throw new Error('Ky arms have different sample sizes');

const opusMultiRepo = requireValue(iteration(7).opusMultiRepo, 'Opus multi-repo');
const opusModel = requireValue(/Opus \d+\.\d+/.exec(opusMultiRepo.model)?.[0], 'Opus version');
const hono = requireValue(replays.iterations.find((row) => row.sonnetHono)?.sonnetHono, 'Sonnet Hono');
const honoSonnet = requireValue(hono['5512'], 'Sonnet Hono PR');
const honoOpus = ['isolated', 'seam'].map((arm) => {
  const trials = details.honoOpus.trials.filter((trial) => trial.arm === arm);
  if (trials.length === 0 || trials.some((row) => typeof row.buildOk !== 'boolean')) throw new Error(`Invalid Hono Opus data for ${arm}`);
  return passCount(trials, (row) => row.buildOk);
});
const pairs = honoSonnet.paired.pairs;
const before = requireValue(honoSonnet.arms.find((arm) => arm.name === 'no sharing'), 'Sonnet Hono without dowel');
const after = requireValue(honoSonnet.arms.find((arm) => arm.name === 'notes + seam check'), 'Sonnet Hono with dowel');
if (before.runsDetail.length !== pairs || after.runsDetail.length !== pairs) throw new Error('Missing Hono paired results');
const pairGains = before.runsDetail.map((value, i) => ratio(after.runsDetail[i]).fraction - ratio(value).fraction);
if (points(mean(pairGains), 1) !== points(requireNumber(honoSonnet.paired.hiddenTestDiff), 1)) throw new Error('Hono paired mean drifted');

const prose = iteration(2);
const hardSet = requireValue(prose.stageB?.hardSet, 'prose memory hard set');
const lift = Number(requireValue(/^FAIL: (\d+) lift/.exec(prose.gate?.['1_hiddenTestLift_ciLowerBoundAbove0'] ?? '')?.[1], 'prose memory lift'));

export const GROWTH_BENCH = {
  opus: {
    model: opusModel,
    runs: opus.trials,
    merge: opus.arms.map((arm) => arm.merge),
    hidden: opus.arms.map((arm) => arm.mergeTests),
    sprint: opus.arms.map((arm) => arm.sprint),
    cost: `+$${(opus.arms[1].cost - opus.arms[0].cost).toFixed(2)}`,
  },
  sonnet: {
    runs: sonnet.trials,
    merge: sonnet.arms.map((arm) => arm.merge),
    hidden: sonnet.arms.map((arm) => arm.finalTests),
    wait: sonnet.arms.map((arm) => `${arm.seconds.toFixed(1)}s`),
  },
  ky: {
    repo: requireValue(Object.keys(replays.repos).find((repo) => repo.endsWith('/ky')), 'ky repository'),
    model: details.publishedLabels.haiku,
    runs: kyRuns,
    merge: ky.map((arm) => ratio(arm.typecheck)),
    hidden: ky.map((arm) => percent(requireNumber(arm.hiddenTestMean))),
    lift: `${points(ky[2].hiddenTestMean - ky[0].hiddenTestMean, 1)} pts`,
  },
  hono: {
    repo: requireValue(Object.keys(replays.repos).find((repo) => repo.endsWith('/hono')), 'Hono repository'),
    pr: requireNumber(details.honoOpus.pr),
    pairs,
    pairGains: [...pairGains].sort((a, b) => a - b).map((gain) => points(gain, 0)),
    meanGain: `${points(honoSonnet.paired.hiddenTestDiff, 1)} pts`,
    sonnetHidden: [before, after].map((arm) => percent(requireNumber(arm.hiddenTestMean))),
    opusPairs: new Set(details.honoOpus.trials.map((trial) => trial.trial)).size,
    opusBuild: honoOpus,
  },
  prose: {replays: requireNumber(details.publishedLabels.proseReplays), cost: `+${percent(requireNumber(hardSet.costDelta)).text}`, lift: `${lift}%`},
} as const;
