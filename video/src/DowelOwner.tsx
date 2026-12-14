import {CameraMotionBlur} from '@remotion/motion-blur';
import React from 'react';
import {AbsoluteFill, Freeze, useCurrentFrame, useVideoConfig} from 'remotion';
import {Camera} from './components/Camera';
import {Card, PassLayer} from './components/Card';
import {DowelPin} from './components/DowelPin';
import {Grain} from './components/Grain';
import {Typed} from './components/Typed';
import {OWNER, PATHS, RULES, verbatim} from './data/owner';
import {BLUR_SAMPLES, EXPOSURE_CENTRE, SHUTTER_ANGLE} from './DowelLaunch';
import {MONO, SANS, SERIF} from './fonts';
import type {Look} from './look';
import {LookContext, useLook} from './look';
import {expoIn, mix, ramp, useFilmTime, useStepTime} from './motion';
import {Paths, pathsWidth, Verdict} from './owner-paths';
import {CAPTIONS, CPS, CUE, DOCK_AT, HEADLINE, paceFor, sfxFor, SHOTS, SIDE_DELAY} from './owner-timeline';
import {TERMS} from './social/rules';
import {SoundDesign} from './SoundDesign';
import {Lines} from './terminal/Lines';
import type {Entry} from './terminal/text';
import {diff, mark, shell, wrap} from './terminal/text';
import {C, CAPTION, ELEVATION, MARK, TMUX, TYPED, UNDERFILL, VIDEO} from './theme';

/**
 * The v0.1.3 retrospective: who repairs a broken import. Two agents, api (owns src/api) and
 * client (owns src/api-client.ts). api drops an export, client imports it.
 *
 *   A  the two paths, a slash and a hyphen apart (the poster: all of it is up at frame 0)
 *   B  each branch typechecks on its own
 *   C  without dowel, Git merges cleanly and the same tsc fails
 *   D  with dowel, each agent owns a path, and both stop at once
 *   E  only the client is blocked, with the error in its own file
 *   F  the error carries what the api file still exports
 *   G  the client repairs its own import (a demo edit)
 *   H  a fresh merge of both branches passes the same tsc
 *   I  dowel v0.1.3, the client gets its own error
 *
 * Every terminal line, path, name and exit code is read from src/data/captured-owner.json (a
 * real run of dowel v0.1.3, git and tsc; see data/owner.ts). Pills, pane titles and the drawing
 * are our annotations of that capture, as in the launch film.
 *
 * One clock drives everything (owner-timeline.ts). The long cuts run it slower in places: the
 * whole scene is rendered at the film-clock frame, so the shared components read this film's
 * clock without knowing about its pace.
 */
const {without: W, dowel: D, repair: R, api: API, client: CLIENT} = OWNER;

// ---- The terminal: stacked panes, three rows of text at most ----------------------------------

/**
 * The launch film's window: same width, same bottom edge (the camera leans about it). The title
 * bars are taller than the launch film's, so a pane's name and its exit code read at 360px wide.
 */
const TERM = {x: TMUX.x, width: TMUX.width, bottom: TMUX.y + TMUX.height, header: 84, title: 52, pill: 50, size: 56, lh: 78, padX: TMUX.padX, top: 16, foot: 22} as const;
// JetBrains Mono advances 0.6em, so columns are exact.
const COLS = Math.floor((TERM.width - TERM.padX * 2) / (TERM.size * 0.6) + 1e-6);
/** The moving cut: for D the window docks right, wide enough for the Stop and the agents' names. */
const DOCK = (() => {
  const cols = 22;
  const width = Math.ceil(cols * TERM.size * 0.6) + TERM.padX * 2;
  return {cols, width, x: TERM.x + TERM.width - width, gap: 60};
})();

/** One label per pill: which command, and the exit code it returned. */
type Pill = {readonly at: number; readonly text: string; readonly tone: 'pass' | 'fail'};
const exitPill = (at: number, code: number | null, what = ''): Pill => ({at, text: `${what}exit ${String(code)}`, tone: code === 0 ? 'pass' : 'fail'});

type Pane = {
  readonly title: string;
  readonly note?: string;
  /** Our annotations of captured exit codes, in the title bar. */
  readonly pills?: readonly Pill[];
  /** How many rows of text the pane shows, from each time on. */
  readonly rows: readonly (readonly [at: number, rows: number])[];
  readonly entries: readonly Entry[];
};
type Stage = {readonly at: number; readonly panes: readonly Pane[]};

