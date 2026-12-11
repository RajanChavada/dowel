import React from 'react';
import {CARD_STATS as S, V020} from '../data/v020';
import {C} from '../theme';
import {AuditGuide, GRAY, GUIDE, SeamGuide, ShellGuide} from '../v020-guides';
import {checkHero, proofRows, RULES} from '../v020-rules';
import {at, Frame} from './Frame';
import {CANVAS, T} from './rules';

/**
 * The v0.2.0 cards. Each reads in this order: one number, the two lines that say what it
 * counts, a drawing of the mechanism, and the one line of captured output where it caught
 * something. Gray is the baseline and green is dowel, as on every card. Terracotta marks the
 * one thing to look at.
 *
 * The order is enforced, not hoped for (src/v020-rules.ts). A lead number under 160px, a
 * terminal past three rows or under 48px, a line that is not in the capture, a stat used on two
 * cards, or two cards that lead with the same figure: each fails the render.
 */
const HERO = {size: checkHero(240), top: 126, unit: 0.42} as const;
const LABEL = {size: 68, top: 356, pitch: 80} as const;
const GUIDE_AT = {left: CANVAS.width - CANVAS.margin - GUIDE.width, top: 140} as const;
const MONO = RULES.proof.card;
const TERM = {pad: 22, line: 62, bottom: CANVAS.height - 56, width: CANVAS.width - CANVAS.margin * 2} as const;
// JetBrains Mono advances 0.6em, so columns are exact.
const COLS = Math.floor((TERM.width - TERM.pad * 2) / (MONO * 0.6) + 1e-6);
const NOTE = {size: 40, pitch: 52} as const;

type Proof = {
  /** One line of output, as dowel printed it. Leading indent is dropped. Nothing else is. */
  readonly line: string;
  readonly color?: string;
  /** The one token in it to look at. */
  readonly mark: string;
};
type Spec = {
  readonly figure: string;
  readonly unit?: string;
  readonly label: readonly [string, string];
  readonly guide: React.ReactNode;
  readonly proof?: Proof;
  /** Under the terminal, in soft type: what the number was measured on. */
  readonly notes?: readonly string[];
};

const Mono: React.FC<{readonly color?: string; readonly style?: React.CSSProperties; readonly children: React.ReactNode}> = ({color = C.termText, style, children}) => (
  <T size={MONO} mono weight={400} color={color} style={{lineHeight: `${TERM.line}px`, ...style}}>
    {children}
  </T>
);
/** One row of the terminal, with the marked token boxed if it is on this row. */
const Row: React.FC<{readonly text: string; readonly color?: string; readonly mark: string}> = ({text, color, mark}) => {
  const i = text.indexOf(mark);
  const [before, token, after] = i < 0 ? [text, '', ''] : [text.slice(0, i), mark, text.slice(i + mark.length)];
  return (
    <div style={{height: TERM.line}}>
      <Mono color={color}>{before}</Mono>
      {token ? (
        <Mono color="#FFE9DF" style={{borderRadius: 6, backgroundColor: 'rgba(220, 135, 103, 0.3)', boxShadow: `0 0 0 3px ${C.walnutLight}`}}>
          {token}
        </Mono>
      ) : null}
      {after ? <Mono color={color}>{after}</Mono> : null}
    </div>
  );
};
/** The only dark container: the catch, as printed, on three rows at most. */
const Term: React.FC<{readonly proof: Proof; readonly bottom: number}> = ({proof, bottom}) => {
  const rows = proofRows([proof.line.trimStart()], COLS, MONO, RULES.proof.card).flat();
  if (rows.filter((row) => row.includes(proof.mark)).length !== 1) throw new Error(`[dowel-social] "${proof.mark}" has to sit on one row of ${JSON.stringify(rows)}`);
  return (
    <div style={{position: 'absolute', left: CANVAS.margin, bottom: CANVAS.height - bottom, width: TERM.width, boxSizing: 'border-box', padding: TERM.pad, borderRadius: 20, backgroundColor: C.term}}>
      {rows.map((row, i) => (
        <Row key={i} text={row} color={proof.color} mark={proof.mark} />
      ))}
    </div>
  );
};

