// Every number here is copied from docs/BENCHMARKS.md. `line` is the report line it comes from;
// tests/content.spec.ts checks each rendered number against that line and the raw scorecards.
export const REPORT = 'https://github.com/RajanChavada/dowel/blob/main/docs/BENCHMARKS.md';
export const DEVSIM_JSON = 'https://github.com/RajanChavada/dowel/blob/main/.context/evals/devsim-scorecard.json';
export const REPLAY_JSON = 'https://github.com/RajanChavada/dowel/blob/main/.context/evals/scorecard.json';
export const PYTHON_JSON = 'https://github.com/RajanChavada/dowel/blob/main/.context/evals/greenfield-scorecard.json';

export type Row = { line: number; metric: string; isolated: string; dowel: string; change: string; bar?: [number, number] };

export const opus = {
  line: 24,
  trials: 5,
  spend: '$11.15',
  rows: [
    { line: 28, metric: 'Merge typecheck', isolated: '2/5', dowel: '5/5', change: '+60 pts', bar: [2 / 5, 5 / 5] },
    { line: 29, metric: 'Hidden tests at merge', isolated: '0/25', dowel: '25/25', change: '+100 pts', bar: [0 / 25, 25 / 25] },
    { line: 30, metric: 'Hidden tests after handoff', isolated: '17/25', dowel: '25/25', change: '+32 pts', bar: [17 / 25, 25 / 25] },
    { line: 31, metric: 'Full sprint pass', isolated: '1/5', dowel: '5/5', change: '+80 pts', bar: [1 / 5, 5 / 5] },
    { line: 32, metric: 'Baseline regressions', isolated: '0', dowel: '0', change: '0' },
    { line: 33, metric: 'Handoff time', isolated: '77.2s', dowel: '47.6s', change: '-38.3%' },
    { line: 34, metric: 'Parallel build time', isolated: '80.4s', dowel: '96.2s', change: '+19.7%' },
    { line: 35, metric: 'Mean cost per sprint', isolated: '$1.06', dowel: '$1.17', change: '+$0.10 (+9.7%)' },
  ] satisfies Row[],
};

export const sonnet = {
  line: 43,
  trials: 5,
  spend: '$4.01',
  rows: [
    { line: 47, metric: 'Merge typecheck', isolated: '2/5', dowel: '5/5', change: '+60 pts', bar: [2 / 5, 5 / 5] },
    { line: 48, metric: 'Hidden tests at merge', isolated: '0/25', dowel: '5/25', change: '+20 pts', bar: [0 / 25, 5 / 25] },
    { line: 49, metric: 'Hidden tests after handoff', isolated: '5/25', dowel: '5/25', change: '0 pts', bar: [5 / 25, 5 / 25] },
    { line: 50, metric: 'Full sprint pass', isolated: '0/5', dowel: '0/5', change: '0 pts', bar: [0 / 5, 0 / 5] },
    { line: 51, metric: 'Mean cost per sprint', isolated: '$0.36', dowel: '$0.44', change: '+$0.08 (+21.4%)' },
  ] satisfies Row[],
};

// Section 2 of the report. The Next.js replay is named by its stack, as on the old site.
export const replays = [
  { line: 67, name: 'ky, real PRs', model: 'Haiku 5.5, 15 runs per arm', text: 'Typecheck went from 15/15 (isolated) to 10/15 (notes alone) to 15/15 (notes and seam check). Hidden tests went from 44.6% to 76.2% to 76.3%, +31.7 pts with the seam check.', json: `${REPLAY_JSON}#L655-L972` },
  { line: 68, name: 'ky #830', model: 'Sonnet 5.5, clean runs', text: 'Merge typecheck went from 3/7 to 4/5. Hidden tests went from 55.4% to 95.3%. Merges that scored zero fell from 3/7 to 0/5.', json: `${REPLAY_JSON}#L1101-L1180` },
  { line: 69, name: 'hono #5512', model: 'Sonnet 5.5, 3 pairs. Opus 5.5, 1 pair', text: 'Sonnet gained +33.3 pts on hidden tests and improved in 3/3 pairs. In the Opus pair, typecheck went from 0/1 to 1/1 and hidden tests from 10/25 to 13/25, at -6.1% cost.', json: `${REPLAY_JSON}#L1197-L1267` },
  { line: 70, name: 'Next.js App Router PR #4', model: 'Opus 5.5, 1 pair', text: 'The build went from 0/1 to 1/1, but hidden tests went from 2/8 to 0/8. The hidden test expected internal names the agents never shared. Cost -4.9%.', json: `${REPLAY_JSON}#L1505-L1512` },
  { line: 71, name: 'CacheLane-Rajan #34', model: 'TypeScript monorepo, Opus 5.5, 1 pair', text: 'The run was 2.1× faster (294s to 140s) and cost -16.4%. Hidden tests stayed at 0/4 to 0/4, because they expected helper names nobody wrote down.', json: `${REPLAY_JSON}#L1514-L1521` },
  { line: 72, name: 'warrantgen, Python rebuild', model: 'Opus 5.5, 1 pair', text: 'With the API spec fixed up front there were no seams to break: 0 false holds and +1.5% cost. End-to-end checks stayed at 4/5 to 4/5, pytest moved from 12/39 to 11/39.', json: PYTHON_JSON },
  { line: 73, name: 'ky #830 on Fable', model: 'Frontier model, single pair', text: 'Hidden tests went from 73/73 to 72/73. A benefit on frontier models is unproven.', json: `${REPLAY_JSON}#L1402-L1476` },
];

export const killed = { line: 79, prs: 18, cost: '+15.8%', lift: '0%', comments: '0/9' };
