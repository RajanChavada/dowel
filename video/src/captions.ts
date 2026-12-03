import {COPY} from './data/demo';
import type {Look} from './look';
import {CUE} from './timeline';

/** Where a caption stands: under the terminal, or in the column to its left or right. */
export type Place = 'below' | 'left' | 'right';
export type Caption = {readonly lines: readonly string[]; readonly inAt: number; readonly outAt: number; readonly place: Place};

const below = (lines: readonly string[], inAt: number, outAt: number): Caption => ({lines, inAt, outAt, place: 'below'});

/** The eight captions and when each is up. Picture and sound both read this. */
export const captionsFor = (look: Look): readonly Caption[] => {
  const moving = look.layout === 'moving';
  return [
    below(COPY.caption1, CUE.caption1, CUE.caption1Out),
    // The failed merge docks right, so its caption stands on the left.
    moving ? {lines: COPY.side.caption2, inAt: CUE.caption2, outAt: CUE.caption2Out, place: 'left'} : below(COPY.caption2, CUE.caption2, CUE.caption2Out),
    below(COPY.caption3, CUE.caption3, CUE.caption3Out),
    below(COPY.caption4, CUE.caption4, CUE.caption4Out),
    below(COPY.caption5a, CUE.caption5a, CUE.caption5aOut),
    below(COPY.caption5b, CUE.caption5b, CUE.caption5bOut),
    // The repair docks left; the clean merge docks right again, where the failed one was.
    moving ? {lines: COPY.side.caption6, inAt: CUE.caption6 + 0.25, outAt: CUE.caption6Out, place: 'right'} : below(COPY.caption6, CUE.caption6, CUE.caption6Out),
    moving ? {lines: COPY.side.caption7, inAt: CUE.caption7 + 0.2, outAt: CUE.caption7Out, place: 'left'} : below(COPY.caption7, CUE.caption7, CUE.caption7Out),
  ];
};
