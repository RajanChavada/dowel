// One clock for picture and sound. Every time is in seconds from the start of the film.
import {TMUX} from './theme';

export const BEAT = {open: 0, fail: 2.5, spawn: 5, tries: 7, hero: 8.5, snippet: 12, fix: 16.5, clean: 20.5, stat: 23.5, end: 26.5, total: 30} as const;

export const CUE = {
  // 1. Cause. Both agents' diffs are on screen at frame 0.
  caption1: 0.1,
  done1Data: 0.3,
  done1Api: 0.45,
  mark: 0.8, // `amount` turns amber in both panes
  bracket: 0.9, // and a line joins them
  caption1Out: 2.0,

  // 2. Effect. Smash cut to the merge.
  cut: 2.5,
  caption2: 2.55,
  error1: 2.85,
  exit1: 3.1,
  caption2Out: 4.5,

  // 3. The same task, set up with dowel.
  spawn: 5.0,
  caption3: 5.05,
  spawnData: 5.1,
  spawnApi: 5.6,
  ownsMark: 6.05,
  caption3Out: 6.55,

  // 4. data is already done; api reaches its Stop hook.
  tries: 7.0,
  caption4: 7.05,
  dataDim: 7.05,
  apiStop: 7.4,
  stopCmd: 7.6,
  caption4Out: 8.0,
  pin: 8.16, // the dowel across the divider, 0.3s, as the hook fires

  // 5a. The catch: the api pane takes the whole window.
  zoom: 8.5,
  caption5a: 8.55,
  blocked: 9.0, // exit 2
  block: 9.2, // [dowel] first sentence
  heroError: 9.9, // the compiler error
  caption5aOut: 11.45,

  // 5b. The other agent's code, as dowel printed it. Held for 4.5 seconds.
  snippet: 11.9,
  caption5b: 12.0,
  snippetPulse: 12.5,
  caption5bOut: 16.0,

  // 6. The repair, alone in the pane.
  fixClear: 16.5,
  caption6: 16.55,
  fix: 16.8,
  fixDone: 18.6,
  caption6Out: 20.0,

  // 7. The same merge, now clean.
  cut2: 20.5,
  caption7: 20.55,
  merge2: 20.65,
  clean: 21.3,
  caption7Out: 23.0,

  // 8. Stat card.
  windowOut: 23.3,
  stat: 23.7,
  statSub: 24.1,
  statOut: 26.2,

  // 9. End card.
  endMark: 26.5,
  wordmark: 26.65,
  headline: 27.0,
  subline: 27.3,
  command: 27.6,
  footer: 27.9,
} as const;

/** Typing speeds, characters per second. */
export const CPS = {command: 220, merge: 130, fix: 56} as const;

// ---- Camera --------------------------------------------------------------------------------

export type Shot = {
  readonly at: number;
  readonly duration: number;
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  /** Slow creeps are linear. Everything else is easeOutExpo. */
  readonly linear?: boolean;
};

export const HOME = {x: 960, y: 540} as const;

/**
 * The pose that zooms by `scale` about the middle of the terminal's bottom edge. The window
 * grows up and outwards from that edge, so the caption under it keeps the same gap.
 */
const ANCHOR = {x: TMUX.centre.x, y: TMUX.y + TMUX.height} as const;
export const lean = (scale: number): {x: number; y: number; scale: number} => ({
  x: ANCHOR.x + (HOME.x - ANCHOR.x) / scale,
  y: ANCHOR.y + (HOME.y - ANCHOR.y) / scale,
  scale,
});

/**
 * The type is large enough on its own, so the camera only leans: a short push when something
 * lands, a slow creep otherwise. It never resets at a cut. It eases back out across the quieter
 * beats instead, so the window is steady through every change of content.
 */
export const SHOTS: readonly Shot[] = [
  {at: 0, duration: 2.8, ...lean(1.01), linear: true},
  {at: CUE.error1, duration: 0.6, ...lean(1.022)}, // the merge fails
  {at: 3.45, duration: 1.55, ...lean(1.026), linear: true},
  {at: CUE.spawn, duration: 3.5, ...lean(1.006), linear: true}, // back out across the setup
  {at: CUE.zoom, duration: 3.4, ...lean(1.012), linear: true}, // the catch
  {at: CUE.snippet, duration: 0.7, ...lean(1.024)}, // the other agent's code
  {at: 12.6, duration: 3.9, ...lean(1.03), linear: true},
  {at: CUE.fixClear, duration: 4.0, ...lean(1.008), linear: true}, // back out across the repair
  {at: CUE.cut2, duration: 0.8, ...lean(1.01), linear: true},
  {at: CUE.clean, duration: 0.6, ...lean(1.022)}, // the merge holds
  {at: 21.9, duration: 1.4, ...lean(1.026), linear: true},
  {at: 23.35, duration: 0.5, ...HOME, scale: 1.0},
  {at: 23.9, duration: 6.1, ...HOME, scale: 1.03, linear: true},
];
