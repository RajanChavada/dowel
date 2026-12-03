/**
 * The one stat on the proof card, read from .context/evals/devsim-scorecard.json.
 * It takes the latest five-trial Opus run and counts, per arm, the trials whose Stage 2 merge
 * typechecked and the hidden E2E tests that passed at that merge. `isolated` is the baseline
 * arm, `ctx` is dowel.
 * A missing field fails the render.
 */
export type Fraction = {readonly passed: number; readonly of: number};
/** `merges`: trials whose Stage 2 merge typechecked. `e2e`: hidden E2E tests passing at that merge, summed over the trials. */
export type Arm = {readonly merges: Fraction; readonly e2e: Fraction};
export type Proof = {readonly label: string; readonly trials: number; readonly isolated: Arm; readonly dowel: Arm};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (message: string): never => {
  throw new Error(`[dowel-video] devsim-scorecard.json: ${message}`);
};
const arm = (run: Json, name: string): Arm => {
  const trials = Array.isArray(run.results) ? run.results.filter(isObject).filter((r) => r.arm === name) : [];
  const ok = trials.length > 0 && trials.every((r) => typeof r.stage2TypecheckOk === 'boolean' && typeof r.stage2E2ePassed === 'number' && typeof r.stage2E2eTotal === 'number');
  if (!ok) {
    return fail(`run "${String(run.label)}" needs results[].stage2TypecheckOk, stage2E2ePassed and stage2E2eTotal for arm "${name}"`);
  }
  const sum = (key: string): number => trials.reduce((n, r) => n + (r[key] as number), 0);
  return {
    merges: {passed: trials.filter((r) => r.stage2TypecheckOk === true).length, of: trials.length},
    e2e: {passed: sum('stage2E2ePassed'), of: sum('stage2E2eTotal')},
  };
};

export const readProof = (raw: unknown): Proof => {
  const runs = isObject(raw) && Array.isArray(raw.runs) ? raw.runs.filter(isObject) : fail('expected a "runs" array');
  const run = runs.filter((r) => r.model === 'opus' && r.trials === 5).pop() ?? fail('no five-trial run with model "opus"');
  return {label: String(run.label), trials: 5, isolated: arm(run, 'isolated'), dowel: arm(run, 'ctx')};
};

export const fraction = (f: Fraction): string => `${f.passed}/${f.of}`;
