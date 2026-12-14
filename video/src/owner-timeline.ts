// The v0.1.3 owner film: one clock for picture and sound, in seconds on the film clock (30 s).
// The long cuts run the same clock slower in places (OWNER_LONG); nothing is re-timed.
import {OWNER} from './data/owner';
import type {Look} from './look';
import type {Pace} from './pace';
import {ORIGINAL, stretched} from './pace';
import type {Cue as Sfx} from './SoundDesign';
import {tick, typing} from './SoundDesign';
import {TYPED, VIDEO} from './theme';
import type {Shot} from './timeline';
import {HOME, lean} from './timeline';

export const SECONDS = VIDEO.seconds;

/**
 * Nine beats, A to I. A pane's first line arrives with the pane, each beat's last line lands
 * well before its caption leaves, and the client's error (E) stays whole on screen for 4.5 s.
 */
export const CUE = {
  // A. Two paths, a slash and a hyphen apart. All of it is on screen at frame 0.
  captionA: 0.15,
  captionAOut: 2.6,
  headlineOut: 2.7,

  // B. Each branch on its own. The diffs arrive with the window; the caption once it has settled.
  windowIn: 3.0,
  apiDiff: 3.0,
  clientDiff: 3.05,
  captionB: 3.35,
  apiTsc: 4.0,
  clientTsc: 4.15,
  captionBOut: 5.6,

  // C. Without dowel: Git merges, the same tsc fails
  cutC: 6.0,
  captionC: 6.05,
  merge: 6.05,
  mergeExit: 6.4,
  tsc: 6.8,
  tscError: 7.15,
  missingMark: 7.5, // the name the merge lost turns amber
  captionCOut: 8.6,

  // D. With dowel: each agent owns a path, and both stop at once
  cutD: 9.0,
  captionD: 9.05,
  stop: 9.05,
  owners: 9.1,
  captionDOut: 11.15,

  // E. The catch: only the client is blocked
  cutE: 11.5,
  captionE: 11.55,
  apiPass: 11.55,
  clientBlocked: 11.62,
  routed: 11.9, // the last line of the beat
  verdicts: 12.1,
  routedMark: 12.3,
  captionEOut: 16.1,

  // F. What the api file still exports: the error scrolls up to it
  cutF: 16.5,
  captionF: 16.55,
  peerHead: 16.7,
  peerLine: 16.9,
  survivorMark: 17.3,
  captionFOut: 19.1,

  // G. The client's repair, a demo edit
  cutG: 19.5,
  captionG: 19.55,
  repairDel: 19.55,
  repairAdd: 19.8,
  captionGOut: 22.1,

  // H. A fresh merge and the same compiler
  cutH: 22.5,
  captionH: 22.55,
  freshMerge: 22.55,
  revisions: 22.6,
  freshMergeExit: 23.0,
  freshTsc: 23.4,
  freshTscExit: 23.8,
  captionHOut: 26.1,

  // I. The end card, held to the last frame
  windowOut: 26.3,
  endMark: 26.6,
  wordmark: 26.75,
  version: 27.0,
  headline: 27.3,
} as const;

/** Typing speed, characters per second. */
export const CPS = {command: 220, stop: 110, repair: 56, fresh: 130} as const;

export type OwnerCaption = {
  readonly lines: readonly string[];
  readonly inAt: number;
  readonly outAt: number;
  /** The moving cut sets this caption beside the docked window, in this many lines. */
  readonly side?: readonly string[];
};

