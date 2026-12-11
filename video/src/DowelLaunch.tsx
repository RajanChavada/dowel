import {CameraMotionBlur} from '@remotion/motion-blur';
import React from 'react';
import {AbsoluteFill, Freeze, useCurrentFrame} from 'remotion';
import {Cards} from './beats/Cards';
import {Tmux} from './beats/Tmux';
import {Camera} from './components/Camera';
import {Captions} from './components/Captions';
import {PassLayer} from './components/Card';
import {Grain} from './components/Grain';
import type {Proof} from './data/scorecard';
import './fonts';
import type {Look} from './look';
import {CLASSIC, LookContext} from './look';
import {SoundDesign} from './SoundDesign';
import {C} from './theme';

export type DowelLaunchProps = {
  /** Filled in by calculateMetadata from .context/evals/devsim-scorecard.json. */
  readonly proof: Proof | null;
  /** Which cut this is (see look.ts). The original cut passes none. */
  readonly look?: Look;
};

/**
 * A 30-second demo of one feature, the shadow-merge seam check, built on real output.
 *
 *   paper + grain
 *   camera      the tmux window and the two parchment cards, with motion blur
 *   caption     one line directly under the terminal, in screen space above the camera
 *
 * Everything the terminal prints comes from src/data/captured-demo.json (see data/demo.ts).
 */
export const SHUTTER_ANGLE = 120;
export const BLUR_SAMPLES = 6;
// CameraMotionBlur exposes frames (f + 1 - s, f + 1] where s = shutterAngle / 360.
// The shadow pass is drawn at the mean of those sample times so it sits under the blur.
const SHUTTER = SHUTTER_ANGLE / 360;
export const EXPOSURE_CENTRE = 1 - (SHUTTER * (BLUR_SAMPLES + 1)) / (2 * BLUR_SAMPLES);

export const DowelLaunch: React.FC<DowelLaunchProps> = ({proof, look = CLASSIC}) => {
  const frame = useCurrentFrame();
  if (proof === null) {
    return <AbsoluteFill style={{backgroundColor: C.paper}} />;
  }

  const scene = (
    <Camera>
      <Tmux />
      <Cards proof={proof} />
    </Camera>
  );

  return (
    <LookContext.Provider value={look}>
      <AbsoluteFill style={{backgroundColor: C.paper}}>
        <Grain />
        {/* Soft shadows, drawn once at full precision (see components/Card.tsx). */}
        <Freeze frame={frame + EXPOSURE_CENTRE}>
          <PassLayer pass="shadow">{scene}</PassLayer>
        </Freeze>
        <CameraMotionBlur shutterAngle={SHUTTER_ANGLE} samples={BLUR_SAMPLES}>
          <PassLayer pass="content">{scene}</PassLayer>
        </CameraMotionBlur>
        <Captions />
        <SoundDesign />
      </AbsoluteFill>
    </LookContext.Provider>
  );
};
