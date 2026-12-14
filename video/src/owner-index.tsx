import React from 'react';
import {Composition, registerRoot} from 'remotion';
import {DowelOwner} from './DowelOwner';
import type {Look} from './look';
import {OWNER_LONG, paceFor, SECONDS, STILLS} from './owner-timeline';
import {VIDEO} from './theme';

/**
 * The v0.1.3 retrospective film, in its own entry point so the launch film's Root is untouched.
 * Three cuts at two lengths, 1920x1080 at 60 fps:
 *
 *   DowelOwner                   sans captions, the terminal fixed               1800 frames
 *   DowelOwnerTypewriter         typewriter captions, typed on                   1800 frames
 *   DowelOwnerTypewriterMoving   typewriter captions, the terminal docks for D   1800 frames
 *   ...Long                      the same cut, each beat held longer             2310 frames
 *
 *   npx remotion studio src/owner-index.tsx
 */
const CUTS: readonly {readonly id: string; readonly look: Look}[] = [
  {id: 'DowelOwner', look: {captions: 'sans', layout: 'fixed'}},
  {id: 'DowelOwnerTypewriter', look: {captions: 'typewriter', layout: 'fixed'}},
  {id: 'DowelOwnerTypewriterMoving', look: {captions: 'typewriter', layout: 'moving'}},
  {id: 'DowelOwnerLong', look: {captions: 'sans', layout: 'fixed', pace: 'long'}},
  {id: 'DowelOwnerTypewriterLong', look: {captions: 'typewriter', layout: 'fixed', pace: 'long'}},
  {id: 'DowelOwnerTypewriterMovingLong', look: {captions: 'typewriter', layout: 'moving', pace: 'long'}},
];

const FRAMES = {original: Math.round(SECONDS * VIDEO.fps), long: Math.round(OWNER_LONG.seconds * VIDEO.fps)} as const;
if (FRAMES.original !== 1800 || FRAMES.long !== 2310) throw new Error(`[dowel-owner] the cuts run ${FRAMES.original} and ${FRAMES.long} frames; they must be 1800 and 2310`);

/** The mockup's frames in this cut: each moment where this cut shows it, and the last frame. */
const stillsFor = (look: Look, frames: number): Record<string, number> => ({
  ...Object.fromEntries(Object.entries(STILLS).map(([name, t]) => [name, Math.round(paceFor(look).toShown(t) * VIDEO.fps)])),
  'i-last-frame': frames - 1,
});

const OwnerRoot: React.FC = () => (
  <>
    {CUTS.map(({id, look}) => {
      const frames = look.pace === 'long' ? FRAMES.long : FRAMES.original;
      return <Composition key={id} id={id} component={DowelOwner} durationInFrames={frames} fps={VIDEO.fps} width={VIDEO.width} height={VIDEO.height} defaultProps={{look, stills: stillsFor(look, frames)}} />;
    })}
  </>
);

registerRoot(OwnerRoot);
