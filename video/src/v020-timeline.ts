// The v0.2.0 release film: one clock for picture and sound, in seconds from the start.
import {BENCH, V020} from './data/v020';
import type {Cue as Sfx} from './SoundDesign';
import {tick, typing} from './SoundDesign';
import type {Shot} from './timeline';
import {HOME, lean} from './timeline';

export const SECONDS = 28;

export const CUE = {
  // 1. dowel audit: the findings, then the rule it wrote as a warning check.
  caption1: 0.1,
  auditCmd: 0.5,
  brokenPath: 1.2,
  stalePath: 1.65, // the path AGENTS.md names turns amber
  candidate: 2.1,
  deadCheck: 2.7,
  caption1Out: 3.4,
  caption2: 3.6,
  severityCmd: 3.9,
  severity: 4.7,
  caption2Out: 6.1,

  // 2. A denied edit, then the same change through the shell.
  cut2: 6.6,
  caption3: 6.65,
  editHook: 6.9,
  editExit: 7.2,
  editDenied: 7.4,
  caption3Out: 8.4,
  caption4: 8.7,
  workaround: 8.9,
  caption4Out: 10.3,
  hook: 10.5,
  caption5: 10.75,
  hookExit: 10.8,
  held: 11.0,
  caption5Out: 13.1,

  // 3. Two lanes change one file. The orders pane takes the whole window for the catch.
  cut3: 13.6,
  caption6: 13.65,
  sharedMark: 14.1,
  stopCmds: 15.0,
  caption6Out: 15.5,
  zoom: 15.9,
  caption7: 15.95,
  blocked: 16.3,
  head: 16.5,
  collision: 17.0,
  caption7Out: 19.6,

  // 4. The measured numbers, then the end card.
  windowOut: 20.0,
  stat: 20.4,
  // The numbers take 0.6 s to leave. The end card starts after the last one is gone.
  statOut: 23.7,
  endMark: 24.4,
  wordmark: 24.55,
  headline: 24.9,
  subline: 25.2,
  url: 25.5,
} as const;

/** Typing speeds, characters per second. */
export const CPS = {command: 60, hook: 120} as const;

const {audit: A, shell: H, seam: M} = V020;
const B = BENCH;

// One sentence to a line, two lines at most, each under 42 characters.
export const CAPTIONS = [
  {lines: ['AGENTS.md says one thing.', 'The repo says another.'], inAt: CUE.caption1, outAt: CUE.caption1Out},
  {lines: ['One command finds the drift.', `Median ${B.audit.median} ms on ${B.audit.repos} public repos.`], inAt: CUE.caption2, outAt: CUE.caption2Out},
  {lines: ['A rule denies the edit.', "dowel pins the file's sha256."], inAt: CUE.caption3, outAt: CUE.caption3Out},
  {lines: ['So the agent tries the shell.'], inAt: CUE.caption4, outAt: CUE.caption4Out},
  {lines: ["The file changed. The violation didn't.", `Held: ${B.shell.held} of ${B.shell.routes} shell routes.`], inAt: CUE.caption5, outAt: CUE.caption5Out},
  {lines: ['Two lanes, zero config.', 'Both changed the same file.'], inAt: CUE.caption6, outAt: CUE.caption6Out},
  {lines: ['Caught before tsc even starts.', `The compiler ran ${M.tscRunsAtClash} times.`], inAt: CUE.caption7, outAt: CUE.caption7Out},
] as const;

/** The same lean-and-creep as the launch film: a short push when something lands, never a reset at a cut. */
export const SHOTS: readonly Shot[] = [
  {at: 0, duration: 3.4, ...lean(1.012), linear: true},
  {at: 3.4, duration: 3.2, ...lean(1.024), linear: true},
  {at: CUE.cut2, duration: 4.2, ...lean(1.006), linear: true}, // back out across the denied edit
  {at: CUE.hookExit, duration: 0.6, ...lean(1.022)}, // the shell route is held
  {at: 11.4, duration: 2.2, ...lean(1.028), linear: true},
  {at: CUE.cut3, duration: 2.3, ...lean(1.006), linear: true}, // back out across the two lanes
  {at: CUE.zoom, duration: 0.4, ...lean(1.01), linear: true},
  {at: CUE.blocked, duration: 0.6, ...lean(1.022)}, // the clash
  {at: 16.9, duration: 3.1, ...lean(1.03), linear: true},
  {at: CUE.windowOut + 0.05, duration: 0.5, ...HOME, scale: 1.0},
  {at: 20.6, duration: 7.4, ...HOME, scale: 1.03, linear: true},
];

const sound = (at: number, file: string, volume: number): Sfx => ({at, file: `${file}.wav`, volume});

/** Foley only, off the same clock as the picture. Nothing in the film depends on hearing it. */
export const SFX: readonly Sfx[] = [
  ...typing(CUE.auditCmd, A.cmd.length, CPS.command),
  tick(CUE.brokenPath, 0.2), tick(CUE.stalePath, 0.22), tick(CUE.candidate), tick(CUE.deadCheck),
  ...typing(CUE.severityCmd, A.severityCmd.length, CPS.hook, 6),
  sound(CUE.severity, 'chime', 0.3),

  sound(CUE.cut2, 'swish', 0.16),
  ...typing(CUE.editHook, H.editCmd.length, CPS.hook, 6),
  sound(CUE.editExit, 'thud', 0.5), tick(CUE.editDenied, 0.2),
  ...typing(CUE.workaround, H.workaround.length, CPS.command),
  ...typing(CUE.hook, H.hookCmd.length, CPS.hook, 6),
  sound(CUE.hookExit, 'thud', 0.6), tick(CUE.held, 0.2),

  sound(CUE.cut3, 'swish', 0.16), tick(CUE.sharedMark, 0.22),
  ...typing(CUE.stopCmds, M.stopCmd.length, CPS.command),
  sound(CUE.zoom, 'swish', 0.14),
  sound(CUE.blocked, 'thud', 0.6), tick(CUE.head, 0.16), tick(CUE.collision, 0.2),

  sound(CUE.windowOut, 'swish', 0.2), tick(CUE.stat + 0.3, 0.2),
  sound(CUE.endMark + 0.3, 'snap', 0.36), sound(CUE.wordmark + 0.3, 'chime', 0.26),
  tick(CUE.headline + 0.3, 0.16), tick(CUE.url + 0.2, 0.16),
];
