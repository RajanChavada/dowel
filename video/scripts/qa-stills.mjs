// Renders single frames straight from the composition, bundling once.
// Faster than a full render when iterating on layout.
//   node scripts/qa-stills.mjs 1.0 7.9 15.6        (times in seconds)
// Env: REMOTION_FONTS=local to use bundled fonts, BROWSER=/path/to/chrome-headless-shell,
//      COMP=<composition id> for another cut (frames then go to out/qa/<id>).
import {bundle} from '@remotion/bundler';
import {renderStill, selectComposition} from '@remotion/renderer';
import {mkdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const times = process.argv.slice(2).map(Number).filter((n) => Number.isFinite(n));
if (times.length === 0) {
  console.error('usage: node scripts/qa-stills.mjs <seconds> [seconds...]');
  process.exit(1);
}

const envVariables = process.env.REMOTION_FONTS ? {REMOTION_FONTS: process.env.REMOTION_FONTS} : {};
const browserExecutable = process.env.BROWSER || null;
const id = process.env.COMP || 'DowelLaunch';
const outDir = id === 'DowelLaunch' ? join(root, 'out', 'qa') : join(root, 'out', 'qa', id);
mkdirSync(outDir, {recursive: true});

const serveUrl = await bundle({entryPoint: join(root, 'src', 'index.ts')});
const composition = await selectComposition({serveUrl, id, envVariables, browserExecutable});

for (const t of times) {
  const frame = Math.min(composition.durationInFrames - 1, Math.round(t * composition.fps));
  const output = join(outDir, `t${t.toFixed(2)}.png`);
  await renderStill({composition, serveUrl, frame, output, envVariables, browserExecutable});
  console.log(`wrote ${output}`);
}