/** An error line: it cascades in, breaks into even rows and flashes as it lands. `token` is boxed in amber. */
const error = (at: number, text: string, token: string, markAt: number): Entry => ({at, stagger: 0.08, balance: true, pulseAt: at, segs: mark(text, token, 'error', markAt)});
const missing = `'${D.missing}'`;
/** An agent's pane in the swarm: its Stop, and the exit code that Stop returned. The drawing above names what each owns. */
const stopPane = (who: 'api' | 'client', rows: Pane['rows'], after: readonly Entry[] = []): Pane => ({
  title: OWNER[who].name,
  pills: [who === 'api' ? exitPill(CUE.apiPass, D.exit.api) : exitPill(CUE.clientBlocked, D.exit.client)],
  rows,
  entries: [shell(CUE.stop, D.stopCmd, CPS.stop), ...after],
});

const STAGES: readonly Stage[] = [
  {
    at: CUE.windowIn, // B
    panes: [
      {title: API.name, pills: [exitPill(CUE.apiTsc, W.ownTsc.api, 'tsc ')], rows: [[CUE.windowIn, W.apiDiff.length]], entries: W.apiDiff.map((line, i) => diff(CUE.apiDiff + i * 0.08, line))},
      {title: CLIENT.name, pills: [exitPill(CUE.clientTsc, W.ownTsc.client, 'tsc ')], rows: [[CUE.windowIn, W.clientDiff.length]], entries: W.clientDiff.map((line, i) => diff(CUE.clientDiff + i * 0.08, line))},
    ],
  },
  {
    at: CUE.cutC,
    panes: [
      {
        title: TERMS.without,
        pills: [exitPill(CUE.mergeExit, W.merge.exit, 'git merge '), exitPill(CUE.tscError, W.tsc.exit, 'tsc ')],
        rows: [[CUE.cutC, 3]],
        entries: [shell(CUE.merge, W.merge.cmd, CPS.command), shell(CUE.tsc, W.tsc.cmd, CPS.command), error(CUE.tscError, W.tsc.error, missing, CUE.missingMark)],
      },
    ],
  },
  {
    at: CUE.cutD, // D and E: the api pane folds to its title bar when the client is blocked
    panes: [stopPane('api', [[CUE.cutD, 1], [CUE.clientBlocked, 0]]), stopPane('client', [[CUE.cutD, 1], [CUE.clientBlocked, 3]], [error(CUE.routed, D.error, missing, CUE.routedMark)])],
  },
  {
    // F: the client's error scrolls up to what dowel attached under it. Its amber mark is dropped
    // here, so no edge of it shows once the line has scrolled out of the pane.
    at: CUE.cutF,
    panes: [
      stopPane('api', [[CUE.cutF, 0]]),
      stopPane('client', [[CUE.cutF, 3]], [
        {at: CUE.routed, stagger: 0.08, balance: true, pulseAt: CUE.routed, segs: [{text: D.error, tone: 'error'}]},
        {at: CUE.peerHead, stagger: 0.08, segs: [{text: D.peerHead, tone: 'bright'}]},
        {at: CUE.peerLine, segs: mark(D.peerLine, D.survivor, 'bright', CUE.survivorMark)},
      ]),
    ],
  },
  {
    at: CUE.cutG,
    panes: [{title: CLIENT.name, note: 'demo edit', rows: [[CUE.cutG, R.diff.length]], entries: [diff(CUE.repairDel, R.diff[0]), diff(CUE.repairAdd, R.diff[1], CPS.repair)]}],
  },
  {
    at: CUE.cutH,
    panes: [
      {
        title: 'fresh checkout',
        pills: [exitPill(CUE.freshMergeExit, R.merge.exit, 'git merge '), exitPill(CUE.freshTscExit, R.tsc.exit, 'tsc ')],
        rows: [[CUE.cutH, 2]],
        entries: [shell(CUE.freshMerge, R.merge.cmd, CPS.fresh), shell(CUE.freshTsc, R.tsc.cmd, CPS.fresh)],
      },
    ],
  },
];

