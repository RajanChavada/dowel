#!/usr/bin/env node
// The versioned mockup of the v0.1.3 owner film and cards, for review before any full render.
// Everything goes into out/v0.1.3-owner/<label>. The label must be new: it is reserved before
// anything is written, so earlier mockups and films stay as they were. Nothing is copied anywhere
// else.
//
//   cards/<id>.png                 the card at its native 1600x900
//   cards/<id>-360.png             what a 360px-wide phone feed shows
//   cards-phone-sheet.png          the five 360px cards, stacked
//   film/<cut>/<moment>.png        1920x1080 stills: frame 0, each beat's hold, the moves between
//                                  beats and the last frame (src/owner-timeline.ts, STILLS)
//   film/<cut>/<moment>-360.png    each still at 360px
//   film/<cut>-phone-sheet.png     the cut's stills at 360px, stacked
//
// A card or a film that breaks a rule (src/social/rules.tsx, src/data/owner.ts) fails here.
//
//   node scripts/owner-preview.mjs mockup-1                     all five cards and all six cuts (or: mockup-1 all)
//   node scripts/owner-preview.mjs mockup-2 cards DowelOwner    only these
// Env: REMOTION_FONTS=local for the bundled fonts, BROWSER=/path/to/chrome-headless-shell.
import {bundle} from '@remotion/bundler';
import {getCompositions, renderStill} from '@remotion/renderer';
import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CUTS = ['DowelOwner', 'DowelOwnerTypewriter', 'DowelOwnerTypewriterMoving', 'DowelOwnerLong', 'DowelOwnerTypewriterLong', 'DowelOwnerTypewriterMovingLong'];
const fail = (message) => {
  console.error(`owner-preview: ${message}`);
  process.exit(1);
};

// Everything is checked before the label is reserved, and the label before anything is written.
const [label, ...named] = process.argv.slice(2);
if (!label) fail('usage: node scripts/owner-preview.mjs <new label> [all | cards | <cut> ...]');
if (!/^[A-Za-z0-9][\w.-]*$/.test(label)) fail(`label "${label}": use a plain new name that starts with a letter or a number`);
if (named.includes('all') && named.length > 1) fail('all makes the cards and every cut; give it alone or name what to make');
named.forEach((id, i) => {
  if (id !== 'all' && id !== 'cards' && !CUTS.includes(id)) fail(`unknown "${id}"; give cards or a cut: ${CUTS.join(' ')}`);
  if (named.indexOf(id) !== i) fail(`${id} is named twice`);
});
const only = named.filter((id) => id !== 'all');
const want = (id) => only.length === 0 || only.includes(id);
const out = path.join(root, 'out', 'v0.1.3-owner', label);
mkdirSync(path.dirname(out), {recursive: true});
try {
  mkdirSync(out);
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  fail(`${path.relative(root, out)} exists. Pick a new label; earlier mockups and films are kept as they are.`);
}

const envVariables = process.env.REMOTION_FONTS ? {REMOTION_FONTS: process.env.REMOTION_FONTS} : {};
const browserExecutable = process.env.BROWSER || null;
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const phone = (still) => {
  const small = still.replace(/\.png$/, '-360.png');
  ffmpeg('-i', still, '-vf', 'scale=360:-1:flags=lanczos', '-frames:v', '1', small);
  return small;
};
const sheet = (stills, output) => {
  if (stills.length === 1) ffmpeg('-i', stills[0], output);
  else ffmpeg(...stills.flatMap((still) => ['-i', still]), '-filter_complex', `vstack=inputs=${stills.length}`, output);
  console.log(`wrote ${path.relative(root, output)}`);
};
const load = async (entry) => {
  const serveUrl = await bundle({entryPoint: path.join(root, entry)});
  return {serveUrl, compositions: await getCompositions(serveUrl, {envVariables, browserExecutable})};
};

if (want('cards')) {
  const dir = path.join(out, 'cards');
  mkdirSync(dir, {recursive: true});
  const {serveUrl, compositions} = await load('src/social/owner-index.tsx');
  const small = [];
  for (const composition of compositions) {
    const output = path.join(dir, `${composition.id}.png`);
    await renderStill({serveUrl, composition, output, envVariables, browserExecutable});
    small.push(phone(output));
    console.log(`${composition.id}: rules passed, ${composition.width}x${composition.height} and 360px`);
  }
  sheet(small, path.join(out, 'cards-phone-sheet.png'));
}

const films = only.length === 0 || only.some((id) => id !== 'cards') ? await load('src/owner-index.tsx') : {compositions: []};
if (films.serveUrl && films.compositions.map((c) => c.id).sort().join() !== [...CUTS].sort().join()) fail(`src/owner-index.tsx registers ${films.compositions.map((c) => c.id).join(' ')}, not the six cuts this script knows`);
const {serveUrl} = films;
for (const composition of films.compositions.filter((c) => want(c.id))) {
  const dir = path.join(out, 'film', composition.id);
  mkdirSync(dir, {recursive: true});
  const small = [];
  for (const [moment, frame] of Object.entries(composition.props.stills)) {
    const output = path.join(dir, `${moment}.png`);
    await renderStill({serveUrl, composition, frame, output, envVariables, browserExecutable});
    small.push(phone(output));
  }
  console.log(`${composition.id}: ${small.length} stills of ${composition.durationInFrames} frames`);
  sheet(small, path.join(out, 'film', `${composition.id}-phone-sheet.png`));
}