// Two lines at most, each under 42 characters.
export const CAPTIONS: readonly OwnerCaption[] = [
  {lines: ['Two agents, two files.', 'A slash and a hyphen apart.'], inAt: CUE.captionA, outAt: CUE.captionAOut},
  {lines: ["Each agent's own typecheck passes."], inAt: CUE.captionB, outAt: CUE.captionBOut},
  {lines: ['Without dowel, Git merges cleanly.', 'Then the same typecheck fails.'], inAt: CUE.captionC, outAt: CUE.captionCOut},
  {lines: ['With dowel, each agent owns a path.', 'Both try to finish at once.'], side: ['With dowel, each agent', 'owns a path.', 'Both try to finish', 'at once.'], inAt: CUE.captionD, outAt: CUE.captionDOut},
  {lines: ['Only the client is blocked.', 'Its file is outside src/api.'], inAt: CUE.captionE, outAt: CUE.captionEOut},
  {lines: [`The error shows what ${OWNER.api.name} still exports.`], inAt: CUE.captionF, outAt: CUE.captionFOut},
  {lines: ['A demo script changes', "only the client's import."], inAt: CUE.captionG, outAt: CUE.captionGOut},
  {lines: ['A fresh merge of both branches.', 'The same typecheck passes.'], inAt: CUE.captionH, outAt: CUE.captionHOut},
];
/** The end card's headline. The typewriter cuts type it. */
export const HEADLINE = 'The client gets its own error';
/** A caption beside the docked window starts once the window is on its way. */
export const SIDE_DELAY = 0.25;

for (const c of CAPTIONS) {
  const long = c.lines.find((line) => line.length >= 42);
  if (c.lines.length > 2 || long !== undefined) throw new Error(`[dowel-owner] caption "${c.lines.join(' ')}" breaks the caption rule: two lines at most, each under 42 characters`);
}

/** How long a caption takes to fade out (components/Typed.tsx). */
const CAPTION_FADE = 0.2;
/** The moving cut docks the window for D only. It opens out once D's caption beside it has faded, and is full width again before E's lines land. */
export const DOCK_AT = {out: CUE.cutD, back: CUE.captionDOut + CAPTION_FADE} as const;
// A caption beside the window is up only while the window is docked, so the window never moves across its words.
for (const c of CAPTIONS.filter((caption) => caption.side)) {
  const [from, to] = [c.inAt + SIDE_DELAY, c.outAt + CAPTION_FADE];
  if (from < DOCK_AT.out || to > DOCK_AT.back) throw new Error(`[dowel-owner] "${c.lines[0]}" is beside the window from ${from} to ${to} s; the window is docked from ${DOCK_AT.out} to ${DOCK_AT.back} s`);
}

/** When a typed caption finishes, on the film clock. */
const typedEnd = (inAt: number, lines: readonly string[]): number => inAt + lines.reduce((s, line) => s + line.length / TYPED.cps, 0) + (lines.length - 1) * TYPED.linePause;
/** When each line of a typed caption starts, on the film clock: one after another, a pause between (components/Typed.tsx). */
const lineStarts = (inAt: number, lines: readonly string[]): number[] => lines.map((_, i) => inAt + lines.slice(0, i).reduce((s, line) => s + line.length / TYPED.cps + TYPED.linePause, 0));

// ---- The long cuts ------------------------------------------------------------------------------

/**
 * 38.5 s, with pace.ts's own stretch map. Each beat holds longer once its last line has landed
 * and its caption, typed or not, is up: a second each, half a second for H. The beats then run
 * 4, 4, 4, 3.5, 6, 4, 4, 4.5 and 4.5 s. Every extra is a whole number of frames.
 */
export const OWNER_LONG = stretched([
  {from: 1.2, to: CUE.captionAOut, extra: 1}, // A
  {from: CUE.clientTsc + 0.35, to: CUE.captionBOut, extra: 1}, // B
  {from: CUE.missingMark + 0.2, to: CUE.captionCOut, extra: 1}, // C
  {from: CUE.captionD + SIDE_DELAY + 1.35, to: CUE.captionDOut, extra: 1}, // D: in the moving cut, four typed lines beside the docked window
  {from: CUE.routedMark + 0.4, to: CUE.captionEOut, extra: 1}, // E
  {from: CUE.survivorMark + 0.4, to: CUE.captionFOut, extra: 1}, // F
  {from: CUE.repairAdd + 1.1, to: CUE.captionGOut, extra: 1}, // G
  {from: CUE.freshTscExit + 0.4, to: CUE.captionHOut, extra: 0.5}, // H
  {from: CUE.headline + 1.0, to: SECONDS, extra: 1}, // I
]);
export const paceFor = (look: Look): Pace => (look.pace === 'long' ? OWNER_LONG : ORIGINAL);

