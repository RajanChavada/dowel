import React from 'react';
import {AbsoluteFill} from 'remotion';
import {Card} from '../components/Card';
import {DowelPin} from '../components/DowelPin';
import {COPY, DEMO, STAGED} from '../data/demo';
import {MONO, SANS} from '../fonts';
import {useLook} from '../look';
import {expoIn, mix, ramp, useFilmTime, useStepTime} from '../motion';
import {Lines} from '../terminal/Lines';
import type {Entry, Seg} from '../terminal/text';
import {diff, mark, shell, status, tool} from '../terminal/text';
import {C, DOCK, ELEVATION, TMUX, UNDERFILL} from '../theme';
import {CPS, CUE} from '../timeline';

const W = DEMO.without;
const D = DEMO.dowel;
// The one name that does not match: what data removed and api still reads.
const OLD_FIELD = /^-\s*([A-Za-z_$][\w$]*)/.exec(W.dataDel)?.[1] ?? 'amount';

// ---- What the terminal prints, and when ---------------------------------------------------------
// Commands, diff lines, compiler errors and the [dowel] block are verbatim from the capture.
// Step labels are staged (STAGED in data/demo.ts). Pills are our annotations of exit codes.

const markedDiff = (line: string, at: number): Entry => {
  const sign = line.startsWith('+') ? 'add' : 'del';
  return {at: -1, row: sign, segs: mark(line, OLD_FIELD, sign, at)};
};
/** A compiler error. Both merges and the Stop hook print the same one, so all three break at the same word. */
const error = (at: number, text: string): Entry => ({at, stagger: 0.08, balance: true, pulseAt: at, segs: [{text, tone: 'error'}]});

/** 1. Cause: two agents, each done, each with a passing typecheck. */
const OPEN_DATA: Entry[] = [markedDiff(W.dataDel, CUE.mark), diff(-1, W.dataAdd), status(CUE.done1Data, STAGED.done)];
const OPEN_API: Entry[] = [markedDiff(W.apiAdd, CUE.mark), status(CUE.done1Api, STAGED.done)];

/** 2. Effect: the merge. */
const FAIL: Entry[] = [shell(-1, W.mergeCmd), error(CUE.error1, W.mergeError), {at: CUE.exit1, segs: [], badge: {at: CUE.exit1, text: `exit ${W.mergeExit}`, tone: 'fail'}}];

/** 3. Setup. Each command is typed as it was run, on its two lines. `--owns <dir>` is the part to notice. */
const spawn = (at: number, cmd: string): Entry[] => {
  let start = at;
  return cmd.split('\n').map((line, i): Entry => {
    const flag = /--owns \S+/.exec(line)?.[0];
    const segs: Seg[] = flag ? mark(line, flag, 'bright', CUE.ownsMark) : [{text: line, tone: 'bright'}];
    const entry: Entry = {at: start, typed: CPS.command, segs: i === 0 ? [{text: '$ ', tone: 'accent'}, ...segs] : segs};
    start += (line.length + 2) / CPS.command;
    return entry;
  });
};
const SPAWN: Entry[] = [...spawn(CUE.spawnData, D.spawnData), {at: CUE.spawnApi, segs: []}, ...spawn(CUE.spawnApi, D.spawnApi)];

/** 4. data has finished; api reaches its Stop hook. */
const TRY_DATA: Entry[] = [diff(-1, D.dataDel), diff(-1, D.dataAdd), status(-1, STAGED.stopPassed)];
const TRY_API: Entry[] = [diff(-1, D.apiAdd), tool(CUE.apiStop, STAGED.stopLabel), shell(CUE.stopCmd, D.stopCmd, CPS.command)];

/**
 * 5. The catch: exit 2, dowel's first sentence, the compiler error, then the other agent's code
 * as dowel printed it. The snippet's arrival scrolls the pane, as a terminal does.
 */
