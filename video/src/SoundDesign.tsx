import {Audio} from '@remotion/media';
import React from 'react';
import {Sequence, staticFile, useVideoConfig} from 'remotion';
import {captionsFor} from './captions';
import {COPY, DEMO} from './data/demo';
import type {Look} from './look';
import {useLook} from './look';
import {usePace} from './motion';
import {TYPED} from './theme';
import {CPS, CUE} from './timeline';

export type Cue = {readonly at: number; readonly file: string; readonly volume: number};

/** A soft key click every few characters, cycling three variants so it never machine-guns. */
export const typing = (start: number, length: number, cps: number, every = 3): Cue[] => {
  const cues: Cue[] = [];
  for (let i = 0, n = 0; i < length; i += every, n++) {
    cues.push({at: start + i / cps, file: `key-${(n % 3) + 1}.wav`, volume: 0.15 + ((n * 7) % 5) * 0.015});
  }
  return cues;
};
export const tick = (at: number, volume = 0.18): Cue => ({at, file: 'tick.wav', volume});

/**
 * Foley only. Every cue is placed off the same clock as the picture (timeline.ts),
 * and nothing in the film depends on hearing it.
 */
const CUES: Cue[] = [
  // 1. Both done, and the name that does not match
  tick(CUE.done1Data, 0.2), tick(CUE.done1Api, 0.2),
  {at: CUE.bracket, file: 'swish.wav', volume: 0.16},

  // 2. The merge fails
  {at: CUE.error1, file: 'thud.wav', volume: 0.6},
  tick(CUE.exit1),

  // 3. Setup
  ...typing(CUE.spawnData, DEMO.dowel.spawnData.length, CPS.command, 6),
  ...typing(CUE.spawnApi, DEMO.dowel.spawnApi.length, CPS.command, 6),
  tick(CUE.ownsMark, 0.2),

  // 4. api reaches its Stop hook
  tick(CUE.apiStop, 0.22), tick(CUE.stopCmd, 0.16),

  // 5. The catch
  {at: CUE.pin, file: 'snap.wav', volume: 0.5},
  {at: CUE.zoom, file: 'swish.wav', volume: 0.14},
  {at: CUE.blocked, file: 'thud.wav', volume: 0.6},
  tick(CUE.block, 0.16), tick(CUE.heroError, 0.2),
  {at: CUE.snippet, file: 'swish.wav', volume: 0.14},
  tick(CUE.snippet + 0.16, 0.2), tick(CUE.snippetPulse, 0.24),

  // 6. The repair
  {at: CUE.fixClear, file: 'swish.wav', volume: 0.16},
  tick(CUE.fix),
  ...typing(CUE.fix + 0.55, DEMO.dowel.fixAdd.length, CPS.fix),
  tick(CUE.fixDone, 0.22),

  // 7. The same merge, clean
  ...typing(CUE.merge2, DEMO.dowel.mergeCmd.length, CPS.merge, 7),
  {at: CUE.clean, file: 'chime.wav', volume: 0.38},

  // 8 and 9. Cards
  {at: CUE.windowOut, file: 'swish.wav', volume: 0.2},
  tick(CUE.stat + 0.3, 0.2),
  {at: CUE.endMark + 0.3, file: 'snap.wav', volume: 0.36},
  {at: CUE.wordmark + 0.3, file: 'chime.wav', volume: 0.26},
  tick(CUE.headline + 0.3, 0.16), tick(CUE.command + 0.2, 0.16),
];

/** The typewriter cuts add quiet keys under each caption as it is typed. */
const captionKeys = (look: Look): Cue[] =>
  [...captionsFor(look).map((c) => ({at: c.inAt, length: c.lines.join('').length})), {at: CUE.headline, length: COPY.headline.length}]
    .flatMap((c) => typing(c.at, c.length, TYPED.cps, 5))
    .map((cue) => ({...cue, volume: cue.volume * 0.36}));

/** `cues` is another film's cue list. The launch film passes none and plays its own. */
export const SoundDesign: React.FC<{readonly cues?: readonly Cue[]}> = ({cues: given}) => {
  const {fps, durationInFrames} = useVideoConfig();
  const look = useLook();
  // Cues are placed on the film clock; a long cut plays them where that moment is shown.
  const pace = usePace();
  const cues = given ?? [
    ...CUES,
    ...(look.captions === 'typewriter' ? captionKeys(look) : []),
    // The moving cut: a soft swish as the window opens out and as it crosses to the other side.
    ...(look.layout === 'moving' ? [{at: CUE.spawn, file: 'swish.wav', volume: 0.14}, {at: CUE.cut2 - 0.12, file: 'swish.wav', volume: 0.16}] : []),
  ];
  return (
    <>
      {cues.map((cue, i) => {
        const from = Math.max(0, Math.round(pace.toShown(cue.at) * fps));
        return (
          <Sequence key={i} name={`sfx ${cue.file}`} from={from} durationInFrames={Math.max(1, Math.min(Math.round(2 * fps), durationInFrames - from))} layout="none">
            <Audio src={staticFile(`sfx/${cue.file}`)} volume={cue.volume} />
          </Sequence>
        );
      })}
    </>
  );
};
