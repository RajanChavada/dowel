import React from 'react';
import {TYPEWRITER} from '../fonts';
import {ramp, usePace, useShownTime} from '../motion';
import {C, TYPED} from '../theme';

type Props = {
  /** Film clock. */
  readonly t: number;
  readonly lines: readonly string[];
  readonly inAt: number;
  /** When it leaves. Omit for text that stays. */
  readonly outAt?: number;
  readonly size: number;
  readonly lineHeight: number;
  readonly align: 'left' | 'center';
  readonly style?: React.CSSProperties;
};

const linear = (n: number): number => n;
/** How long the cursor keeps blinking at the end of the last line. */
const LINGER = 0.9;

/**
 * Text typed on a character at a time, typewriter fashion, with a block cursor at the point of
 * typing. Each line is laid out whole from the start (the untyped part is there but invisible),
 * so a centred line does not slide as it fills in.
 */
export const Typed: React.FC<Props> = ({t, lines, inAt, outAt, size, lineHeight, align, style}) => {
  // The cursor blinks on the time actually elapsed, so it keeps its rhythm when a long cut holds a beat.
  const shown = useShownTime();
  const pace = usePace();
  if (t < inAt || (outAt !== undefined && t > outAt + 0.2)) {
    return null;
  }
  // Lines are typed one after another, with a breath between them.
  let clock = inAt;
  const spans = lines.map((line) => {
    const start = clock;
    clock += line.length / TYPED.cps + TYPED.linePause;
    return {line, start, end: start + line.length / TYPED.cps};
  });
  const done = spans[spans.length - 1].end;
  const active = spans.reduce((last, span, i) => (t >= span.start ? i : last), 0);
  const sinceDone = shown - pace.toShown(done);
  const blink = t < done ? true : sinceDone < LINGER && (sinceDone * 2.4) % 1 < 0.55;
  const opacity = outAt === undefined ? 1 : 1 - ramp(t, outAt, 0.2, linear);

  return (
    <div style={{fontFamily: TYPEWRITER, fontWeight: 600, fontSize: size, lineHeight, color: C.ink, whiteSpace: 'pre', textAlign: align, fontVariantLigatures: 'none', opacity, ...style}}>
      {spans.map(({line, start}, i) => {
        const count = Math.max(0, Math.min(line.length, Math.floor((t - start) * TYPED.cps + 1e-6)));
        return (
          <div key={i}>
            <span>{line.slice(0, count)}</span>
            {/* Zero width, so the cursor never pushes the line. */}
            <span style={{display: 'inline-block', width: 0, height: '1em', position: 'relative', verticalAlign: 'baseline'}}>
              {i === active && blink ? <span style={{position: 'absolute', left: '0.07em', bottom: '-0.18em', width: '0.5em', height: '1.08em', backgroundColor: C.ink}} /> : null}
            </span>
            <span style={{visibility: 'hidden'}}>{line.slice(count)}</span>
          </div>
        );
      })}
    </div>
  );
};