const rowsAt = (pane: Pane, t: number): {from: number; to: number; at: number} => {
  let found = {from: pane.rows[0][1], to: pane.rows[0][1], at: pane.rows[0][0]};
  for (const [at, rows] of pane.rows) {
    if (t >= at) found = {from: found.to, to: rows, at};
  }
  return found;
};
/** Rows, eased between counts. */
const rowsShown = (pane: Pane, t: number): number => {
  const r = rowsAt(pane, t);
  return mix(r.from, r.to, ramp(t, r.at, 0.35));
};
const bodyHeight = (rows: number): number => rows * TERM.lh + Math.min(1, rows) * (TERM.top + TERM.foot);
const stageHeight = (stage: Stage, t: number): number => stage.panes.reduce((h, pane) => h + TERM.header + bodyHeight(rowsShown(pane, t)), 0);
const stageAt = (t: number): number => STAGES.reduce((found, stage, i) => (t >= stage.at ? i : found), 0);

// The proof rule, checked before a frame renders: every line word for word from the capture, the
// type at the film floor, and three rows of text on screen at most, all panes together.
const textOf = (entry: Entry): string => entry.segs.filter((seg) => seg.tone !== 'accent').map((seg) => seg.text).join('');
if (TERM.size < RULES.proof.film) throw new Error(`[dowel-owner] terminal type is ${TERM.size}px; the film floor is ${RULES.proof.film}px`);
for (const stage of STAGES) {
  for (const at of stage.panes.flatMap((pane) => pane.rows.map(([from]) => from))) {
    const rows = stage.panes.reduce((n, pane) => n + rowsAt(pane, at).to, 0);
    if (rows > RULES.proof.rows) throw new Error(`[dowel-owner] ${rows} rows of terminal at ${at}s; a beat shows ${RULES.proof.rows} at most`);
  }
  for (const pane of stage.panes) {
    for (const entry of pane.entries) {
      verbatim(textOf(entry));
      if (wrap(entry.segs, COLS, entry.balance).length > RULES.proof.rows) throw new Error(`[dowel-owner] "${textOf(entry)}" needs more than ${RULES.proof.rows} rows`);
    }
  }
}
// What the docked window shows has to fit its width.
for (const pane of STAGES[stageAt(CUE.cutD)].panes) {
  for (const entry of pane.entries.filter((e) => e.at < DOCK_AT.back)) {
    if (wrap(entry.segs, DOCK.cols).length > 1) throw new Error(`[dowel-owner] "${textOf(entry)}" does not fit the docked window`);
  }
}

const TitlePill: React.FC<{readonly pill: Pill; readonly t: number}> = ({pill, t}) => {
  const show = ramp(t, pill.at, 0.22);
  return (
    <span style={{padding: '3px 20px', borderRadius: 12, backgroundColor: pill.tone === 'fail' ? C.fail : C.pass, color: pill.tone === 'fail' ? '#FFF6F2' : '#F2FFF6', fontSize: TERM.pill, fontWeight: 600, lineHeight: 1.2, opacity: Math.min(1, show * 4), scale: String(mix(1.12, 1, show)), transformOrigin: '100% 50%'}}>
      {pill.text}
    </span>
  );
};

