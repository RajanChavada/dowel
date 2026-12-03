/**
 * Every number on the social cards, read from the repo's committed scorecards:
 *   .context/evals/devsim-scorecard.json   the five paired Opus sprints
 *   .context/evals/scorecard.json          the earlier replays on real ky pull requests
 * Nothing is typed in by hand. A missing or reshaped field fails the render.
 */
import rawDevsim from '../../../.context/evals/devsim-scorecard.json';
import rawReplays from '../../../.context/evals/scorecard.json';
import type {Fraction} from './scorecard';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (message: string): never => {
  throw new Error(`[dowel-social] ${message}`);
};
const obj = (v: unknown, what: string): Json => (isObject(v) ? v : fail(`${what} is missing`));
const num = (v: unknown, what: string): number => (typeof v === 'number' && Number.isFinite(v) ? v : fail(`${what} is not a number`));
const str = (v: unknown, what: string): string => (typeof v === 'string' ? v : fail(`${what} is not a string`));
const mean = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

// ---- The five paired sprints (devsim) --------------------------------------------------------

type SprintArm = {
  /** Trials whose Stage 2 merge typechecked. */
  readonly merges: Fraction;
  /** Hidden E2E tests passing at that merge, summed over the trials. */
  readonly e2eAtMerge: Fraction;
  /** Trials with a clean merge, every hidden E2E test passing at the end and no regressions. */
  readonly fullSprint: Fraction;
  readonly meanCostUsd: number;
  readonly handoffSeconds: number;
};

const sprintArm = (run: Json, name: string): SprintArm => {
  const trials = Array.isArray(run.results) ? run.results.filter(isObject).filter((r) => r.arm === name) : [];
  if (trials.length === 0) return fail(`devsim run "${String(run.label)}" has no trials for arm "${name}"`);
  const n = (r: Json, key: string): number => num(r[key], `${name}.${key}`);
  const sum = (key: string): number => trials.reduce((total, r) => total + n(r, key), 0);
  const merged = (r: Json): boolean => r.stage2TypecheckOk === true;
  return {
    merges: {passed: trials.filter(merged).length, of: trials.length},
    e2eAtMerge: {passed: sum('stage2E2ePassed'), of: sum('stage2E2eTotal')},
    fullSprint: {passed: trials.filter((r) => merged(r) && n(r, 'e2ePassed') === n(r, 'e2eTotal') && n(r, 'baselineRegressions') === 0).length, of: trials.length},
    meanCostUsd: mean(trials.map((r) => n(r, 'totalCostUsd'))),
    handoffSeconds: mean(trials.map((r) => n(r, 'handoffWallSeconds'))),
  };
};
/** Hidden E2E tests in one sprint. Every trial must agree, or the card's "what we ran" line would be wrong. */
const testsPerSprint = (run: Json): number => {
  const totals = new Set((Array.isArray(run.results) ? run.results.filter(isObject) : []).map((r) => num(r.stage2E2eTotal, 'stage2E2eTotal')));
  return totals.size === 1 ? [...totals][0] : fail(`devsim run "${String(run.label)}" has trials with different hidden-test counts`);
};

const devsimRuns = Array.isArray(obj(rawDevsim, 'devsim scorecard').runs) ? (rawDevsim.runs as unknown[]).filter(isObject) : fail('devsim scorecard has no runs');
const sprintRun = devsimRuns.filter((r) => r.model === 'opus' && r.trials === 5).pop() ?? fail('no five-trial Opus devsim run');
const without = sprintArm(sprintRun, 'isolated');
const withDowel = sprintArm(sprintRun, 'ctx');

// ---- The ky replays --------------------------------------------------------------------------

const iterations = Array.isArray(obj(rawReplays, 'replay scorecard').iterations) ? (rawReplays.iterations as unknown[]).filter(isObject) : fail('replay scorecard has no iterations');
const iteration = (id: number): Json => iterations.find((i) => i.iteration === id) ?? fail(`replay scorecard has no iteration ${id}`);

// Iteration 2: always-on prose lessons, the feature that was deleted.
const prose = iteration(2);
const proseCost = num(obj(obj(prose.stageB, 'iteration 2 stageB').hardSet, 'iteration 2 hardSet').costDelta, 'iteration 2 costDelta');
const proseGate = str(obj(prose.gate, 'iteration 2 gate')['1_hiddenTestLift_ciLowerBoundAbove0'], 'iteration 2 hidden-test gate');
const proseLift = /^FAIL: (\d+) lift\b/.exec(proseGate)?.[1] ?? fail(`iteration 2 hidden-test gate reads "${proseGate}", expected "FAIL: <n> lift"`);

// Iteration 6: the same 15 runs per arm with no sharing, with notes, and with notes plus the seam check.
const haiku = obj(obj(iteration(6).haiku, 'iteration 6 haiku').all, 'iteration 6 haiku.all');
const arm = (name: string): Json => obj(haiku[name], `iteration 6 haiku.all.${name}`);
const notesLift = num(arm('sharedNotes').hiddenTestMean, 'sharedNotes.hiddenTestMean') - num(arm('noSharing').hiddenTestMean, 'noSharing.hiddenTestMean');

const pct = (ratio: number, digits = 1): string => `${(ratio * 100).toFixed(digits)}%`;

export const BENCH = {
  trials: without.merges.of,
  hiddenTestsPerSprint: testsPerSprint(sprintRun),
  without,
  withDowel,
  /** Mean extra cost of a sprint with dowel, in dollars. */
  costPerSprint: `+$${(withDowel.meanCostUsd - without.meanCostUsd).toFixed(2)}`,
  handoffFaster: pct(1 - withDowel.handoffSeconds / without.handoffSeconds, 0),
  prose: {cost: `+${pct(proseCost)}`, lift: proseLift},
  notes: {lift: `+${(notesLift * 100).toFixed(1)}`},
  seam: {before: str(arm('sharedNotes').typecheck, 'sharedNotes.typecheck'), after: str(arm('notesPlusSeamCheck').typecheck, 'notesPlusSeamCheck.typecheck')},
} as const;