// Every hold starts after the beat's typed caption is complete, so the long cuts never slow the typing.
for (const c of CAPTIONS) {
  const end = Math.max(typedEnd(c.inAt, c.lines), c.side ? typedEnd(c.inAt + SIDE_DELAY, c.side) : 0);
  const hold = OWNER_LONG.toShown(end) - end;
  const before = OWNER_LONG.toShown(c.inAt) - c.inAt;
  if (Math.abs(hold - before) > 1e-9) throw new Error(`[dowel-owner] the long cut stretches "${c.lines[0]}" while it is typed`);
}

/**
 * The client's error is whole on screen from the moment its second row has faded in (Lines:
 * 0.08 s stagger, 0.12 s fade) until the peer detail starts to scroll it up.
 */
const errorWhole = {from: CUE.routed + 0.08 + 0.12, to: CUE.peerHead - 0.04};
for (const [pace, floor] of [[ORIGINAL, 4.5], [OWNER_LONG, 5.5]] as const) {
  const held = pace.toShown(errorWhole.to) - pace.toShown(errorWhole.from);
  if (held < floor) throw new Error(`[dowel-owner] the client's error is whole for ${held.toFixed(2)} s; it needs ${floor} s`);
}

/**
 * The moments the mockup renders as stills (scripts/owner-preview.mjs), on the film clock: the
 * poster, each beat's hold with its caption up, and the moves between beats, among them D's
 * caption halfway through its fade and the window 0.05 s into its way back. The last frame is
 * added per cut.
 */
export const STILLS: Readonly<Record<string, number>> = {
  'a-poster': 0,
  'a-hold': 2.0,
  'b-window-rises': CUE.windowIn + 0.2,
  'b-hold': 5.0,
  'c-hold': 8.2,
  'd-owners-dock': CUE.cutD + 0.25,
  'd-hold': 10.8,
  'd-caption-fades': CUE.captionDOut + CAPTION_FADE / 2,
  'd-window-returns': DOCK_AT.back + 0.05,
  'e-api-folds': CUE.clientBlocked + 0.15,
  'e-hold': 14.0,
  'f-hold': 18.5,
  'g-hold': 21.5,
  'h-hold': 25.5,
  'i-end-card-in': CUE.wordmark + 0.2,
};

// ---- Camera ---------------------------------------------------------------------------------------

/** The launch film's lean-and-creep: a short push when something lands, a slow creep otherwise, back out across each quieter beat. */
export const SHOTS: readonly Shot[] = [
  {at: 0, duration: CUE.windowIn, ...lean(1.008), linear: true},
  {at: CUE.windowIn, duration: CUE.tscError - CUE.windowIn, ...lean(1.004), linear: true},
  {at: CUE.tscError, duration: 0.6, ...lean(1.022)}, // the merged code does not compile
  {at: CUE.tscError + 0.6, duration: CUE.cutD - CUE.tscError - 0.6, ...lean(1.028), linear: true},
  {at: CUE.cutD, duration: CUE.clientBlocked - CUE.cutD, ...lean(1.006), linear: true}, // back out across the setup
  {at: CUE.clientBlocked, duration: 0.6, ...lean(1.022)}, // the client is blocked
  {at: CUE.clientBlocked + 0.6, duration: CUE.cutG - CUE.clientBlocked - 0.6, ...lean(1.034), linear: true},
  {at: CUE.cutG, duration: CUE.freshTscExit - CUE.cutG, ...lean(1.008), linear: true}, // back out across the repair
  {at: CUE.freshTscExit, duration: 0.6, ...lean(1.022)}, // the repaired merge compiles
  {at: CUE.freshTscExit + 0.6, duration: CUE.windowOut - CUE.freshTscExit - 0.6, ...lean(1.028), linear: true},
  {at: CUE.windowOut + 0.05, duration: 0.5, ...HOME, scale: 1.0},
  {at: CUE.windowOut + 0.6, duration: SECONDS - CUE.windowOut - 0.6, ...HOME, scale: 1.03, linear: true},
];

