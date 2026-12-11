import {CameraMotionBlur} from '@remotion/motion-blur';
import React from 'react';
import {AbsoluteFill, Freeze, useCurrentFrame} from 'remotion';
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
import {Lines} from './terminal/Lines';
import type {Entry} from './terminal/text';
import {mark, shell} from './terminal/text';
import {C, ELEVATION, MARK, TMUX, UNDERFILL, VIDEO} from './theme';
import {AuditGuide, GUIDE, SeamGuide, ShellGuide} from './v020-guides';
import {checkHero, proofRows, RULES} from './v020-rules';
import {CAPTIONS, CPS, CUE, SFX, SHOTS} from './v020-timeline';

/**
 * The v0.2.0 release film: 28 seconds, three features and the measured numbers, with the launch
 * film's type, camera and two-pass motion blur.
 *
 * Each feature is one beat, and every beat reads in the same order:
 *   1. its number, on screen at the cut (the first is there at frame 0)
 *   2. a drawing of the mechanism (src/v020-guides.tsx), with the terminal shut to its title bar
 *   3. at the catch, and not before, the terminal opens on the lines dowel printed
 *
 *   dowel audit           3/3    AGENTS.md names a file that is not in the repo
 *   shell effect denial   24/24  a denied edit redone through the shell is held
 *   pre-compile seam      0      two lanes change one file, caught before tsc runs
 *
 * Then the rest of the measured numbers and the end card. Every terminal line is from
 * src/data/captured-v020.json and every number from v020-benchmarks.json (data/v020.ts). Pills
 * are our annotations of captured exit codes, as in the launch film.
 */
const {audit: A, shell: H, seam: M} = V020;
const B = BENCH;

/** An error line: it cascades in, breaks into even rows and flashes as it lands. `token` is boxed in amber. */
const error = (at: number, text: string, token: string, markAt: number): Entry => ({at, stagger: 0.08, balance: true, pulseAt: at, segs: mark(text, token, 'error', markAt)});

type Beat = {
  /** The cut: the number is on screen from here. */
  readonly at: number;
  /** The catch: the terminal opens here. */
  readonly impact: number;
  /** The terminal shuts again ahead of the next cut. The last beat's leaves with the window. */
  readonly fold?: number;
  readonly figure: string;
  readonly label: string;
  readonly guide: (t: number, width: number) => React.ReactNode;
  /** The terminal's title bar: where the lines were printed, and the captured exit code if the hook blocked. */
  readonly title: string;
  readonly agent?: string;
  readonly pill?: string;
  /** What dowel printed at the catch: three rows at most (RULES.proof). */
  readonly proof: readonly Entry[];
};

const BEATS: readonly Beat[] = [
  {
    at: 0,
    impact: CUE.brokenPath,
    fold: CUE.fold1,
    figure: `${B.audit.paths.real}/${B.audit.paths.of}`,
    label: 'flagged paths really broken',
    guide: (t, width) => <AuditGuide width={width} source={A.source} path={A.stalePath} check={A.checkId} link={ramp(t, CUE.link, 0.7)} broken={ramp(t, CUE.brokenPath, 0.3)} minted={ramp(t, CUE.minted, CUE.mintedDone - CUE.minted + 0.2)} />,
    title: STAGED.shellTitle,
    proof: [shell(CUE.auditCmd, A.cmd, CPS), {at: CUE.brokenLine, segs: mark(A.brokenPath, A.stalePath, 'bright', CUE.stalePath)}],
  },
  {
    at: CUE.cut2,
    impact: CUE.held,
    fold: CUE.fold2,
    figure: `${B.shell.held}/${B.shell.routes}`,
    label: 'shell routes held',
    guide: (t, width) => (
      <ShellGuide width={width} tool={H.deniedTool} file={H.file} exit={H.hookExit} edit={ramp(t, CUE.edit, 0.5)} denied={ramp(t, CUE.denied, 0.3)} pinned={ramp(t, CUE.pinned, 0.4)} detour={ramp(t, CUE.detour, CUE.held - CUE.detour, (n) => n)} held={ramp(t, CUE.held, 0.3)} />
    ),
    title: 'Claude Code',
    agent: 'api',
    pill: `exit ${H.hookExit} \u00b7 held`,
    proof: [error(CUE.heldLine, H.held, H.heldClause, CUE.heldClause)],
  },
  {
    at: CUE.cut3,
    impact: CUE.collision,
    figure: String(M.tscRunsAtClash),
    label: `${M.compiler} runs before the catch`,
    guide: (t, width) => (
      <SeamGuide width={width} lanes={[M.lanes[0].agent, M.lanes[1].agent]} file={M.sharedFile} compiler={M.compiler} runs={M.tscRunsAtClash} exit={M.stopExit} meet={ramp(t, CUE.lanes, 0.9)} clash={ramp(t, CUE.clash, 0.3)} seam={ramp(t, CUE.seam, 0.4)} caught={ramp(t, CUE.collision, 0.3)} />
    ),
    title: 'Claude Code',
    agent: M.lanes[0].agent,
    pill: `exit ${M.stopExit} \u00b7 blocked`,
    proof: [error(CUE.collisionLine, M.collision, M.collisionCode, CUE.collisionCode)],
  },
];
const beatAt = (t: number): number => BEATS.reduce((found, beat, i) => (t >= beat.at ? i : found), 0);