const Terminal: React.FC = () => {
  const t = useFilmTime(0);
  const step = useStepTime(0);
  const look = useLook();
  if (t < CUE.windowIn - 0.1 || t > CUE.windowOut + 0.6) {
    return null;
  }
  const i = stageAt(t);
  const stage = STAGES[i];
  // The window arrives at its full height, so no line is shown cut through while it grows.
  const before = stageHeight(STAGES[Math.max(0, i - 1)], stage.at);
  const height = mix(before, stageHeight(stage, t), ramp(t, stage.at, 0.4));
  const docked = look.layout === 'moving' ? ramp(t, DOCK_AT.out, 0.5) * (1 - ramp(t, DOCK_AT.back, 0.5)) : 0;
  const left = mix(TERM.x, DOCK.x, docked);
  const width = mix(TERM.width, DOCK.width, docked);
  // A short fade and a 40px rise, so the window never crosses the caption below it.
  const enter = ramp(t, CUE.windowIn, 0.35);
  const rise = (1 - enter) * 40 + ramp(t, CUE.windowOut, 0.45, expoIn) * 1100;
  let y = 0;
  return (
    <AbsoluteFill>
      <Card elevation={ELEVATION} edge={C.termEdge} underfill={UNDERFILL} style={{position: 'absolute', left, top: TERM.bottom - height + rise, width, height, borderRadius: TMUX.radius, backgroundColor: C.term, overflow: 'hidden', opacity: enter}}>
        {stage.panes.map((pane, p) => {
          const rows = rowsShown(pane, t);
          const top = y;
          y += TERM.header + bodyHeight(rows);
          return (
            <div key={`${i}-${p}`} style={{position: 'absolute', left: 0, top, width: TERM.width, height: TERM.header + bodyHeight(rows), overflow: 'hidden'}}>
              <div style={{height: TERM.header, width, boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: `0 ${TERM.padX}px`, backgroundColor: C.termRaised, borderTop: p === 0 ? undefined : `1px solid ${C.termRule}`, borderBottom: `1px solid ${C.termRule}`, fontFamily: SANS, fontSize: TERM.title, color: C.termDim, whiteSpace: 'nowrap'}}>
                <span>
                  <span style={{color: C.termText, fontWeight: 600}}>{pane.title}</span>
                  {pane.note ? ` \u00b7 ${pane.note}` : null}
                </span>
                <span style={{display: 'flex', alignItems: 'center', gap: 16}}>
                  {(pane.pills ?? []).map((pill) => (
                    <TitlePill key={pill.text} pill={pill} t={t} />
                  ))}
                </span>
              </div>
              {/* A pane folding to its title bar fades its text out before the fold reaches the letters (below 0.72 rows). */}
              <div style={{position: 'absolute', left: 0, top: TERM.header + TERM.top, width: TERM.width, fontFamily: MONO, color: C.termText, opacity: Math.min(1, Math.max(0, (rows - 0.75) * 4))}}>
                <Lines t={t} step={step} entries={pane.entries} cols={COLS} size={TERM.size} lh={TERM.lh} padX={TERM.padX} visibleRows={Math.max(1, Math.ceil(rows - 1e-6))} />
              </div>
            </div>
          );
        })}
      </Card>
    </AbsoluteFill>
  );
};

// ---- The drawing: the two paths, their owners, and what each Stop did ---------------------------

/** Above the tallest window, centred in the paper. Only the paths until D; then the owners and verdicts beside them. */
const BOARD = {size: 68, ownerSize: 50, pitch: 118, gap: 60, ownerWidth: 400, statusWidth: 440, status: 50, top: 100} as const;
const PATHS_WIDTH = pathsWidth(PATHS, BOARD.size);
const BOARD_WIDTH = PATHS_WIDTH + BOARD.gap + BOARD.ownerWidth + BOARD.gap + BOARD.statusWidth;
const tallest = Math.max(...STAGES.flatMap((stage) => stage.panes.flatMap((pane) => pane.rows.map(([at]) => stageHeight(stage, at + 1)))));
if (BOARD.top + BOARD.pitch + BOARD.size * 1.4 > TERM.bottom - tallest - 24) throw new Error('[dowel-owner] the drawing runs into the terminal');

const errors = (n: number): string => `${n} ${n === 1 ? 'error' : 'errors'}`;
const Revision: React.FC<{readonly rev: string; readonly label: string}> = ({rev, label}) => (
  <span style={{display: 'inline-flex', alignItems: 'baseline', gap: 18, whiteSpace: 'nowrap'}}>
    <span style={{fontFamily: MONO, fontSize: BOARD.status, fontWeight: 500, color: C.ink}}>{rev}</span>
    <span style={{fontFamily: SANS, fontSize: BOARD.status, fontWeight: 600, color: C.inkSoft}}>{label}</span>
  </span>
);

