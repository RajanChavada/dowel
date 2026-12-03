/** Editorial palette. Light paper, one accent, one pass colour, one fail colour. */
export const C = {
  paper: '#F5F4ED',
  paperLift: '#FBFAF6',
  ink: '#191918',
  inkSoft: '#5E5D59',
  inkFaint: '#9A988F',
  rule: '#DDDACD',
  walnut: '#C96442',
  walnutLight: '#DC8767',
  walnutDeep: '#9C4A2D',
  pass: '#15803D',
  fail: '#DC2626',
  amber: '#F2B84B', // the one thing to look at: the name that does not match

  // Inside the terminal only.
  term: '#111317',
  termRaised: '#181B21',
  termEdge: 'rgba(255, 255, 255, 0.09)',
  termRule: 'rgba(255, 255, 255, 0.10)',
  termText: '#E9E6DC',
  termDim: '#8F8C82',
  termPass: '#5BC98C',
  termFail: '#F47272',
  diffAdd: '#8FD3A6',
  diffDel: '#F2A096',
} as const;

export const VIDEO = {width: 1920, height: 1080, fps: 60, seconds: 30} as const;

/** Soft layered elevation for a dark card on paper. */
export const ELEVATION = [
  '0 1px 2px rgba(25, 25, 24, 0.16)',
  '0 6px 14px rgba(25, 25, 24, 0.12)',
  '0 22px 44px rgba(25, 25, 24, 0.14)',
  '0 48px 96px rgba(25, 25, 24, 0.12)',
].join(', ');
/** Drawn under a dark card in the shadow pass. Roughly the shadow's own density at the card edge. */
export const UNDERFILL = 'rgba(25, 25, 24, 0.24)';

/**
 * The caption sits directly under the terminal, where a subtitle would: the eye reads down the
 * terminal and into it. Up to two lines of bold Figtree; the first line never moves.
 */
export const CAPTION = {gap: 32, size: 72, lineHeight: 1.14, tracking: '-0.02em', /** From the top of the line box down to the top of a capital. */ capInset: 0.22} as const;

/**
 * Typewriter captions (the typewriter cuts): IBM Plex Mono, typed on a character at a time.
 * `below` is the two-line caption under the full-width terminal; `side` is the block that
 * stands beside the terminal when it docks.
 */
export const TYPED = {
  below: {size: 58, lineHeight: 1.22, capInset: 0.29},
  side: {size: 60, lineHeight: 1.28},
  /** Characters per second, and the breath between lines. */
  cps: 60,
  linePause: 0.1,
} as const;

/** JetBrains Mono advances 0.6em, so columns are exact. */
const MONO_ADVANCE = 0.6;
// The epsilon keeps a row that fits exactly (55 columns in the full window) from rounding down to 54.
const grid = (width: number, padX: number, size: number): number => Math.floor((width - padX * 2) / (size * MONO_ADVANCE) + 1e-6);

/**
 * The tmux window. One rectangle for every terminal beat (72% of the frame, top at y=64), one
 * type size, one text origin: every pane has a title bar, so the first row of text is always in
 * the same place and the eye never has to find it again after a cut.
 */
const WIN = {x: 80, y: 64, width: 1760, height: 778, radius: 18, statusBar: 40, header: 62} as const;
const PANE_WIDTH = (WIN.width - 2) / 2;
const TYPE = {size: 52, lh: 72, padX: 22, top: 16};

export const TMUX = {
  ...WIN,
  ...TYPE,
  paneWidth: PANE_WIDTH,
  cols: {full: grid(WIN.width, TYPE.padX, TYPE.size), split: grid(PANE_WIDTH, TYPE.padX, TYPE.size)},
  /** Whole rows under a pane's title bar. */
  rows: Math.floor((WIN.height - WIN.header - WIN.statusBar - TYPE.top) / TYPE.lh),
  cell: TYPE.size * MONO_ADVANCE,
  centre: {x: WIN.x + WIN.width / 2, y: WIN.y + WIN.height / 2},
} as const;

/**
 * The moving cut: the window docks to one side for the beats that need few columns, and the
 * caption takes the space beside it. Same top, same height, same type size; only the width and
 * the side change.
 */
const dockWidth = (cols: number): number => Math.ceil(cols * TYPE.size * MONO_ADVANCE) + TYPE.padX * 2;
export const DOCK = {
  /** Paper between the window and the caption beside it. */
  gap: 60,
  /** Both merges, on the right: 34 columns, so the command breaks before `&&`. */
  merge: {cols: 34, x: VIDEO.width - WIN.x - dockWidth(34), width: dockWidth(34)},
  /** The repair, on the left: 30 columns. */
  fix: {cols: 30, x: WIN.x, width: dockWidth(30)},
} as const;

/** The dowel as the brand mark on the end card. */
export const MARK = {width: 196, height: 48} as const;
