import React from 'react';
import type {Caption} from '../captions';
import {captionsFor} from '../captions';
import {COPY} from '../data/demo';
import {SANS} from '../fonts';
import {useLook} from '../look';
import {useFilmTime} from '../motion';
import {C, CAPTION, DOCK, TMUX, TYPED} from '../theme';
import {CUE} from '../timeline';
import {Masked} from './Masked';
import {Typed} from './Typed';

type Line = {readonly lines: readonly string[]; readonly inAt: number; readonly outAt: number};
const CAPTIONS: readonly Line[] = [
  {lines: COPY.caption1, inAt: CUE.caption1, outAt: CUE.caption1Out},
  {lines: COPY.caption2, inAt: CUE.caption2, outAt: CUE.caption2Out},
  {lines: COPY.caption3, inAt: CUE.caption3, outAt: CUE.caption3Out},
  {lines: COPY.caption4, inAt: CUE.caption4, outAt: CUE.caption4Out},
  {lines: COPY.caption5a, inAt: CUE.caption5a, outAt: CUE.caption5aOut},
  {lines: COPY.caption5b, inAt: CUE.caption5b, outAt: CUE.caption5bOut},
  {lines: COPY.caption6, inAt: CUE.caption6, outAt: CUE.caption6Out},
  {lines: COPY.caption7, inAt: CUE.caption7, outAt: CUE.caption7Out},
];

// The gap is measured to the top of the capitals, not to the top of the line box.
const TOP = TMUX.y + TMUX.height + CAPTION.gap - CAPTION.size * CAPTION.capInset;
const LINE = CAPTION.size * CAPTION.lineHeight;
/** The second line follows the first by this much, in and out. */
const STAGGER = 0.07;

/**
 * The caption, placed where a film subtitle goes: directly under the terminal, so the eye reads
 * down the terminal and into it. One sentence to a line, two lines at most. It is in screen
 * space, above the camera, so it stays sharp and still while the camera leans in. The camera
 * zooms about the terminal's bottom edge, which keeps the gap between the two constant.
 */
const MaskedCaptions: React.FC<{readonly captions: readonly Line[]}> = ({captions}) => {
  const t = useFilmTime(0);
  return (
    <>
      {captions.flatMap((c) =>
        c.lines.map((line, i) => (
          <Masked
            key={`${c.inAt}-${i}`}
            t={t}
            inAt={c.inAt + i * STAGGER}
            outAt={c.outAt + i * STAGGER * 0.5}
            style={{position: 'absolute', left: 0, right: 0, top: TOP + i * LINE, textAlign: 'center', fontFamily: SANS, fontWeight: 700, fontSize: CAPTION.size, lineHeight: CAPTION.lineHeight, letterSpacing: CAPTION.tracking, color: C.ink}}
          >
            {line}
          </Masked>
        )),
      )}
    </>
  );
};

// ---- Typewriter cuts ---------------------------------------------------------------------------

const MIDDLE = TMUX.y + TMUX.height / 2;
const BELOW_TOP = TMUX.y + TMUX.height + CAPTION.gap - TYPED.below.size * TYPED.below.capInset;

/** Under the full-width terminal: centred, two lines. Beside a docked one: a left-aligned block, centred on the window's height. */
const position = (c: Caption): {style: React.CSSProperties; size: number; lineHeight: number; align: 'left' | 'center'} => {
  if (c.place === 'below') {
    return {style: {position: 'absolute', left: 0, right: 0, top: BELOW_TOP}, size: TYPED.below.size, lineHeight: TYPED.below.lineHeight, align: 'center'};
  }
  const {size, lineHeight} = TYPED.side;
  const left = c.place === 'left' ? TMUX.x : DOCK.fix.x + DOCK.fix.width + DOCK.gap;
  return {style: {position: 'absolute', left, top: MIDDLE - (c.lines.length * size * lineHeight) / 2}, size, lineHeight, align: 'left'};
};

/** The same captions in IBM Plex Mono, typed on. In the moving cut, three of them stand beside the docked terminal. */
const TypedCaptions: React.FC = () => {
  const t = useFilmTime(0);
  const look = useLook();
  return (
    <>
      {captionsFor(look).map((c) => {
        const p = position(c);
        return <Typed key={c.inAt} t={t} lines={c.lines} inAt={c.inAt} outAt={c.outAt} size={p.size} lineHeight={p.lineHeight} align={p.align} style={p.style} />;
      })}
    </>
  );
};

/** `captions` is another film's list, set the same way. The launch film passes none. */
export const Captions: React.FC<{readonly captions?: readonly Line[]}> = ({captions = CAPTIONS}) => (useLook().captions === 'typewriter' ? <TypedCaptions /> : <MaskedCaptions captions={captions} />);
