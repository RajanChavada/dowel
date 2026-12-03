import React, {createContext, useContext} from 'react';

/**
 * The film is drawn in two passes that share one camera.
 *
 *   shadow  : only the soft elevation shadows, rendered once, unblurred.
 *   content : everything else, inside <CameraMotionBlur>.
 *
 * Why: CameraMotionBlur draws each sample at 1/samples opacity and adds them up. A soft
 * shadow is already a few percent alpha, so each sample keeps only a handful of 8-bit
 * levels and the shadow bands. Shadows are soft enough that they do not need motion blur,
 * so they are lifted out and drawn once at full precision.
 */
export type Pass = 'content' | 'shadow';
export const PassContext = createContext<Pass>('content');

type CardProps = {
  readonly style: React.CSSProperties;
  /** Outer elevation shadow, drawn in the shadow pass. */
  readonly elevation: string;
  /** Crisp inner edge, drawn with the content. */
  readonly edge?: string;
  /**
   * Shadow-pass fill under the card. A dark card in motion is blurred and its shadow is not,
   * so without this a sliver of bare paper can show between the two.
   */
  readonly underfill?: string;
  readonly children?: React.ReactNode;
};

/** Any surface that casts a soft shadow on the paper. */
export const Card: React.FC<CardProps> = ({style, elevation, edge, underfill = 'transparent', children}) => {
  const pass = useContext(PassContext);
  if (pass === 'shadow') {
    return (
      <div style={{...style, backgroundColor: underfill, borderColor: 'transparent', boxShadow: elevation, visibility: 'visible'}}>
        {/* Children keep the box the same size but draw nothing. */}
        <div style={{visibility: 'hidden'}}>{children}</div>
      </div>
    );
  }
  return <div style={{...style, boxShadow: edge ? `inset 0 0 0 1px ${edge}` : undefined}}>{children}</div>;
};

/** Wraps a pass. In the shadow pass everything is hidden unless a Card opts back in. */
export const PassLayer: React.FC<{readonly pass: Pass; readonly children: React.ReactNode}> = ({pass, children}) => (
  <PassContext.Provider value={pass}>
    <div style={{position: 'absolute', inset: 0, visibility: pass === 'shadow' ? 'hidden' : 'visible'}}>{children}</div>
  </PassContext.Provider>
);