const Card: React.FC<Spec> = ({figure, unit, label, guide, proof, notes = []}) => (
  <Frame>
    <div style={at(HERO.top)}>
      <T size={HERO.size} weight={700} style={{lineHeight: 0.9, letterSpacing: '-0.04em'}}>
        {figure}
        {unit ? (
          <T size={HERO.size * HERO.unit} weight={700} style={{letterSpacing: '-0.02em', marginLeft: '0.2em'}}>
            {unit}
          </T>
        ) : null}
      </T>
    </div>
    {label.map((text, i) => (
      <div key={i} style={at(LABEL.top + i * LABEL.pitch)}>
        <T size={LABEL.size} weight={700}>
          {text}
        </T>
      </div>
    ))}
    <div style={{position: 'absolute', left: GUIDE_AT.left, top: GUIDE_AT.top}}>{guide}</div>
    {proof ? <Term proof={proof} bottom={TERM.bottom - (notes.length ? notes.length * NOTE.pitch + 12 : 0)} /> : null}
    {notes.map((text, i) => (
      <div key={i} style={at(TERM.bottom - (notes.length - i) * NOTE.pitch + 4)}>
        <T size={NOTE.size} color={C.inkSoft}>
          {text}
        </T>
      </div>
    ))}
  </Frame>
);

const {audit: A, shell: H, seam: M} = V020;
const P = S.perf;

// ---- Fast enough: four medians as bars ----------------------------------------------------------

const BAR = {pitch: 116, label: 24, top: 56, height: 40, max: 540} as const;
const PERF_ROWS: readonly {label: string; value: number; color: string}[] = [
  {label: 'Node alone, doing nothing', value: P.nodeStart, color: GRAY},
  {label: 'PreToolUse hook', value: P.preTool, color: C.pass},
  {label: 'dowel audit on public repos', value: P.audit, color: C.pass},
  {label: 'Warm Stop', value: P.stopWarm, color: C.pass},
];
const slowest = Math.max(...PERF_ROWS.map((row) => row.value));
const Bars: React.FC = () => (
  <div style={{position: 'relative', width: GUIDE.width, height: GUIDE.height}}>
    {PERF_ROWS.map((row, i) => (
      <React.Fragment key={row.label}>
        <div style={{position: 'absolute', left: 0, top: i * BAR.pitch, height: BAR.label * 2, display: 'flex', alignItems: 'center'}}>
          <T size={40} weight={600}>
            {row.label}
          </T>
        </div>
        <div style={{position: 'absolute', left: 0, top: i * BAR.pitch + BAR.top, height: BAR.height, display: 'flex', alignItems: 'center', gap: 18}}>
          <div style={{width: (row.value / slowest) * BAR.max, height: BAR.height, backgroundColor: row.color, borderRadius: '0 6px 6px 0'}} />
          <T size={44} weight={700} color={row.color === GRAY ? C.inkSoft : C.ink}>
            {row.value} ms
          </T>
        </div>
      </React.Fragment>
    ))}
  </div>
);

// ---- The four cards -----------------------------------------------------------------------------

const SPECS = {
  audit: {
    figure: `${S.audit.paths.real}/${S.audit.paths.of}`,
    label: ['flagged paths', 'really broken'],
    guide: <AuditGuide source={A.source} path={A.stalePath} check={A.checkId} />,
    proof: {line: A.brokenPath, mark: A.stalePath},
    notes: [`Measured on ${S.audit.repos} public repos, the ones its filters were tuned on.`],
  },
  shell: {
    figure: `${S.shell.held}/${S.shell.routes}`,
    label: ['shell routes held', 'in the test corpus'],
    guide: <ShellGuide tool={H.deniedTool} file={H.file} exit={H.hookExit} />,
    proof: {line: H.held, color: C.termFail, mark: H.heldClause},
  },
  seam: {
    figure: String(S.seam.tscRuns),
    label: [`${M.compiler} runs`, 'before the catch'],
    guide: <SeamGuide lanes={[M.lanes[0].agent, M.lanes[1].agent]} file={M.sharedFile} compiler={M.compiler} runs={S.seam.tscRuns} exit={M.stopExit} />,
    proof: {line: M.collision, color: C.termFail, mark: M.collisionCode},
  },
  perf: {
    figure: String(P.stopWarm),
    unit: 'ms',
    label: ['warm Stop on', `${P.files.toLocaleString('en-US')} files`],
    guide: <Bars />,
    notes: [`Medians from the ${V020.version} benchmark run, on one laptop under load.`, `${P.joins.lanes} lanes joined one swarm at once. All ${P.joins.lanes} landed in ${P.joins.kept} of ${P.joins.trials} trials.`],
  },
} as const satisfies Record<string, Spec>;

// No two cards lead with the same figure.
const figures = Object.values(SPECS).map((spec) => spec.figure);
if (new Set(figures).size !== figures.length) throw new Error(`[dowel-social] two v0.2.0 cards lead with the same figure: ${figures.join(', ')}`);

export const V020Audit: React.FC = () => <Card {...SPECS.audit} />;
export const V020ShellGuard: React.FC = () => <Card {...SPECS.shell} />;
export const V020PrecompileSeam: React.FC = () => <Card {...SPECS.seam} />;
export const V020Perf: React.FC = () => <Card {...SPECS.perf} />;
