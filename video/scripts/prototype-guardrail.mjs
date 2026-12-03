import {bundle} from '@remotion/bundler';
import {renderStill, selectComposition} from '@remotion/renderer';
import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const out = path('../out/qa/clip-prototype/');
mkdirSync(out, {recursive: true});
const serveUrl = await bundle({entryPoint: path('../src/guardrail-index.tsx')});
const envVariables = {REMOTION_FONTS: 'local'};
const browserExecutable = process.env.BROWSER || null;

for (const layout of ['full', 'dock']) {
  const inputProps = {layout};
  const composition = await selectComposition({serveUrl, id: 'dowel-guardrail-clip', inputProps, browserExecutable, envVariables});
  for (const frame of [120, 390, 720]) {
    const name = `${out}${layout}-${frame}`;
    await renderStill({serveUrl, composition, inputProps, browserExecutable, envVariables, frame, output: name + '.png'});
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', name + '.png', '-vf', 'scale=360:-1:flags=lanczos', name + '-360.png']);
    console.log(`Rendered ${layout} frame ${frame} at 1920px and 360px.`);
  }
}
