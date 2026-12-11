// Renders the four v0.2.0 cards (src/social/v020-index.tsx) at 2x into out/v0.2.0, copies them
// to ../docs/assets/v0.2.0, and writes the feed checks into out/v0.2.0/qa: a copy of each card
// at 360px (a phone feed) and at 180px (a thumbnail), and one sheet of all four at each width.
// A card that breaks a rule in src/social/rules.tsx or src/v020-rules.ts fails here instead of
// rendering.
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
const WIDTHS = [360, 180];
for (const composition of compositions) {
  const output = `${out}${composition.id}.png`;
  await renderStill({serveUrl, composition, output, scale: 2, envVariables, browserExecutable});
  copyFileSync(output, `${published}${composition.id}.png`);
  for (const width of WIDTHS) ffmpeg('-i', output, '-vf', `scale=${width}:-1:flags=lanczos`, `${qa}${composition.id}-${width}.png`);
  console.log(`${composition.id}: rules passed, rendered at 3200×1800, ${WIDTHS.join('px and ')}px wide.`);
}
for (const width of WIDTHS) {
  const sheet = `${qa}dowel-v020-check-sheet-${width}.png`;
  ffmpeg(...compositions.flatMap(({id}) => ['-i', `${qa}${id}-${width}.png`]), '-filter_complex', `vstack=inputs=${compositions.length}`, sheet);
  console.log(`wrote ${sheet}`);
}
