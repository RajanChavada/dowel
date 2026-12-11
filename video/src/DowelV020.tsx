import {CameraMotionBlur} from '@remotion/motion-blur';
import React from 'react';
import {AbsoluteFill, Freeze, useCurrentFrame} from 'remotion';
import {Body, PaneHeader} from './beats/Tmux';
import {Camera} from './components/Camera';
import {Captions} from './components/Captions';
import {Card, PassLayer} from './components/Card';
import {DowelPin} from './components/DowelPin';
import {Grain} from './components/Grain';
import {Masked} from './components/Masked';
import {STAGED} from './data/demo';
import {BENCH, V020} from './data/v020';
import {BLUR_SAMPLES, EXPOSURE_CENTRE, SHUTTER_ANGLE} from './DowelLaunch';
import {MONO, SANS, SERIF} from './fonts';
import {expoIn, mix, ramp, useFilmTime, useStepTime} from './motion';
import {SoundDesign} from './SoundDesign';
import type {Badge, Entry} from './terminal/text';
import {diff, mark, shell} from './terminal/text';
import {C, ELEVATION, MARK, TMUX, UNDERFILL} from './theme';
import {CAPTIONS, CPS, CUE, SFX, SHOTS} from './v020-timeline';

/**
 * The v0.2.0 release film: 28 seconds, three features and the measured numbers, in the launch
 * film's window, type, camera and two-pass motion blur.
 *
 *   1. dowel audit           stale AGENTS.md paths, a dead check, a rule written as a warning check
 *   2. shell effect denial   a denied edit redone through the shell is held at PostToolUse
 *   3. pre-compile seam      two zero-config lanes change one file; caught before tsc runs
 *   4. the numbers, then the end card
 *
 * Every command and every line of output is from src/data/captured-v020.json (data/v020.ts).
 * Pills are our annotations of captured exit codes, as in the launch film.
 */
const {audit: A, shell: H, seam: M} = V020;

const fail = (at: number, text: string): Badge => ({at, text, tone: 'fail'});
/** An error line: it cascades in, breaks into even rows and flashes as it lands. */
const error = (at: number, text: string, elided = false): Entry => ({at, stagger: 0.08, balance: true, pulseAt: at, segs: [{text, tone: 'error'}, ...(elided ? [{text: ' \u2026', tone: 'dim'} as const] : [])]});

const AUDIT: Entry[] = [
  shell(CUE.auditCmd, A.cmd, CPS.command),
  {at: CUE.brokenPath, segs: mark(A.brokenPath, A.stalePath, 'bright', CUE.stalePath)},
  {at: CUE.candidate, stagger: 0.08, segs: [{text: A.candidate, tone: 'bright'}]},
  {at: CUE.deadCheck, stagger: 0.08, segs: [{text: A.deadCheck, tone: 'bright'}]},
  shell(CUE.severityCmd, A.severityCmd, CPS.hook),
  {at: CUE.severity, row: 'mark', pulseAt: CUE.severity + 0.25, segs: [{text: A.severity, tone: 'amber'}]},
];

const SHELL: Entry[] = [
  diff(-1, H.added),
  shell(CUE.editHook, H.editCmd, CPS.hook, fail(CUE.editExit, `exit ${H.editExit} \u00b7 denied`)),
  // The message after the CLI's separator is elided, and marked as elided.
  error(CUE.editDenied, H.editDenied, true),
  shell(CUE.workaround, H.workaround, CPS.command),
  shell(CUE.hook, H.hookCmd, CPS.hook, fail(CUE.hookExit, `exit ${H.hookExit} \u00b7 held`)),
  error(CUE.held, H.held),
];

/** One lane's pane: what it changed, then its Stop hook. Both lanes change the same file. */
const lane = (i: number, markAt: number): Entry[] => [shell(-1, M.statusCmd), {at: -1, segs: mark(M.changed[i], M.sharedFile, 'bright', markAt)}];
const LANES: Entry[][] = [0, 1].map((i) => [...lane(i, CUE.sharedMark), shell(CUE.stopCmds + i * 0.12, M.stopCmd, CPS.command)]);
const CLASH: Entry[] = [
  ...lane(0, -1),
  shell(-1, M.stopCmd, undefined, fail(CUE.blocked, `exit ${M.stopExit} \u00b7 blocked`)),
  // The rest of the paragraph is elided, and marked as elided.
  {at: CUE.head, segs: [{text: M.head, tone: 'bright'}, {text: ' \u2026', tone: 'dim'}]},
  {at: CUE.head, segs: []},
  error(CUE.collision, M.collision),
];

