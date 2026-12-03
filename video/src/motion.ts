import {Easing, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {useLook} from './look';
import type {Pace} from './pace';
import {paceOf} from './pace';

/** easeOutExpo. Every reveal and every camera move uses it. */
export const expo = Easing.bezier(0.16, 1, 0.3, 1);
/** Its mirror, for exits. */
export const expoIn = Easing.bezier(0.7, 0, 0.84, 0);

/** 0 before `start`, 1 after `start + duration`. All times are seconds on the film clock. */
export const ramp = (t: number, start: number, duration: number, easing: (n: number) => number = expo): number =>
  interpolate(t, [start, start + duration], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing});

export const mix = (from: number, to: number, p: number): number => from + (to - from) * p;

/** Whole characters only. */
export const typed = (t: number, start: number, length: number, charsPerSecond: number): number =>
  Math.max(0, Math.min(length, Math.floor((t - start) * charsPerSecond)));

/** How fast the film clock runs in this cut. */
export const usePace = (): Pace => paceOf(useLook());

/** Seconds since the first frame shown. Equal to the film clock except in the long cuts. */
export const useShownTime = (): number => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  return frame / fps;
};

/** Film-clock seconds for a component mounted in a Sequence that starts at `offset` seconds. */
export const useFilmTime = (offset: number): number => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  return usePace().toFilm(offset + frame / fps);
};

/**
 * The same clock held to whole frames, for anything that changes in steps (typed characters).
 * CameraMotionBlur renders six sub-frame samples; on the continuous clock a character that
 * lands mid-exposure is drawn in some samples and not others and leaves a ghost.
 */
export const useStepTime = (offset: number): number => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  return usePace().toFilm(offset + Math.floor(frame + 1e-6) / fps);
};
