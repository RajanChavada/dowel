import React from 'react';
import {BENCH} from '../data/benchmarks';
import type {Fraction} from '../data/scorecard';
import {fraction} from '../data/scorecard';
import {C} from '../theme';
import {at, Frame} from './Frame';
import {CANVAS, T, TERMS} from './rules';

// Gray is the baseline and green is dowel, here and on every card. Checked with the dataviz
// validator against the cream surface: 10.9 apart for red-green colour blindness, 17.4 for
// normal vision, both at least 3:1 on the paper. The gray is neutral on purpose.
const GRAY = '#8F8D85';
const GREEN = C.pass;

// What was checked, in plain words: the merged branches typecheck; the hidden end-to-end tests
// pass on that merge; and the whole sprint ends with a clean merge, every hidden test passing
// and no regressions.
const ROWS: readonly {label: string; without: Fraction; withDowel: Fraction}[] = [
  {label: 'Merged code compiles', without: BENCH.without.merges, withDowel: BENCH.withDowel.merges},
  {label: 'Hidden tests pass at merge', without: BENCH.without.e2eAtMerge, withDowel: BENCH.withDowel.e2eAtMerge},
  {label: 'Whole sprint passes', without: BENCH.without.fullSprint, withDowel: BENCH.withDowel.fullSprint},
];

// What was run. The counts are read from the scorecard with the results.
const RAN = [
  'Three Claude Opus 5.5 agents build a refunds feature in parallel.',
  'The spec changes mid-sprint. Then the branches are merged and',
  `${BENCH.hiddenTestsPerSprint} hidden end-to-end tests run.`,
] as const;

const BAR = {left: 712, max: 650, height: 44, gap: 6, top: 424, pitch: 122} as const;

/** One thick bar, square on the baseline and rounded at the data end, with its fraction after it. */
const Bar: React.FC<{readonly value: Fraction; readonly color: string; readonly top: number; readonly strong: boolean}> = ({value, color, top, strong}) => {
  // A zero still gets a mark, so the row does not read as missing.
  const width = Math.max(6, (value.passed / value.of) * BAR.max);
  return (
    <div style={{position: 'absolute', left: BAR.left, top, height: BAR.height, display: 'flex', alignItems: 'center', gap: 22}}>
      <div style={{width, height: BAR.height, backgroundColor: color, borderRadius: '0 6px 6px 0'}} />
      <T size={44} weight={700} color={strong ? C.ink : C.inkSoft}>
        {fraction(value)}
      </T>
    </div>
  );
};

const Key: React.FC<{readonly color: string; readonly label: string}> = ({color, label}) => (
  <span style={{display: 'inline-flex', alignItems: 'center', gap: 14}}>
    <span style={{width: 30, height: 30, borderRadius: 5, backgroundColor: color}} />
    <T size={40} weight={600} color={C.inkSoft}>
      {label}
    </T>
  </span>
);

/** Card 3, the benchmark: what was run, what was checked, and what came out. */
export const Proof: React.FC = () => (
  <Frame>
    <div style={{position: 'absolute', right: CANVAS.margin, top: 54, display: 'flex', gap: 44}}>
      <Key color={GRAY} label={TERMS.without} />
      <Key color={GREEN} label={TERMS.with} />
    </div>

    <div style={at(140)}>
      <T size={66} weight={700}>
        We ran the same sprint {BENCH.trials} times each way.
      </T>
    </div>
    {RAN.map((line, i) => (
      <div key={line} style={at(236 + i * 52)}>
        <T size={40} color={C.inkSoft}>
          {line}
        </T>
      </div>
    ))}

    {ROWS.map((row, i) => {
      const top = BAR.top + i * BAR.pitch;
      return (
        <React.Fragment key={row.label}>
          <div style={at(top, {height: BAR.height * 2 + BAR.gap, display: 'flex', alignItems: 'center'})}>
            <T size={44} weight={600}>
              {row.label}
            </T>
          </div>
          <Bar value={row.without} color={GRAY} top={top} strong={false} />
          <Bar value={row.withDowel} color={GREEN} top={top + BAR.height + BAR.gap} strong />
        </React.Fragment>
      );
    })}

    <div style={at(800)}>
      <T size={40} color={C.inkSoft}>
        Extra cost: {BENCH.costPerSprint} per sprint. Every scorecard is in the repo.
      </T>
    </div>
  </Frame>
);
