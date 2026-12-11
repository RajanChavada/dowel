import React from 'react';
import {CARD_STATS as S, V020} from '../data/v020';
import {wrap} from '../terminal/text';
import {C} from '../theme';
import {at, Frame} from './Frame';
import {CANVAS, T} from './rules';

// The v0.2.0 cards. Each is a headline, one terminal of captured output, and the line that
// says what the output proves. Gray is the baseline and green is dowel, as on every card;
// terracotta marks the one thing to look at.
const GRAY = '#8F8D85';
const MONO = 42;
// 56 columns of 42px mono fill the width; this pad leaves the same margin on both sides.
const COLS = 56;
const PAD = {x: 22, y: 22} as const;
const TERM_TOP = 256;
const LINE = 52;

const Mono: React.FC<{readonly color?: string; readonly style?: React.CSSProperties; readonly children: React.ReactNode}> = ({color = C.termText, style, children}) => (
  <T size={MONO} mono weight={400} color={color} style={{lineHeight: '56px', ...style}}>
    {children}
  </T>
);
/** Captured text, broken into rows at spaces only, as the film's terminal does. */
const rowsOf = (text: string): string[] => wrap([{text, tone: 'bright'}], COLS).map((row) => row.map((seg) => seg.text).join(''));
/** One row. `mark` is the one highlight on a card, and `dim` the length of a prompt in front. */
const Row: React.FC<{readonly text: string; readonly color?: string; readonly mark?: string; readonly dim?: number}> = ({text, color, mark, dim = 0}) => {
  const i = mark ? text.indexOf(mark) : -1;
  const [before, token, after] = i < 0 ? [text, '', ''] : [text.slice(0, i), text.slice(i, i + mark!.length), text.slice(i + mark!.length)];
  return (
    <div>
      {dim > 0 ? <Mono color={C.termDim}>{before.slice(0, dim)}</Mono> : null}
      <Mono color={color}>{before.slice(dim)}</Mono>
      {token ? (
        <Mono color="#FFE9DF" style={{borderRadius: 6, backgroundColor: 'rgba(220, 135, 103, 0.3)', boxShadow: `0 0 0 3px ${C.walnutLight}`}}>
          {token}
        </Mono>
      ) : null}
      {after ? <Mono color={color}>{after}</Mono> : null}
    </div>
  );
};
/** One line of captured output, on as many rows as it needs. The marked token must be in it. */
const Out: React.FC<{readonly text: string; readonly color?: string; readonly mark?: string}> = ({text, color, mark}) => {
  if (mark && !text.includes(mark)) throw new Error(`[dowel-social] "${mark}" is not in "${text}"`);
  return (
    <div>
      {rowsOf(text).map((row, i) => (
        <Row key={i} text={row} color={color} mark={mark} />
      ))}
    </div>
  );
};
/** A command as it was run, with the captured exit code in a pill when it blocked. */
const Cmd: React.FC<{readonly text: string; readonly mark?: string; readonly exit?: number}> = ({text, mark, exit}) => (
  <div style={{display: 'flex', alignItems: 'center', minHeight: 62}}>
    <div>
      {rowsOf(`$ ${text}`).map((row, i) => (
        <Row key={i} text={row} mark={mark} dim={i === 0 ? 2 : 0} />
      ))}
    </div>
    {exit === undefined ? null : (
      <span style={{marginLeft: 26, padding: '4px 20px', borderRadius: 12, backgroundColor: C.fail, display: 'inline-flex', flex: 'none'}}>
        <T size={40} weight={600} color="#FFF6F2">
          exit {exit}
        </T>
      </span>
    )}
  </div>
);
/** The only dark container: real terminal output, wrapped to the width and never reworded. */
const Term: React.FC<{readonly children: React.ReactNode}> = ({children}) => (
  <div style={{position: 'absolute', left: CANVAS.margin, top: TERM_TOP, width: CANVAS.width - CANVAS.margin * 2, boxSizing: 'border-box', padding: `${PAD.y}px ${PAD.x}px`, borderRadius: 20, backgroundColor: C.term, display: 'grid', gap: 8}}>
    {children}
  </div>
);
const Headline: React.FC<{readonly children: string}> = ({children}) => (
  <div style={at(140)}>
    <T size={72} weight={700}>
      {children}
    </T>
  </div>
);
/** The lines under the terminal: the first in ink, the rest soft. */
const Notes: React.FC<{readonly top: number; readonly children: readonly React.ReactNode[]}> = ({top, children}) => (
  <>
    {children.map((line, i) => (
      <div key={i} style={at(top + i * LINE)}>
        <T size={40} weight={i === 0 ? 600 : 500} color={i === 0 ? C.ink : C.inkSoft}>
          {line}
        </T>
      </div>
    ))}
  </>
);