// ---- The terminal: a title bar until the catch, then the proof ----------------------------------

/** The launch film's window: same width, same bottom edge (the camera leans about it), same title bar. */
const TERM = {x: TMUX.x, width: TMUX.width, bottom: TMUX.y + TMUX.height, header: TMUX.header, shut: 620, size: 56, lh: 78, padX: TMUX.padX, top: 16, foot: 22} as const;
// JetBrains Mono advances 0.6em, so columns are exact.
const COLS = Math.floor((TERM.width - TERM.padX * 2) / (TERM.size * 0.6) + 1e-6);
/** Rows each beat's proof takes. A beat that prints more than three, or a line not in the capture, fails here. */
const ROWS = BEATS.map(
  (beat) =>
    proofRows(
      beat.proof.map((entry) => entry.segs.filter((seg) => seg.tone !== 'accent').map((seg) => seg.text).join('')),
      COLS,
      TERM.size,
      RULES.proof.film,
    ).flat().length,
);
const bodyHeight = (rows: number): number => TERM.top + rows * TERM.lh + TERM.foot;
/** How far open the terminal is, 0 to 1. It is open before the first line lands (0.3 s after the catch). */
const opened = (beat: Beat, t: number): number => ramp(t, beat.impact, 0.4) * (beat.fold === undefined ? 1 : 1 - ramp(t, beat.fold, 0.3, expoIn));

const Terminal: React.FC = () => {
  const t = useFilmTime(0);
  const step = useStepTime(0);
  if (t > CUE.windowOut + 0.5) {
    return null;
  }
  const i = beatAt(t);
  const beat = BEATS[i];
  const open = opened(beat, t);
  const width = mix(TERM.shut, TERM.width, open);
  const left = (VIDEO.width - width) / 2;
  const height = TERM.header + open * bodyHeight(ROWS[i]);
  const top = TERM.bottom - height + ramp(t, CUE.windowOut, 0.45, expoIn) * 1100;
  const pill = ramp(t, beat.impact + 0.1, 0.22);

  return (
    <AbsoluteFill>
      <Card elevation={ELEVATION} edge={C.termEdge} underfill={UNDERFILL} style={{position: 'absolute', left, top, width, height, borderRadius: TMUX.radius, backgroundColor: C.term, overflow: 'hidden'}}>
        <div style={{height: TERM.header, boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: `0 ${TERM.padX}px`, backgroundColor: C.termRaised, borderBottom: `1px solid ${C.termRule}`, fontFamily: SANS, fontSize: 34, color: C.termDim, whiteSpace: 'nowrap'}}>
          <span>
            {beat.title}
            {beat.agent ? (
              <>
                {' \u00b7 '}
                <span style={{color: C.termText, fontWeight: 600}}>{beat.agent}</span>
              </>
            ) : null}
          </span>
          <span style={{display: 'flex', alignItems: 'center', gap: 28, opacity: Math.min(1, open * 2)}}>
            <span style={{fontFamily: MONO, fontSize: 24, opacity: 0.8}}>verbatim dowel {V020.version} output</span>
            {beat.pill ? <span style={{padding: '3px 18px', borderRadius: 10, backgroundColor: C.fail, color: '#FFF6F2', fontSize: 32, fontWeight: 600, opacity: Math.min(1, pill * 4), scale: String(mix(1.12, 1, pill)), transformOrigin: '100% 50%'}}>{beat.pill}</span> : null}
          </span>
        </div>
        {/* The lines stand still on the paper. The window opens over them. */}
        <div style={{position: 'absolute', left: TERM.x - left, top: TERM.header + TERM.top, width: TERM.width, fontFamily: MONO, color: C.termText}}>
          <Lines t={t} step={step} entries={beat.proof} cols={COLS} size={TERM.size} lh={TERM.lh} padX={TERM.padX} visibleRows={RULES.proof.rows} />
        </div>
      </Card>
    </AbsoluteFill>
  );
};

// ---- The lead: the number, what it counts, and the drawing ---------------------------------------

/**
 * Laid out at its opening size and scaled down as one piece when the terminal opens, so the
 * number is 320px alone and 240px beside the proof. It stays centred in the paper above the
 * terminal throughout.
 */