const pane: React.CSSProperties = {position: 'absolute', top: 0, height: TMUX.height - TMUX.statusBar, overflow: 'hidden'};

/** Beats 1 to 3 in the launch film's tmux window: same rectangle, same type, same first row. */
const Terminal: React.FC = () => {
  const t = useFilmTime(0);
  const step = useStepTime(0);
  if (t > CUE.windowOut + 0.5) {
    return null;
  }
  const beat = t < CUE.cut2 ? {session: 'shop', window: 'zsh'} : t < CUE.cut3 ? {session: 'auth', window: 'claude'} : {session: 'store', window: 'claude'};
  const top = TMUX.y + ramp(t, CUE.windowOut, 0.45, expoIn) * 1100;
  // Pane zoom, as in tmux: the orders pane grows to the whole window and the refunds pane closes.
  const zoom = ramp(t, CUE.zoom, 0.5);
  const ordersWidth = mix(TMUX.paneWidth, TMUX.width, zoom);

  return (
    <AbsoluteFill>
      <Card elevation={ELEVATION} edge={C.termEdge} underfill={UNDERFILL} style={{position: 'absolute', left: TMUX.x, top, width: TMUX.width, height: TMUX.height, borderRadius: TMUX.radius, backgroundColor: C.term, overflow: 'hidden'}}>
        {t < CUE.cut3 ? (
          <div style={{...pane, left: 0, width: TMUX.width}}>
            {t < CUE.cut2 ? <PaneHeader title={STAGED.shellTitle} /> : <PaneHeader title="Claude Code" agent="api" />}
            <Body t={t} step={step} entries={t < CUE.cut2 ? AUDIT : SHELL} cols={TMUX.cols.full} />
          </div>
        ) : (
          <>
            <div style={{...pane, left: 0, width: ordersWidth}}>
              <PaneHeader title="Claude Code" agent={M.lanes[0].agent} branch={M.lanes[0].branch} />
              {t < CUE.zoom ? <Body t={t} step={step} entries={LANES[0]} cols={TMUX.cols.split} /> : <Body t={t} step={step} entries={CLASH} cols={TMUX.cols.full} />}
            </div>
            {zoom < 1 ? (
              <>
                <div style={{...pane, left: ordersWidth + 2, width: TMUX.paneWidth, opacity: 1 - zoom}}>
                  <PaneHeader title="Claude Code" agent={M.lanes[1].agent} branch={M.lanes[1].branch} />
                  <Body t={t} step={step} entries={LANES[1]} cols={TMUX.cols.split} />
                </div>
                <div style={{...pane, left: ordersWidth, width: 2, backgroundColor: C.termRule}} />
              </>
            ) : null}
          </>
        )}

        {/* tmux status bar, with a note on where the text comes from */}
        <div style={{position: 'absolute', left: 0, right: 0, bottom: 0, height: TMUX.statusBar, boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: `0 ${TMUX.padX}px`, backgroundColor: C.termRaised, borderTop: `1px solid ${C.termRule}`, fontFamily: MONO, fontSize: 22, color: C.termDim, whiteSpace: 'pre'}}>
          <span>
            <span style={{color: C.termPass}}>[{beat.session}]</span> 0:{beat.window}*
          </span>
          <span style={{opacity: 0.8}}>verbatim dowel {V020.version} output</span>
        </div>
      </Card>
    </AbsoluteFill>
  );
};

const row: React.CSSProperties = {position: 'absolute', left: 0, right: 0, display: 'flex', justifyContent: 'center', whiteSpace: 'nowrap'};
const figure: React.CSSProperties = {fontFamily: SANS, fontWeight: 700, fontSize: 190, lineHeight: 1.08, letterSpacing: '-0.035em', fontVariantNumeric: 'lining-nums', color: C.ink};
const label: React.CSSProperties = {fontFamily: SANS, fontSize: 40, fontWeight: 600, lineHeight: 1.2, color: C.inkSoft};

const B = BENCH;
/** The four numbers on the measured card, each read from v020-benchmarks.json. */
const STATS: readonly {label: string; value: string; unit?: string}[][] = [
  [
    {label: `warm Stop on ${B.hooks.files.toLocaleString('en-US')} files`, value: String(B.hooks.stopWarm.median), unit: 'ms'},
    {label: 'shell routes held', value: `${B.shell.held}/${B.shell.routes}`},
  ],
  [
    {label: `${B.joins.lanes}-lane swarm joins kept`, value: `${B.joins.kept}/${B.joins.trials}`},
    {label: 'tests passing', value: String(B.tests)},
  ],
];

