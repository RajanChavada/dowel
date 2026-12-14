import type {Look} from './look';
import {VIDEO} from './theme';
import {CUE} from './timeline';

/**
 * A stretch of the film that plays slower, to leave time to read. `from` and `to` are on the
 * film clock (the original 30 seconds); `extra` is how much longer the stretch runs.
 */
type Stretch = {readonly from: number; readonly to: number; readonly extra: number};

/** How the film clock maps to what is shown. Every cue stays on the film clock; a pace only decides how fast that clock runs. */
export type Pace = {
  /** Running time, in seconds. */
  readonly seconds: number;
  /** Seconds since the first frame shown, to film-clock seconds. */
  readonly toFilm: (shown: number) => number;
  /** Film-clock seconds to seconds since the first frame shown. */
  readonly toShown: (film: number) => number;
};

const identity = (n: number): number => n;
/** The original: the film clock is the clock. */
export const ORIGINAL: Pace = {seconds: VIDEO.seconds, toFilm: identity, toShown: identity};

export const stretched = (stretches: readonly Stretch[]): Pace => {
  // Knots of a piecewise-linear map: (film, shown) pairs, in order.
  const knots: {film: number; shown: number}[] = [{film: 0, shown: 0}];
  let added = 0;
  for (const s of stretches) {
    knots.push({film: s.from, shown: s.from + added});
    added += s.extra;
    knots.push({film: s.to, shown: s.to + added});
  }
  knots.push({film: VIDEO.seconds, shown: VIDEO.seconds + added});
  const map = (value: number, from: 'film' | 'shown', to: 'film' | 'shown'): number => {
    for (let i = 1; i < knots.length; i++) {
      const a = knots[i - 1];
      const b = knots[i];
      if (value <= b[from] || i === knots.length - 1) {
        const span = b[from] - a[from];
        return span === 0 ? b[to] : a[to] + ((value - a[from]) / span) * (b[to] - a[to]);
      }
    }
    return value;
  };
  return {seconds: VIDEO.seconds + added, toFilm: (shown) => map(shown, 'shown', 'film'), toShown: (film) => map(film, 'film', 'shown')};
};

/**
 * The long cuts. Nothing is added and nothing is re-timed against anything else: each beat
 * simply holds longer once its caption is up and its last line has landed, so there is time to
 * read both. The shortest beats get the most. During a hold the camera's drift keeps running
 * at its usual speed, so the frame never freezes.
 */
const LONG = stretched([
  {from: CUE.bracket + 0.55, to: CUE.caption1Out, extra: 0.8}, // 1. both done
  {from: CUE.exit1 + 0.5, to: CUE.caption2Out, extra: 0.9}, // 2. the merge fails
  {from: CUE.ownsMark + 0.25, to: CUE.caption3Out, extra: 1.5}, // 3. setup: two commands and a nine-word caption in two seconds
  {from: CUE.stopCmd + 0.12, to: CUE.caption4Out, extra: 0.8}, // 4. api tries to finish
  {from: CUE.heroError + 0.4, to: CUE.caption5aOut, extra: 1.2}, // 5a. dowel's sentence and the error
  {from: CUE.snippetPulse + 0.7, to: CUE.caption5bOut, extra: 0.5}, // 5b. the other agent's code
  {from: CUE.fixDone + 0.2, to: CUE.caption6Out, extra: 0.5}, // 6. the repair
  {from: CUE.clean + 0.3, to: CUE.caption7Out, extra: 0.4}, // 7. the clean merge
  {from: CUE.statSub + 1.0, to: CUE.statOut, extra: 0.9}, // 8. the stat and the line under it
  {from: CUE.footer + 0.9, to: VIDEO.seconds, extra: 1.0}, // 9. the end card
]);

export const paceOf = (look: Look): Pace => (look.pace === 'long' ? LONG : ORIGINAL);
