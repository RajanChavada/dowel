import React, {useContext} from 'react';
import {C} from '../theme';
import {PassContext} from './Card';

/**
 * The dowel: a turned walnut pin with chamfered ends, a little grain and its own shadow.
 * It is the brand mark and the thing that links the two terminals.
 *
 * Like Card, its soft drop shadow is drawn in the unblurred shadow pass. Under
 * CameraMotionBlur a low-alpha shadow bands into a flat grey slab around the pin.
 */
type Props = {
  readonly width: number;
  readonly height: number;
  readonly style?: React.CSSProperties;
  /** A soft light travelling along the pin: `x` in pixels from its left end, `strength` 0..1. */
  readonly glint?: {readonly x: number; readonly strength: number} | null;
};

export const DowelPin: React.FC<Props> = ({width, height, style, glint}) => {
  const pass = useContext(PassContext);
  const box: React.CSSProperties = {width, height, borderRadius: height / 2, position: 'relative', flex: 'none'};

  if (pass === 'shadow') {
    const drop = `0 ${height * 0.1}px ${height * 0.16}px rgba(64, 28, 12, 0.35), 0 ${height * 0.34}px ${height * 0.7}px rgba(64, 28, 12, 0.28)`;
    return <div style={{...box, ...style, backgroundColor: 'rgba(64, 28, 12, 0.3)', boxShadow: drop, visibility: 'visible'}} />;
  }

  return (
    <div
      style={{
        ...box,
        background: `linear-gradient(180deg, ${C.walnutLight} 0%, ${C.walnut} 42%, ${C.walnutDeep} 100%)`,
        boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 0 rgba(0, 0, 0, 0.18)',
        overflow: 'hidden',
        ...style,
      }}
    >
      {/* Grain: three faint lines along the length. */}
      {[0.3, 0.52, 0.72].map((y) => (
        <div key={y} style={{position: 'absolute', left: '7%', right: '7%', top: `${y * 100}%`, height: Math.max(1, height * 0.035), backgroundColor: 'rgba(70, 30, 12, 0.22)', borderRadius: 1}} />
      ))}
      {/* Chamfered ends. */}
      <div style={{position: 'absolute', left: 0, top: 0, bottom: 0, width: height * 0.42, background: 'linear-gradient(90deg, rgba(60, 26, 10, 0.28), rgba(60, 26, 10, 0))'}} />
      <div style={{position: 'absolute', right: 0, top: 0, bottom: 0, width: height * 0.42, background: 'linear-gradient(270deg, rgba(60, 26, 10, 0.28), rgba(60, 26, 10, 0))'}} />
      {glint ? (
        <div style={{position: 'absolute', top: 0, bottom: 0, left: glint.x - height * 3.2, width: height * 6.4, opacity: glint.strength, background: 'radial-gradient(closest-side, rgba(255, 246, 232, 1), rgba(255, 232, 206, 0.75) 38%, rgba(255, 226, 200, 0))'}} />
      ) : null}
    </div>
  );
};
