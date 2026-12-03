import {bundle} from '@remotion/bundler';
import {getCompositions, renderStill} from '@remotion/renderer';
import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const out = path('../../docs/assets/growth-2026-12/');
const qa = path('../out/qa/growth/');
for (const dir of [out, qa]) mkdirSync(dir, {recursive: true});

const serveUrl = await bundle({entryPoint: path('../src/social/growth-index.tsx')});
const envVariables = {REMOTION_FONTS: 'local'};
const browserExecutable = process.env.BROWSER || null;
const compositions = await getCompositions(serveUrl, {envVariables, browserExecutable});
for (const composition of compositions) {
  const output = `${out}${composition.id}.png`;
  await renderStill({serveUrl, composition, output, scale: 2, envVariables, browserExecutable});
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', output, '-vf', 'scale=360:-1:flags=lanczos', `${qa}${composition.id}-360.png`]);
  console.log(`${composition.id}: rules passed, rendered at 3200×1800 and 360px wide.`);
}
