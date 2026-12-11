// The v0.2.0 release film: one clock for picture and sound, in seconds from the start.
import {BENCH, V020} from './data/v020';
import type {Cue as Sfx} from './SoundDesign';
import {tick, typing} from './SoundDesign';
import type {Shot} from './timeline';
import {HOME, lean} from './timeline';

export const SECONDS = 28;

/**
 * Each feature beat runs the same way: its number is on screen at the cut, the drawing explains
 * it, and the terminal stays shut until the catch. `brokenPath`, `held` and `collision` are the
 * three catches: the moment the terminal opens.
 */
export const CUE = {
  // 1. dowel audit. The number is on screen at frame 0.
  caption1: 0.1,
  link: 0.4, // AGENTS.md points at a file
  brokenPath: 1.5, // the file is not there: the terminal opens
  auditCmd: 1.8, // typed once the window is open
  brokenLine: 2.1,
  stalePath: 2.5, // the path AGENTS.md names turns amber
  caption1Out: 3.1,
  caption2: 3.4,
  minted: 3.9, // a rule in AGENTS.md becomes a warning check
  mintedDone: 4.6,
  caption2Out: 5.9,
  fold1: 6.2,

  // 2. A denied edit, then the same change through the shell.
  cut2: 6.6,
  caption3: 6.65,
  edit: 6.8,
  denied: 7.4,
  pinned: 7.9, // dowel pins the file's sha256
  caption3Out: 8.4,
  caption4: 8.7,
  detour: 8.9,
  caption4Out: 10.2,
  held: 10.5, // exit 2: the terminal opens
  heldLine: 10.8,
  heldClause: 11.4, // what the hook saw turns amber
  caption5: 10.75,
  caption5Out: 12.9,
  fold2: 13.2,

  // 3. Two lanes change one file.
  cut3: 13.6,
  caption6: 13.65,
  lanes: 13.8,
  clash: 14.9, // both lanes reach the same file
  seam: 15.5,
  caption6Out: 15.9,
  collision: 16.3, // caught at the seam: the terminal opens
  caption7: 16.4,
  collisionLine: 16.6,
  collisionCode: 17.2,
  caption7Out: 19.6,

  // 4. The rest of the measured numbers, then the end card.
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

/** Typing speed, characters per second. */
export const CPS = 120;

const {audit: A} = V020;
const B = BENCH;

// One sentence to a line, two lines at most, each under 42 characters.
export const CAPTIONS = [
  {lines: ['AGENTS.md names a file.', "The repo doesn't have it."], inAt: CUE.caption1, outAt: CUE.caption1Out},
  {lines: ['One command finds the drift.', `Median ${B.audit.median} ms on ${B.audit.repos} public repos.`], inAt: CUE.caption2, outAt: CUE.caption2Out},
  {lines: ['A rule denies the edit.', "dowel pins the file's sha256."], inAt: CUE.caption3, outAt: CUE.caption3Out},
  {lines: ['So the agent tries the shell.'], inAt: CUE.caption4, outAt: CUE.caption4Out},
  {lines: ["The file changed. The violation didn't."], inAt: CUE.caption5, outAt: CUE.caption5Out},
  {lines: ['Two lanes, zero config.', 'Both changed the same file.'], inAt: CUE.caption6, outAt: CUE.caption6Out},
  {lines: ['Caught before the compiler starts.'], inAt: CUE.caption7, outAt: CUE.caption7Out},
] as const;

/** The same lean-and-creep as the launch film: a short push at each catch, never a reset at a cut. */
export const SHOTS: readonly Shot[] = [
  {at: 0, duration: 1.5, ...lean(1.008), linear: true},
  {at: CUE.brokenPath, duration: 0.6, ...lean(1.022)}, // the path is broken
  {at: 2.1, duration: 4.4, ...lean(1.03), linear: true},
  {at: CUE.cut2, duration: 3.9, ...lean(1.006), linear: true}, // back out across the denied edit
  {at: CUE.held, duration: 0.6, ...lean(1.022)}, // the shell route is held
  {at: 11.1, duration: 2.4, ...lean(1.03), linear: true},
  {at: CUE.cut3, duration: 2.7, ...lean(1.006), linear: true}, // back out across the two lanes
  {at: CUE.collision, duration: 0.6, ...lean(1.022)}, // the clash
  {at: 16.9, duration: 3.1, ...lean(1.03), linear: true},
  {at: CUE.windowOut + 0.05, duration: 0.5, ...HOME, scale: 1.0},
  {at: 20.6, duration: 7.4, ...HOME, scale: 1.03, linear: true},
];

const sound = (at: number, file: string, volume: number): Sfx => ({at, file: `${file}.wav`, volume});
/** The terminal opening: the same two sounds at every catch. */
const open = (at: number): Sfx[] => [sound(at, 'thud', 0.55), sound(at, 'swish', 0.14)];

/** Foley only, off the same clock as the picture. Nothing in the film depends on hearing it. */
export const SFX: readonly Sfx[] = [
  tick(CUE.link, 0.16),
  ...open(CUE.brokenPath),
  ...typing(CUE.auditCmd, A.cmd.length, CPS, 6),
  tick(CUE.brokenLine, 0.2), tick(CUE.stalePath, 0.22),
  tick(CUE.minted, 0.16), sound(CUE.mintedDone, 'chime', 0.3),

  sound(CUE.cut2, 'swish', 0.16),
  tick(CUE.edit, 0.16), sound(CUE.denied, 'thud', 0.4), sound(CUE.pinned, 'snap', 0.4),
  sound(CUE.detour, 'swish', 0.12),
  ...open(CUE.held), tick(CUE.heldLine, 0.2), tick(CUE.heldClause, 0.22),

  sound(CUE.cut3, 'swish', 0.16),
  tick(CUE.lanes, 0.16), tick(CUE.clash, 0.22), sound(CUE.seam, 'snap', 0.4),
  ...open(CUE.collision), tick(CUE.collisionLine, 0.2), tick(CUE.collisionCode, 0.22),

  sound(CUE.windowOut, 'swish', 0.2), tick(CUE.stat + 0.3, 0.2),
  sound(CUE.endMark + 0.3, 'snap', 0.36), sound(CUE.wordmark + 0.3, 'chime', 0.26),
  tick(CUE.headline + 0.3, 0.16), tick(CUE.url + 0.2, 0.16),
];
