import {noise2D} from '@remotion/noise';
import React, {useMemo} from 'react';
import {AbsoluteFill} from 'remotion';

const TILE = 256;
const STRENGTH = 0.03; // 3% paper grain

/** A seamless-enough tile of simplex noise, drawn once and repeated over the paper. */
const makeTile = (): string => {
  const canvas = document.createElement('canvas');
  canvas.width = TILE;
  canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return '';
  }
  const image = ctx.createImageData(TILE, TILE);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      // Two octaves: fine tooth plus a faint, larger fibre.
      const n = noise2D('paper', x * 0.9, y * 0.9) * 0.75 + noise2D('fibre', x * 0.06, y * 0.22) * 0.25;
      const i = (y * TILE + x) * 4;
      const tone = n > 0 ? 255 : 25;
      image.data[i] = tone;
      image.data[i + 1] = tone;
      image.data[i + 2] = n > 0 ? 250 : 24;
      image.data[i + 3] = Math.round(Math.abs(n) * 2 * STRENGTH * 255);
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL('image/png');
};

/** Sits above the paper and below everything else. It does not move with the camera. */
export const Grain: React.FC = () => {
  const tile = useMemo(makeTile, []);
  return <AbsoluteFill style={{backgroundImage: `url(${tile})`, backgroundRepeat: 'repeat'}} />;
};
