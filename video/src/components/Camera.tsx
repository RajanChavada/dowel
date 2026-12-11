import {noise2D} from '@remotion/noise';
import React from 'react';
import {AbsoluteFill, useCurrentFrame, useVideoConfig} from 'remotion';
import {expo, mix, ramp, usePace} from '../motion';
import {HOME, Shot, SHOTS} from '../timeline';

type Pose = {x: number; y: number; scale: number};

/**
 * Fold the shot list into one pose. Shots never overlap, so each eases from the last.
 * `t` is the film clock. `shown` is the time actually elapsed, which the drift runs on, so a
 * long cut that holds a beat still has a living frame.
 */
export const cameraPose = (t: number, shots: readonly Shot[] = SHOTS, shown: number = t): Pose => {
  let pose: Pose = {x: HOME.x, y: HOME.y, scale: 1};
  for (const shot of shots) {
    const p = ramp(t, shot.at, shot.duration, shot.linear ? (n) => n : expo);
    pose = {x: mix(pose.x, shot.x, p), y: mix(pose.y, shot.y, p), scale: mix(pose.scale, shot.scale, p)};
  }
  // A hand on the tripod: a few pixels of slow, continuous drift so no frame is ever dead still.
  return {
    x: pose.x + noise2D('drift-x', shown * 0.11, 0) * 5,
    y: pose.y + noise2D('drift-y', 0, shown * 0.11) * 3.5,
    scale: pose.scale * (1 + noise2D('drift-z', shown * 0.08, 7) * 0.003),
  };
};

/**
 * The virtual camera. Everything inside lives in 1920x1080 world coordinates;
 * the camera centres a world point and zooms around it.
 */
export const Camera: React.FC<{readonly children: React.ReactNode; /** Another film's shot list. The launch film passes none. */ readonly shots?: readonly Shot[]}> = ({children, shots = SHOTS}) => {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const shown = frame / fps;
  const {x, y, scale} = cameraPose(usePace().toFilm(shown), shots, shown);
  return (
    <AbsoluteFill
      style={{
        transformOrigin: '0 0',
        // Order matters here (translate, then scale), so this stays one transform string.
        transform: `translate(${width / 2 - x * scale}px, ${height / 2 - y * scale}px) scale(${scale})`,
      }}
    >
      {children}
    </AbsoluteFill>
  );
};
