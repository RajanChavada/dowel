#!/usr/bin/env node
// Checks that the v0.2.0 layout rules (src/v020-rules.ts) refuse what they are there to refuse:
// a small lead number, a wall of terminal text, small terminal type, and text dowel did not
// print. Each case is a render that must fail. Exits 1 when one gets through.
//
//   node video/scripts/check-v020-rules.mjs
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const {outputFiles} = await build({entryPoints: [path('../src/v020-rules.ts')], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error'});
const {checkHero, proofRows, RULES} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const {V020: V} = await import('../src/data/v020.ts');

const {rows, card} = RULES.proof;
const COLS = 49; // a card's terminal at 48px
const CASES = [
  ['a 159px lead number', () => checkHero(RULES.hero - 1), /floor is 160px/],
  ['terminal type at 47px', () => proofRows([V.seam.collision], COLS, card - 1, card), /floor is 48px/],
  ['two errors in one block, 7 rows', () => proofRows([V.seam.collision, V.seam.migrationDup], COLS, card, card), /shows 3 at most/],
  ['a line dowel did not print', () => proofRows(['error CTX_SEAM_COLLISION: caught'], COLS, card, card), /not in the capture/],
];
for (const [what, run, why] of CASES) {
  assert.throws(run, why, `not refused: ${what}`);
  console.log(`refused: ${what}`);
}
// And what the cards show gets through, on the rows they show it on.
assert.equal(checkHero(240), 240);
const shown = [V.audit.brokenPath.trimStart(), V.shell.held, V.seam.collision].map((line) => proofRows([line], COLS, card, card).flat());
assert.deepEqual(shown.map((block) => block.length), [1, 3, 3]);
assert.ok(shown.every((block) => block.length <= rows));
for (const block of shown) console.log(`allowed, ${block.length} of ${rows} rows: ${block.join(' / ')}`);
console.log('The v0.2.0 layout rules hold.');
