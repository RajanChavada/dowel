import React from 'react';
import {CalculateMetadataFunction, Composition} from 'remotion';
// The scorecard is read straight from the repo, never copied into this folder.
import rawScorecard from '../../.context/evals/devsim-scorecard.json';
import {readProof} from './data/scorecard';
import {DowelLaunch, DowelLaunchProps} from './DowelLaunch';
import {DowelV020} from './DowelV020';
import {CLASSIC} from './look';
import {paceOf} from './pace';
import {VIDEO} from './theme';
import {SECONDS as V020_SECONDS} from './v020-timeline';

/** The proof card's numbers and the cut's running time are resolved here, before the first frame renders. */
const calculateMetadata: CalculateMetadataFunction<DowelLaunchProps> = async ({props}) => ({
  props: {...props, proof: readProof(rawScorecard)},
  durationInFrames: Math.round(paceOf(props.look ?? CLASSIC).seconds * VIDEO.fps),
});

const shared = {component: DowelLaunch, durationInFrames: VIDEO.seconds * VIDEO.fps, fps: VIDEO.fps, width: VIDEO.width, height: VIDEO.height, calculateMetadata} as const;

/**
 * Three cuts of the same film, each at two lengths. `DowelLaunch` is the original and passes no look.
 *   DowelLaunchTypewriter        the same picture with typewriter captions, typed on
 *   DowelLaunchTypewriterMoving  typewriter captions, and the terminal docks left and right
 *   ...Long                      the same cut with each beat held longer for reading (pace.ts)
 */
export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition id="DowelLaunch" {...shared} defaultProps={{proof: null}} />
      <Composition id="DowelLaunchTypewriter" {...shared} defaultProps={{proof: null, look: {captions: 'typewriter', layout: 'fixed'}}} />
      <Composition id="DowelLaunchTypewriterMoving" {...shared} defaultProps={{proof: null, look: {captions: 'typewriter', layout: 'moving'}}} />
      <Composition id="DowelLaunchLong" {...shared} defaultProps={{proof: null, look: {captions: 'sans', layout: 'fixed', pace: 'long'}}} />
      <Composition id="DowelLaunchTypewriterLong" {...shared} defaultProps={{proof: null, look: {captions: 'typewriter', layout: 'fixed', pace: 'long'}}} />
      <Composition id="DowelLaunchTypewriterMovingLong" {...shared} defaultProps={{proof: null, look: {captions: 'typewriter', layout: 'moving', pace: 'long'}}} />
      {/* The v0.2.0 release film: its own content and clock, in the same window, type and camera. */}
      <Composition id="DowelV020" component={DowelV020} durationInFrames={V020_SECONDS * VIDEO.fps} fps={VIDEO.fps} width={VIDEO.width} height={VIDEO.height} />
    </>
  );
};