const B = D.block;
const HERO: Entry[] = [
  diff(-1, D.apiAdd),
  tool(-1, STAGED.stopLabel),
  shell(-1, D.stopCmd, undefined, {at: CUE.blocked, text: `exit ${D.stopApiExit} · blocked`, tone: 'fail'}),
  // The rest of the paragraph is elided, and marked as elided.
  {at: CUE.block, stagger: 0.08, segs: [{text: B.firstSentence, tone: 'bright'}, ...(B.elided ? [{text: ' …', tone: 'dim'} as Seg] : [])]},
  {at: CUE.block, segs: []},
  error(CUE.heroError, B.error),
  {at: CUE.snippet, stagger: 0.07, segs: [{text: B.snippetHead, tone: 'bright'}]},
  {at: CUE.snippet + 0.16, segs: [{text: B.snippetHit, tone: 'amber'}], row: 'mark', pulseAt: CUE.snippetPulse},
];

/** 6. The repair, alone in the pane. */
const FIX: Entry[] = [tool(CUE.fix, STAGED.apiFixTool), diff(CUE.fix + 0.25, D.fixDel), diff(CUE.fix + 0.55, D.fixAdd, CPS.fix), status(CUE.fixDone, STAGED.stopPassed)];

/** 7. The same merge, clean. tsc prints nothing on success, so the pill reports its exit code. */
const CLEAN: Entry[] = [
  shell(CUE.merge2, D.mergeCmd, CPS.merge),
  {at: CUE.clean, segs: [], badge: {at: CUE.clean, text: `${D.mergeErrors} errors · exit ${D.mergeExit}`, tone: 'pass', check: true}},
];

// ---- Chrome -------------------------------------------------------------------------------------

type HeaderProps = {
  readonly title: string;
  /** The agent's name, set in brighter type after the title. */
  readonly agent?: string;
  /** Shown once the pane has the whole window: 0 hidden, 1 shown. */
  readonly owns?: {readonly dir: string; readonly show: number};
  readonly branch?: string;
};

/** Every pane has the same title bar, so the first row of text is always in the same place. */
export const PaneHeader: React.FC<HeaderProps> = ({title, agent, owns, branch}) => (
  <div style={{height: TMUX.header, boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: `0 ${TMUX.padX}px`, backgroundColor: C.termRaised, borderBottom: `1px solid ${C.termRule}`, fontFamily: SANS, fontSize: 34, color: C.termDim, whiteSpace: 'nowrap', overflow: 'hidden'}}>
    <span>
      {title}
      {agent ? (
        <>
          {' · '}
          <span style={{color: C.termText, fontWeight: 600}}>{agent}</span>
        </>
      ) : null}
      {owns && owns.show > 0 ? <span style={{opacity: owns.show}}>{` · owns ${owns.dir}`}</span> : null}
    </span>
    {branch ? <span style={{padding: '4px 16px', borderRadius: 9, fontSize: 30, fontWeight: 600, color: C.walnutLight, backgroundColor: 'rgba(220, 135, 103, 0.16)'}}>branch: {branch}</span> : null}
  </div>
);

export const Body: React.FC<{readonly t: number; readonly step: number; readonly entries: readonly Entry[]; readonly cols: number; readonly opacity?: number}> = ({t, step, entries, cols, opacity = 1}) => (
  <div style={{position: 'absolute', left: 0, right: 0, top: TMUX.header + TMUX.top, fontFamily: MONO, color: C.termText, opacity}}>
    <Lines t={t} step={step} entries={entries} cols={cols} size={TMUX.size} lh={TMUX.lh} padX={TMUX.padX} visibleRows={TMUX.rows} />
  </div>
);

type Phase = 'open' | 'fail' | 'spawn' | 'tries' | 'hero' | 'fix' | 'clean';

// ---- Where the window stands -------------------------------------------------------------------

type Rect = {readonly x: number; readonly width: number};
const FULL: Rect = {x: TMUX.x, width: TMUX.width};
const between = (a: Rect, b: Rect, p: number): Rect => ({x: mix(a.x, b.x, p), width: mix(a.width, b.width, p)});
/** The slide from the repair to the clean merge starts just ahead of the content change, so the window has landed when typing begins. */
const SLIDE = CUE.cut2 - 0.12;