const GUIDE_WIDTH = 800;
const LEAD = {width: TMUX.width, height: (GUIDE_WIDTH * GUIDE.height) / GUIDE.width, column: 900, guide: GUIDE_WIDTH, figure: checkHero(RULES.filmHero.max, RULES.filmHero.min), label: 60, small: RULES.filmHero.min / RULES.filmHero.max, top: 40, gap: 36} as const;

const Lead: React.FC = () => {
  const t = useFilmTime(0);
  if (t > CUE.windowOut + 0.5) {
    return null;
  }
  const i = beatAt(t);
  const beat = BEATS[i];
  const open = opened(beat, t);
  const scale = mix(1, LEAD.small, open);
  const termTop = TERM.bottom - TERM.header - open * bodyHeight(ROWS[i]);
  const top = LEAD.top + (termTop - LEAD.gap - LEAD.top - LEAD.height * scale) / 2;
  const settle = ramp(t, beat.at, 0.6);
  const leave = ramp(t, CUE.windowOut - 0.05, 0.4, expoIn);
  return (
    <div style={{position: 'absolute', left: (VIDEO.width - LEAD.width * scale) / 2, top, width: LEAD.width, height: LEAD.height, display: 'flex', alignItems: 'center', justifyContent: 'space-between', transformOrigin: '0 0', scale: String(scale), opacity: 1 - leave, translate: `0 ${-leave * 80}px`}}>
      <div style={{width: LEAD.column, display: 'flex', flexDirection: 'column', alignItems: 'center', whiteSpace: 'nowrap'}}>
        <div style={{fontFamily: SANS, fontWeight: 700, fontSize: LEAD.figure, lineHeight: 0.92, letterSpacing: '-0.04em', fontVariantNumeric: 'lining-nums', color: C.ink, scale: String(mix(1.06, 1, settle))}}>{beat.figure}</div>
        <div style={{marginTop: 14, fontFamily: SANS, fontWeight: 700, fontSize: LEAD.label, lineHeight: 1.2, letterSpacing: '-0.02em', color: C.ink}}>{beat.label}</div>
      </div>
      {beat.guide(t, LEAD.guide)}
    </div>
  );
};

// ---- The measured numbers and the end card -------------------------------------------------------

const row: React.CSSProperties = {position: 'absolute', left: 0, right: 0, display: 'flex', justifyContent: 'center', whiteSpace: 'nowrap'};
const figure: React.CSSProperties = {fontFamily: SANS, fontWeight: 700, fontSize: 210, lineHeight: 1.08, letterSpacing: '-0.035em', fontVariantNumeric: 'lining-nums', color: C.ink};
const label: React.CSSProperties = {fontFamily: SANS, fontSize: 40, fontWeight: 600, lineHeight: 1.2, color: C.inkSoft};

/** The measured numbers the three beats did not lead with, each read from v020-benchmarks.json. */
const STATS: readonly {label: string; value: string; unit?: string}[] = [
  {label: `warm Stop on ${B.hooks.files.toLocaleString('en-US')} files`, value: String(B.hooks.stopWarm.median), unit: 'ms'},
  {label: `${B.joins.lanes}-lane swarm joins kept`, value: `${B.joins.kept}/${B.joins.trials}`},
  {label: 'tests passing', value: String(B.tests)},
];

const Cards: React.FC = () => {
  const t = useFilmTime(0);
  const pin = ramp(t, CUE.endMark, 0.5);
  const url = ramp(t, CUE.url, 0.8);
  return (
    <AbsoluteFill>
      <div style={{...row, top: 250, fontFamily: SANS, fontSize: 54, fontWeight: 600, letterSpacing: '-0.015em', lineHeight: 1.2, color: C.ink}}>
        <Masked t={t} inAt={CUE.stat} outAt={CUE.statOut}>
          {V020.version}, measured
        </Masked>
      </div>
      <div style={{...row, top: 400}}>
        {STATS.map((stat, i) => {
          const at = CUE.stat + 0.08 + i * 0.09;
          return (
            <div key={stat.label} style={{width: 590, display: 'flex', flexDirection: 'column', alignItems: 'center'}}>
              <Masked t={t} inAt={at} outAt={CUE.statOut + i * 0.04} style={label}>
                {stat.label}
              </Masked>
              <Masked t={t} inAt={at + 0.06} outAt={CUE.statOut + 0.04 + i * 0.04} style={figure}>
                {stat.value}
                {stat.unit ? <span style={{fontSize: '0.46em', letterSpacing: '-0.02em', marginLeft: '0.2em'}}>{stat.unit}</span> : null}
              </Masked>
            </div>
          );
        })}
      </div>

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
      <Lead />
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
