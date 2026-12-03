/** Terminal text as styled segments, wrapped to a column grid the way a terminal wraps prose. */
export type Tone = 'bright' | 'dim' | 'error' | 'add' | 'del' | 'ok' | 'accent' | 'amber';

export type Seg = {
  readonly text: string;
  readonly tone: Tone;
  /** Drawn in place of two blank columns, so it looks the same whichever font subset loads. */
  readonly icon?: 'bullet' | 'check';
  /** A dim segment that comes up to full brightness at this time. */
  readonly brightAt?: number;
  /** Boxed in amber from this time: the name to look at. */
  readonly markAt?: number;
};

export type Badge = {readonly at: number; readonly text: string; readonly tone: 'fail' | 'pass' | 'note'; readonly check?: boolean};

/** One logical line of terminal output. It may wrap to several rows. */
export type Entry = {
  readonly at: number;
  readonly segs: readonly Seg[];
  readonly row?: 'add' | 'del' | 'mark';
  /** Characters per second, for a line that is typed rather than printed. */
  readonly typed?: number;
  /** Break a wrapped line into rows of about equal length, instead of filling the first. */
  readonly balance?: boolean;
  /** Delay between wrapped rows, so a block cascades in. */
  readonly stagger?: number;
  /** The rows flash crimson at this time and keep a faint tint. */
  readonly pulseAt?: number;
  /** A pill after the text: our annotation (an exit code), never CLI output. */
  readonly badge?: Badge;
};

/**
 * Word-wraps to `cols`. It only ever replaces a space with a line break, so the text itself
 * is unchanged. A word longer than a row is split at the row edge, as a terminal would.
 */
const wrapAt = (segs: readonly Seg[], cols: number): Seg[][] => {
  const chars: {ch: string; seg: number}[] = [];
  segs.forEach((s, i) => {
    for (const ch of s.text) chars.push({ch, seg: i});
  });
  const rows: {ch: string; seg: number}[][] = [];
  let start = 0;
  while (start < chars.length) {
    const end = start + cols;
    if (end >= chars.length) {
      rows.push(chars.slice(start));
      break;
    }
    let cut = -1;
    for (let i = end; i > start; i--) {
      if (chars[i].ch === ' ') {
        cut = i;
        break;
      }
    }
    if (cut > start) {
      rows.push(chars.slice(start, cut));
      start = cut + 1;
    } else {
      rows.push(chars.slice(start, end));
      start = end;
    }
  }
  if (rows.length === 0) rows.push([]);
  return rows.map((row) => {
    const out: {seg: number; text: string}[] = [];
    for (const c of row) {
      const last = out[out.length - 1];
      if (last && last.seg === c.seg) last.text += c.ch;
      else out.push({seg: c.seg, text: c.ch});
    }
    return out.map((o) => ({...segs[o.seg], text: o.text}));
  });
};

/**
 * Wraps to `cols`. With `balance`, a line that needs several rows is broken so the rows are
 * about the same length instead of leaving one short word on the last row.
 */
export const wrap = (segs: readonly Seg[], cols: number, balance = false): Seg[][] => {
  const rows = wrapAt(segs, cols);
  if (!balance || rows.length < 2) return rows;
  const length = segs.reduce((n, s) => n + s.text.length, 0);
  for (let width = Math.ceil(length / rows.length); width < cols; width++) {
    const tighter = wrapAt(segs, width);
    if (tighter.length === rows.length) return tighter;
  }
  return rows;
};

// ---- Constructors ---------------------------------------------------------------------------

export const shell = (at: number, cmd: string, typed?: number, badge?: Badge): Entry => ({at, typed, badge, segs: [{text: '$ ', tone: 'accent'}, {text: cmd, tone: 'bright'}]});
export const prompt = (at: number, text: string): Entry => ({at, segs: [{text: '> ', tone: 'dim'}, {text, tone: 'bright'}]});
export const tool = (at: number, text: string): Entry => ({at, segs: [{text: '  ', tone: 'accent', icon: 'bullet'}, {text, tone: 'bright'}]});
export const status = (at: number, text: string): Entry => ({at, segs: [{text: '  ', tone: 'ok', icon: 'check'}, {text, tone: 'ok'}]});
export const diff = (at: number, line: string, typed?: number): Entry => {
  const sign = line.startsWith('+') ? 'add' : 'del';
  return {at, typed, row: sign, segs: [{text: line, tone: sign}]};
};
export const out = (at: number, line: string, tone: Tone = 'bright'): Entry => ({at, segs: [{text: line, tone}]});

/** Splits `text` around `token` (its last occurrence) so the token can be boxed in amber at `markAt`. */
export const mark = (text: string, token: string, tone: Tone, markAt: number): Seg[] => {
  const i = text.lastIndexOf(token);
  if (i < 0) throw new Error(`[dowel-video] "${token}" is not in "${text}"`);
  return [
    {text: text.slice(0, i), tone},
    {text: token, tone, markAt},
    {text: text.slice(i + token.length), tone},
  ].filter((s) => s.text.length > 0);
};