/**
 * The moving cut only. The window docks right for the failed merge (a cut, like its content),
 * opens to full width for the setup and the catch, docks left for the repair, and slides back
 * to the right for the clean merge, where the failed one stood. Its top and height never change.
 */
const windowAt = (t: number): Rect => {
  if (t < CUE.cut) return FULL;
  if (t < CUE.spawn) return DOCK.merge;
  if (t < CUE.fixClear) return between(DOCK.merge, FULL, ramp(t, CUE.spawn, 0.6));
  if (t < SLIDE) return between(FULL, DOCK.fix, ramp(t, CUE.fixClear, 0.6));
  return between(DOCK.fix, DOCK.merge, ramp(t, SLIDE, 0.5));
};

/**
 * Beats 1 to 7: one tmux window that never moves or resizes. Two panes for the two agents, one
 * full-width pane for the merges and the setup, and the api pane zoomed to the whole window for
 * the catch and the repair. Text always starts at the same point under the title bar.
 */
export const Tmux: React.FC = () => {
  const t = useFilmTime(0);
  const step = useStepTime(0);
  const moving = useLook().layout === 'moving';
  if (t > CUE.windowOut + 0.5) {
    return null;
  }

  const phase: Phase = t < CUE.cut ? 'open' : t < CUE.spawn ? 'fail' : t < CUE.tries ? 'spawn' : t < CUE.zoom ? 'tries' : t < CUE.fixClear ? 'hero' : t < CUE.cut2 ? 'fix' : 'clean';
  const top = TMUX.y + ramp(t, CUE.windowOut, 0.45, expoIn) * 1100;
  const area = TMUX.height - TMUX.statusBar;
  // In the original cut the window is one rectangle throughout.
  const win = moving ? windowAt(t) : FULL;
  const cols = {merge: moving ? DOCK.merge.cols : TMUX.cols.full, fix: moving ? DOCK.fix.cols : TMUX.cols.full};

  // Pane zoom, as in tmux: api's pane grows to the whole window and data's closes.
  const zoom = phase === 'hero' ? ramp(t, CUE.zoom, 0.5) : phase === 'fix' ? 1 : 0;
  const apiLeft = (TMUX.paneWidth + 2) * (1 - zoom);
  const flash = ramp(t, CUE.pin, 0.08) * (1 - ramp(t, CUE.pin + 0.22, 0.1));
  const split = phase === 'open' || phase === 'tries' || phase === 'hero' || phase === 'fix';
  const dataDim = phase === 'open' ? 1 : mix(1, 0.45, ramp(t, CUE.dataDim, 0.4));
  const branch = phase === 'open' ? W.branches : D.branches;

  // 1. The amber bracket from data's `amount` to api's `amount`, run through the gap under the title bars.
  const tokenX = (line: string, paneLeft: number): number => paneLeft + TMUX.padX + (line.lastIndexOf(OLD_FIELD) + OLD_FIELD.length / 2) * TMUX.cell;
  const bracket = {x1: tokenX(W.dataDel, 0), x2: tokenX(W.apiAdd, TMUX.paneWidth + 2), run: TMUX.header + 9, foot: TMUX.header + TMUX.top + 6};
  const bracketLength = bracket.x2 - bracket.x1 + (bracket.foot - bracket.run) * 2;
  const bracketDrawn = ramp(t, CUE.bracket, 0.5);

  // 6. The catch clears and the repair starts from the same first row.
  const heroOut = phase === 'fix' ? ramp(t, CUE.fixClear, 0.22) : 0;

  return (
    <AbsoluteFill>
      <Card elevation={ELEVATION} edge={C.termEdge} underfill={UNDERFILL} style={{position: 'absolute', left: win.x, top, width: win.width, height: TMUX.height, borderRadius: TMUX.radius, backgroundColor: C.term, overflow: 'hidden'}}>
        {/* One full-width pane: the two merges and the setup share a layout */}
        {!split ? (
          <div style={{position: 'absolute', left: 0, top: 0, width: win.width, height: area, overflow: 'hidden'}}>
            <PaneHeader title={STAGED.shellTitle} />
            <Body t={t} step={step} entries={phase === 'fail' ? FAIL : phase === 'spawn' ? SPAWN : CLEAN} cols={phase === 'spawn' ? TMUX.cols.full : cols.merge} />
          </div>
        ) : null}

        {split ? (
          <>
            {/* data */}
            {zoom < 1 ? (
              <div style={{position: 'absolute', left: 0, top: 0, width: TMUX.paneWidth * (1 - zoom), height: area, overflow: 'hidden', opacity: dataDim * (1 - zoom)}}>
                <div style={{position: 'absolute', left: 0, top: 0, width: TMUX.paneWidth, height: area}}>
                  <PaneHeader title="Claude Code" agent="data" branch={branch.data} />
                  <Body t={t} step={step} entries={phase === 'open' ? OPEN_DATA : TRY_DATA} cols={TMUX.cols.split} />
                </div>
              </div>
            ) : null}

            {/* api */}
            <div style={{position: 'absolute', left: apiLeft, top: 0, width: win.width - apiLeft, height: area, overflow: 'hidden'}}>
              <PaneHeader title="Claude Code" agent="api" owns={{dir: D.owns.api, show: ramp(zoom, 0.6, 0.4)}} branch={branch.api} />
              {phase === 'open' || phase === 'tries' ? <Body t={t} step={step} entries={phase === 'open' ? OPEN_API : TRY_API} cols={TMUX.cols.split} /> : null}
              {phase === 'hero' || (phase === 'fix' && heroOut < 1) ? <Body t={t} step={step} entries={HERO} cols={TMUX.cols.full} opacity={1 - heroOut} /> : null}
              {phase === 'fix' ? <Body t={t} step={step} entries={FIX} cols={cols.fix} /> : null}
            </div>

            {/* the divider between the panes */}
            {zoom < 1 ? <div style={{position: 'absolute', left: apiLeft - 2, top: 0, width: 2, height: area, backgroundColor: flash > 0 ? C.walnutLight : C.termRule}} /> : null}

            {phase === 'open' ? (
              <svg width={TMUX.width} height={area} style={{position: 'absolute', left: 0, top: 0, overflow: 'visible'}}>
                <path
                  d={`M ${bracket.x1} ${bracket.foot} V ${bracket.run} H ${bracket.x2} V ${bracket.foot}`}
                  fill="none"
                  stroke={C.amber}
                  strokeWidth={5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={bracketLength}
                  strokeDashoffset={bracketLength * (1 - bracketDrawn)}
                  opacity={bracketDrawn > 0 ? 1 : 0}
                />
              </svg>
            ) : null}
          </>
        ) : null}

        {/* tmux status bar, with a note on where the text comes from */}
        <div style={{position: 'absolute', left: 0, right: 0, bottom: 0, height: TMUX.statusBar, boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: `0 ${TMUX.padX}px`, backgroundColor: C.termRaised, borderTop: `1px solid ${C.termRule}`, fontFamily: MONO, fontSize: 22, color: C.termDim, whiteSpace: 'pre'}}>
          <span>
            <span style={{color: C.termPass}}>[refunds]</span> 0:claude*
          </span>
          <span style={{opacity: 0.8}}>{COPY.note}</span>
        </div>
      </Card>

      {/* The dowel is only an accent here: 0.3s across the divider as the Stop hook fires, before the pane zooms. */}
      {flash > 0 ? (
        <DowelPin width={240} height={30} style={{position: 'absolute', left: TMUX.x + TMUX.paneWidth + 1 - 120, top: top + TMUX.header + TMUX.top + 3.5 * TMUX.lh - 15, opacity: flash, scale: `${mix(0.7, 1, flash)} 1`}} />
      ) : null}
    </AbsoluteFill>
  );
};