const A = V020.audit;
export const V020Audit: React.FC = () => (
  <Frame>
    <Headline>Find what your AGENTS.md gets wrong.</Headline>
    <Term>
      <Cmd text={A.cmd} />
      <Out text={A.brokenPath} mark={A.stalePath} />
      <Out text={A.candidate} />
      <Out text={A.deadCheck} />
    </Term>
    <Notes top={750}>
      {[
        `On ${S.audit.repos} public repos it flagged ${S.audit.paths.of} broken paths. All ${S.audit.paths.real} were real.`,
        `It drafted ${S.audit.candidates.of} checks, both faithful. Its filters were tuned on those repos.`,
      ]}
    </Notes>
  </Frame>
);

const H = V020.shell;
export const V020ShellGuard: React.FC = () => (
  <Frame>
    <Headline>No shell route around a denied edit.</Headline>
    <Term>
      <Cmd text={H.workaround} mark={H.workaroundTool} />
      <Cmd text={H.hookCmd} exit={H.hookExit} />
      <Out text={H.held} color={C.termFail} />
    </Term>
    <Notes top={684}>
      {[
        `${S.shell.held} of ${S.shell.routes} rewrite routes in the test corpus were held.`,
        'dowel pins the sha256 of a file when it denies an edit to it.',
        'After each shell command, it checks the files that changed.',
      ]}
    </Notes>
  </Frame>
);

const M = V020.seam;
export const V020PrecompileSeam: React.FC = () => (
  <Frame>
    <Headline>Two lanes, one file. Caught before tsc.</Headline>
    <Term>
      <Cmd text={M.stopCmd} exit={M.stopExit} />
      <Out text={M.collision} color={C.termFail} mark={M.collisionCode} />
      <Out text={M.migrationDup} color={C.termFail} />
    </Term>
    <Notes top={750}>
      {[`The compiler ran ${M.tscRunsAtClash} times. dowel compared the changed files first.`, 'Two worktree lanes, no ownership config, one shared file, one migration number.']}
    </Notes>
  </Frame>
);

const P = S.perf;
const BAR = {left: 700, max: 560, height: 52, top: 352, pitch: 98} as const;
const ms = (value: number): string => `${value} ms`;
const PERF_ROWS: readonly {label: React.ReactNode; value: number; color: string}[] = [
  {label: 'Node alone, doing nothing', value: P.nodeStart, color: GRAY},
  {label: 'PreToolUse hook', value: P.preTool, color: C.pass},
  {label: 'dowel audit on public repos', value: P.audit, color: C.pass},
  {
    label: (
      <>
        Warm Stop,{' '}
        <span style={{color: C.walnutDeep, fontWeight: 700}}>{P.files.toLocaleString('en-US')}-file</span> repo
      </>
    ),
    value: P.stopWarm,
    color: C.pass,
  },
];
const slowest = Math.max(...PERF_ROWS.map((row) => row.value));

export const V020Perf: React.FC = () => (
  <Frame>
    <Headline>Fast enough to run on every tool call.</Headline>
    <div style={at(246)}>
      <T size={40} color={C.inkSoft}>
        Medians from the {V020.version} benchmark run, on one laptop under load.
      </T>
    </div>
    {PERF_ROWS.map((row, i) => {
      const top = BAR.top + i * BAR.pitch;
      return (
        <React.Fragment key={i}>
          <div style={at(top, {height: BAR.height, display: 'flex', alignItems: 'center'})}>
            <T size={44} weight={600}>
              {row.label}
            </T>
          </div>
          <div style={{position: 'absolute', left: BAR.left, top, height: BAR.height, display: 'flex', alignItems: 'center', gap: 22}}>
            <div style={{width: (row.value / slowest) * BAR.max, height: BAR.height, backgroundColor: row.color, borderRadius: '0 6px 6px 0'}} />
            <T size={44} weight={700} color={row.color === GRAY ? C.inkSoft : C.ink}>
              {ms(row.value)}
            </T>
          </div>
        </React.Fragment>
      );
    })}
    <div style={at(776)}>
      <T size={40} color={C.inkSoft}>
        {P.joins.lanes} lanes joined one swarm at the same moment. All {P.joins.lanes} landed in {P.joins.kept} of {P.joins.trials} trials.
      </T>
    </div>
  </Frame>
);