/** The two parchment cards: the measured numbers (beat 4) and the end card. */
const Cards: React.FC = () => {
  const t = useFilmTime(0);
  const pin = ramp(t, CUE.endMark, 0.5);
  const url = ramp(t, CUE.url, 0.8);
  return (
    <AbsoluteFill>
      <div style={{...row, top: 184, fontFamily: SANS, fontSize: 54, fontWeight: 600, letterSpacing: '-0.015em', lineHeight: 1.2, color: C.ink}}>
        <Masked t={t} inAt={CUE.stat} outAt={CUE.statOut}>
          {V020.version}, measured
        </Masked>
      </div>
      {STATS.map((stats, r) => (
        <div key={r} style={{...row, top: 306 + r * 310}}>
          {stats.map((stat, c) => {
            const at = CUE.stat + 0.08 + (r * 2 + c) * 0.09;
            return (
              <div key={stat.label} style={{width: 760, display: 'flex', flexDirection: 'column', alignItems: 'center'}}>
                <Masked t={t} inAt={at} outAt={CUE.statOut + r * 0.04} style={label}>
                  {stat.label}
                </Masked>
                <Masked t={t} inAt={at + 0.06} outAt={CUE.statOut + 0.04 + r * 0.04} style={figure}>
                  {stat.value}
                  {stat.unit ? <span style={{fontSize: '0.46em', letterSpacing: '-0.02em', marginLeft: '0.28em'}}>{stat.unit}</span> : null}
                </Masked>
              </div>
            );
          })}
        </div>
      ))}

      {/* End card. The wordmark is the one place the serif is used. */}
      <div style={{...row, top: 196, alignItems: 'center', gap: 40}}>
        <DowelPin width={MARK.width} height={MARK.height} style={{opacity: ramp(t, CUE.endMark, 0.14), translate: `${(1 - pin) * -220}px 22px`}} />
        <Masked t={t} inAt={CUE.wordmark} style={{fontFamily: SERIF, fontSize: 200, lineHeight: 1.04, letterSpacing: '-0.02em', color: C.ink}}>
          dowel
        </Masked>
      </div>
      <div style={{...row, top: 450, fontFamily: SANS, fontWeight: 700, fontSize: 104, lineHeight: 1.14, letterSpacing: '-0.025em', color: C.ink}}>
        <Masked t={t} inAt={CUE.headline}>
          {V020.version}
        </Masked>
      </div>
      <div style={{...row, top: 606, fontFamily: SANS, fontSize: 42, fontWeight: 500, lineHeight: 1.2, color: C.inkSoft}}>
        <Masked t={t} inAt={CUE.subline}>
          Audit your AGENTS.md. Hold shell workarounds. Catch clashes before tsc.
        </Masked>
      </div>
      <div style={{...row, top: 722}}>
        <Card elevation={ELEVATION} edge={C.termEdge} underfill={UNDERFILL} style={{opacity: url, translate: `0 ${(1 - url) * 30}px`, padding: '28px 54px', borderRadius: 22, backgroundColor: C.term, fontFamily: MONO, fontSize: 46, fontWeight: 500, lineHeight: 1.2, color: C.termText, whiteSpace: 'pre'}}>
          rajanchavada.github.io/dowel
        </Card>
      </div>
    </AbsoluteFill>
  );
};

export const DowelV020: React.FC = () => {
  const frame = useCurrentFrame();
  const scene = (
    <Camera shots={SHOTS}>
      <Terminal />
      <Cards />
    </Camera>
  );
  return (
    <AbsoluteFill style={{backgroundColor: C.paper}}>
      <Grain />
      {/* Soft shadows, drawn once at full precision (see components/Card.tsx). */}
      <Freeze frame={frame + EXPOSURE_CENTRE}>
        <PassLayer pass="shadow">{scene}</PassLayer>
      </Freeze>
      <CameraMotionBlur shutterAngle={SHUTTER_ANGLE} samples={BLUR_SAMPLES}>
        <PassLayer pass="content">{scene}</PassLayer>
      </CameraMotionBlur>
      <Captions captions={CAPTIONS} />
      <SoundDesign cues={SFX} />
    </AbsoluteFill>
  );
};
