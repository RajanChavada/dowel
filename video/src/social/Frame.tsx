import React from 'react';
import {AbsoluteFill} from 'remotion';
import {DowelPin} from '../components/DowelPin';
import {SERIF} from '../fonts';
import {C} from '../theme';
import {CANVAS, checkText} from './rules';

const MARK_SIZE = 46;

/**
 * The whole frame a card gets: flat cream and the dowel mark, top left. No header, footer, link
 * or border; those belong in the post's text.
 */
export const Frame: React.FC<{readonly children: React.ReactNode}> = ({children}) => {
  checkText('dowel', MARK_SIZE);
  return (
    <AbsoluteFill style={{backgroundColor: C.paper, color: C.ink}}>
      <div style={{position: 'absolute', left: CANVAS.margin, top: 56, display: 'flex', alignItems: 'center', gap: 14}}>
        <DowelPin width={76} height={19} style={{translate: '0 4px'}} />
        <span style={{fontFamily: SERIF, fontSize: MARK_SIZE, lineHeight: 1, letterSpacing: '-0.01em'}}>dowel</span>
      </div>
      {children}
    </AbsoluteFill>
  );
};

/** One headline line, at the left margin. */
export const at = (top: number, extra?: React.CSSProperties): React.CSSProperties => ({position: 'absolute', left: CANVAS.margin, top, whiteSpace: 'nowrap', ...extra});