const Board: React.FC = () => {
  const t = useFilmTime(0);
  if (t > CUE.windowOut + 0.6) {
    return null;
  }
  const spread = ramp(t, CUE.cutD, 0.45);
  const left = mix((VIDEO.width - PATHS_WIDTH) / 2, (VIDEO.width - BOARD_WIDTH) / 2, spread);
  const verdicts = ramp(t, CUE.verdicts, 0.3) * (1 - ramp(t, CUE.cutG - 0.1, 0.25, expoIn));
  const revisions = ramp(t, CUE.revisions, 0.3);
  const leave = ramp(t, CUE.windowOut - 0.05, 0.4, expoIn);
  const status = [
    verdicts > 0 ? <Verdict text={errors(D.errors.api)} tone={D.errors.api === 0 ? 'pass' : 'caught'} size={BOARD.status} style={{opacity: verdicts}} /> : revisions > 0 ? <span style={{opacity: revisions}}><Revision rev={R.revisions.api} label="unchanged" /></span> : null,
    verdicts > 0 ? <Verdict text={errors(D.errors.client)} tone={D.errors.client === 0 ? 'pass' : 'caught'} size={BOARD.status} style={{opacity: verdicts, scale: String(mix(1.15, 1, verdicts))}} /> : revisions > 0 ? <span style={{opacity: revisions}}><Revision rev={R.revisions.client} label="repaired" /></span> : null,
  ];
  return (
    <div style={{position: 'absolute', left, top: BOARD.top, opacity: 1 - leave, translate: `0 ${-leave * 80}px`}}>
      <Paths rows={PATHS} size={BOARD.size} ownerSize={BOARD.ownerSize} pitch={BOARD.pitch} gap={BOARD.gap} ownerWidth={BOARD.ownerWidth} owners={ramp(t, CUE.owners, 0.6)} status={status} />
    </div>
  );
};

// ---- Whole lines of type ------------------------------------------------------------------------

const linear = (n: number): number => n;
const FADE = 0.2;
/** A whole line that fades in and out. Unlike the shared mask, no frame shows it cut through its letters. */
const Fade: React.FC<{readonly t: number; readonly inAt: number; readonly outAt?: number; readonly style?: React.CSSProperties; readonly children: React.ReactNode}> = ({t, inAt, outAt, style, children}) => {
  const opacity = ramp(t, inAt, FADE, linear) * (outAt === undefined ? 1 : 1 - ramp(t, outAt, FADE, linear));
  return opacity <= 0 ? null : <div style={{whiteSpace: 'nowrap', ...style, opacity}}>{children}</div>;
};

// ---- A: the question, under the paths, until the window rises ----------------------------------

const Question: React.FC = () => {
  const t = useFilmTime(0);
  return (
    <Fade t={t} inAt={-1} outAt={CUE.headlineOut} style={{position: 'absolute', left: 0, right: 0, top: 560, textAlign: 'center', fontFamily: SANS, fontWeight: 700, fontSize: 96, lineHeight: 1.14, letterSpacing: '-0.025em', color: C.ink}}>
      Who owns <span style={{fontFamily: MONO, fontWeight: 600, fontSize: '0.92em', letterSpacing: 0}}>{CLIENT.owns}</span>?
    </Fade>
  );
};

// ---- I: the end card, held to the last frame -----------------------------------------------------

const row: React.CSSProperties = {position: 'absolute', left: 0, right: 0, display: 'flex', justifyContent: 'center', whiteSpace: 'nowrap'};
const END = {headline: 84, typed: 76} as const;

const End: React.FC = () => {
  const t = useFilmTime(0);
  const look = useLook();
  if (t < CUE.endMark - 0.1) {
    return null;
  }
  const pin = ramp(t, CUE.endMark, 0.5);
  return (
    <AbsoluteFill>
      {/* The wordmark is the one place the serif is used. */}
      <div style={{...row, top: 206, alignItems: 'center', gap: 40}}>
        <DowelPin width={MARK.width} height={MARK.height} style={{opacity: ramp(t, CUE.endMark, 0.14), translate: `${(1 - pin) * -220}px 22px`}} />
        <Fade t={t} inAt={CUE.wordmark} style={{fontFamily: SERIF, fontSize: 200, lineHeight: 1.04, letterSpacing: '-0.02em', color: C.ink}}>
          dowel
        </Fade>
      </div>
      <Fade t={t} inAt={CUE.version} style={{...row, top: 452, fontFamily: SANS, fontWeight: 700, fontSize: 104, lineHeight: 1.14, letterSpacing: '-0.025em', color: C.ink}}>
        {OWNER.version}
      </Fade>
      {look.captions === 'typewriter' ? (
        <Typed t={t} lines={[HEADLINE]} inAt={CUE.headline} size={END.typed} lineHeight={1.2} align="center" style={{position: 'absolute', left: 0, right: 0, top: 640}} />
      ) : (
        <Fade t={t} inAt={CUE.headline} style={{...row, top: 632, fontFamily: SANS, fontWeight: 700, fontSize: END.headline, lineHeight: 1.14, letterSpacing: '-0.025em', color: C.ink}}>
          {HEADLINE}
        </Fade>
      )}
    </AbsoluteFill>
  );
};

