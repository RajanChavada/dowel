import React from 'react';
import {expo, expoIn, ramp} from '../motion';

type Props = {
  /** Film-clock seconds. */
  readonly t: number;
  readonly inAt: number;
  readonly outAt?: number;
  readonly style?: React.CSSProperties;
  readonly children: React.ReactNode;
};

/**
 * A line of type that rises from behind its own baseline and leaves the same way.
 * The mask is the line box itself, so nothing fades: the text is either hidden by
 * the edge or fully there.
 */
export const Masked: React.FC<Props> = ({t, inAt, outAt, style, children}) => {
  const enter = ramp(t, inAt, 0.85, expo);
  const exit = outAt === undefined ? 0 : ramp(t, outAt, 0.5, expoIn);
  return (
    <div style={{overflow: 'hidden', paddingBottom: '0.16em', marginBottom: '-0.16em', ...style}}>
      <div style={{translate: `0 ${(1 - enter) * 112 - exit * 112}%`, whiteSpace: 'nowrap'}}>{children}</div>
    </div>
  );
};
