// Renders the four v0.2.0 cards (src/social/v020-index.tsx) at 2x into out/v0.2.0, copies them
// to ../docs/assets/v0.2.0, and writes the phone-feed check: a 360px-wide copy of each card and
// one sheet of all four at 1:1 in out/v0.2.0/qa. A card that breaks a rule in
// src/social/rules.tsx fails here instead of rendering.
//   node video/scripts/render-v020-cards.mjs
import {bundle} from '@remotion/bundler';
import {getCompositions, renderStill} from '@remotion/renderer';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const out = path('../out/v0.2.0/');
const qa = path('../out/v0.2.0/qa/');
const published = path('../../docs/assets/v0.2.0/');
for (const dir of [out, qa, published]) mkdirSync(dir, {recursive: true});
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);

const serveUrl = await bundle({entryPoint: path('../src/social/v020-index.tsx')});
const envVariables = {REMOTION_FONTS: 'local'};
const browserExecutable = process.env.BROWSER || null;
const compositions = await getCompositions(serveUrl, {envVariables, browserExecutable});
const phone = [];
for (const composition of compositions) {
  const output = `${out}${composition.id}.png`;
  await renderStill({serveUrl, composition, output, scale: 2, envVariables, browserExecutable});
  copyFileSync(output, `${published}${composition.id}.png`);
  phone.push(`${qa}${composition.id}-360.png`);
  ffmpeg('-i', output, '-vf', 'scale=360:-1:flags=lanczos', phone.at(-1));
  console.log(`${composition.id}: rules passed, rendered at 3200×1800 and 360px wide.`);
}
ffmpeg(...phone.flatMap((file) => ['-i', file]), '-filter_complex', `vstack=inputs=${phone.length}`, `${qa}dowel-v020-check-sheet-360.png`);
console.log(`wrote ${qa}dowel-v020-check-sheet-360.png`);