// ---- Sound ------------------------------------------------------------------------------------------

const {without: W, dowel: D, repair: R} = OWNER;
const sound = (at: number, file: string, volume: number): Sfx => ({at, file: `${file}.wav`, volume});

/** Foley by beat, off the same clock as the picture. Nothing in the film depends on hearing it. */
export const sfxFor = (look: Look): Sfx[] => [
  // A, B
  sound(CUE.headlineOut, 'swish', 0.14),
  sound(CUE.windowIn, 'thud', 0.4), tick(CUE.apiDiff, 0.18), tick(CUE.clientDiff, 0.18),
  tick(CUE.apiTsc, 0.2), tick(CUE.clientTsc, 0.2),
  // C
  sound(CUE.cutC, 'swish', 0.16),
  ...typing(CUE.merge, W.merge.cmd.length, CPS.command, 6), tick(CUE.mergeExit, 0.2),
  ...typing(CUE.tsc, W.tsc.cmd.length, CPS.command, 6), sound(CUE.tscError, 'thud', 0.5), tick(CUE.missingMark, 0.22),
  // D
  sound(CUE.cutD, 'swish', 0.16), tick(CUE.owners, 0.18),
  ...typing(CUE.stop, D.stopCmd.length, CPS.stop, 4),
  // E, F
  tick(CUE.apiPass, 0.2), sound(CUE.clientBlocked, 'thud', 0.55), sound(CUE.clientBlocked, 'swish', 0.14),
  tick(CUE.routed, 0.2), sound(CUE.verdicts, 'snap', 0.34), tick(CUE.routedMark, 0.22),
  tick(CUE.peerHead, 0.2), tick(CUE.peerLine, 0.2), tick(CUE.survivorMark, 0.22),
  // G
  sound(CUE.cutG, 'swish', 0.16), tick(CUE.repairDel, 0.18),
  ...typing(CUE.repairAdd, R.diff[1].length, CPS.repair, 3),
  // H
  sound(CUE.cutH, 'swish', 0.16), tick(CUE.revisions, 0.16),
  ...typing(CUE.freshMerge, R.merge.cmd.length, CPS.fresh, 7), tick(CUE.freshMergeExit, 0.2),
  ...typing(CUE.freshTsc, R.tsc.cmd.length, CPS.fresh, 7), sound(CUE.freshTscExit, 'chime', 0.38),
  // I
  sound(CUE.windowOut, 'swish', 0.2),
  sound(CUE.endMark + 0.3, 'snap', 0.36), sound(CUE.wordmark + 0.3, 'chime', 0.26), tick(CUE.headline + 0.3, 0.16),
  // The typewriter cuts: quiet keys under each caption and the headline, from the start of each line as it is typed.
  ...(look.captions === 'typewriter'
    ? [...CAPTIONS.map((c) => (look.layout === 'moving' && c.side ? {at: c.inAt + SIDE_DELAY, lines: c.side} : {at: c.inAt, lines: c.lines})), {at: CUE.headline, lines: [HEADLINE]}]
        .flatMap((c) => lineStarts(c.at, c.lines).flatMap((start, i) => typing(start, c.lines[i].length, TYPED.cps, 5)))
        .map((cue) => ({...cue, volume: cue.volume * 0.36}))
    : []),
  // The moving cut: D's swish carries the window as it docks, and a softer one as it opens out again.
  ...(look.layout === 'moving' ? [sound(DOCK_AT.back, 'swish', 0.14)] : []),
];