// ---- Captions ----------------------------------------------------------------------------------------

// The gap is measured to the top of the capitals, as in components/Captions.tsx.
const CAPTION_TOP = TERM.bottom + CAPTION.gap - CAPTION.size * CAPTION.capInset;
const BELOW_TOP = TERM.bottom + CAPTION.gap - TYPED.below.size * TYPED.below.capInset;
const SIDE_WIDTH = DOCK.x - DOCK.gap - TERM.x;
for (const c of CAPTIONS) {
  const wide = (c.side ?? []).find((line) => line.length * TYPED.side.size * 0.6 > SIDE_WIDTH);
  if (wide !== undefined) throw new Error(`[dowel-owner] "${wide}" is wider than the column beside the docked window`);
}

/**
 * Sans cuts: the launch film's caption type and place, each line fading in whole. Typewriter cuts
 * type them; the moving cut sets D's beside the docked window.
 */
const OwnerCaptions: React.FC = () => {
  const look = useLook();
  const t = useFilmTime(0);
  if (look.captions === 'sans') {
    return (
      <>
        {CAPTIONS.flatMap((c) =>
          c.lines.map((line, i) => (
            <Fade key={`${c.inAt}-${i}`} t={t} inAt={c.inAt + i * 0.07} outAt={c.outAt + i * 0.035} style={{position: 'absolute', left: 0, right: 0, top: CAPTION_TOP + i * CAPTION.size * CAPTION.lineHeight, textAlign: 'center', fontFamily: SANS, fontWeight: 700, fontSize: CAPTION.size, lineHeight: CAPTION.lineHeight, letterSpacing: CAPTION.tracking, color: C.ink}}>
              {line}
            </Fade>
          )),
        )}
      </>
    );
  }
  const middle = TERM.bottom - stageHeight(STAGES[stageAt(CUE.cutD)], CUE.cutD) / 2;
  return (
    <>
      {CAPTIONS.map((c) => {
        if (look.layout === 'moving' && c.side) {
          const {size, lineHeight} = TYPED.side;
          return <Typed key={c.inAt} t={t} lines={c.side} inAt={c.inAt + SIDE_DELAY} outAt={c.outAt} size={size} lineHeight={lineHeight} align="left" style={{position: 'absolute', left: TERM.x, top: middle - (c.side.length * size * lineHeight) / 2}} />;
        }
        return <Typed key={c.inAt} t={t} lines={c.lines} inAt={c.inAt} outAt={c.outAt} size={TYPED.below.size} lineHeight={TYPED.below.lineHeight} align="center" style={{position: 'absolute', left: 0, right: 0, top: BELOW_TOP}} />;
      })}
    </>
  );
};

// ---- The film ------------------------------------------------------------------------------------------

/** Rendered at the film-clock frame: two passes, as the launch film does (see components/Card.tsx). */
const Scene: React.FC = () => {
  const frame = useCurrentFrame();
  const scene = (
    <Camera shots={SHOTS}>
      <Board />
      <Question />
      <Terminal />
      <End />
    </Camera>
  );
  return (
    <>
      <Freeze frame={frame + EXPOSURE_CENTRE}>
        <PassLayer pass="shadow">{scene}</PassLayer>
      </Freeze>
      <CameraMotionBlur shutterAngle={SHUTTER_ANGLE} samples={BLUR_SAMPLES}>
        <PassLayer pass="content">{scene}</PassLayer>
      </CameraMotionBlur>
      <OwnerCaptions />
    </>
  );
};

export type OwnerProps = {
  readonly look: Look;
  /** Frames the mockup renders as stills (owner-index.tsx). The film itself does not read them. */
  readonly stills?: Readonly<Record<string, number>>;
};

export const DowelOwner: React.FC<OwnerProps> = ({look}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const pace = paceFor(look);
  return (
    <AbsoluteFill style={{backgroundColor: C.paper}}>
      <Grain />
      {/* The look without its pace: inside, the film clock is the clock. */}
      <LookContext.Provider value={{captions: look.captions, layout: look.layout}}>
        <Freeze frame={pace.toFilm(frame / fps) * fps}>
          <Scene />
        </Freeze>
      </LookContext.Provider>
      <SoundDesign cues={sfxFor(look).map((cue) => ({...cue, at: pace.toShown(cue.at)}))} />
    </AbsoluteFill>
  );
};
