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

export const killed = { line: 79, prs: 18, cost: '+15.8%', lift: '0%', comments: '0/9' };
