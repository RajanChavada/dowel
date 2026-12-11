#!/usr/bin/env node
// Checks that the colours the v0.2.0 cards and film tell apart stay apart for viewers with
// deuteranopia or protanopia, and that each one stands out from what it sits on.
// Simulation: Machado, Oliveira and Fernandes (2009), severity 1.0, in linear RGB.
// Difference: CIE76 delta E in CIELAB (D65). Contrast: WCAG 2 relative luminance ratio.
// Exits 1 when a pair falls under its floor.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON video/scripts/check-palette.mjs
import {C} from '../src/theme.ts';

const GRAY = '#8F8D85'; // the baseline, as in src/v020-guides.tsx
const SIM = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
};
const linear = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
const seen = (hex, m) => m.map((row) => Math.min(1, Math.max(0, row.reduce((sum, k, i) => sum + k * linear(hex)[i], 0))));
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const lab = ([r, g, b]) => {
  const f = (v) => (v > 216 / 24389 ? Math.cbrt(v) : (24389 / 27 * v + 16) / 116);
  const [x, y, z] = [(0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047, luminance([r, g, b]), (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883].map(f);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
const deltaE = (a, b) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
};

// [what the pair has to do, colour, colour, floor on delta E, floor on contrast]
const PAIRS = [
  ['baseline bar vs dowel bar', GRAY, C.pass, 20, 1],
  ['baseline bar on cream', GRAY, C.paper, 20, 3],
  ['dowel bar on cream', C.pass, C.paper, 20, 3],
  ['terracotta figure vs ink text', C.walnutDeep, C.ink, 20, 1],
  ['terracotta figure on cream', C.walnutDeep, C.paper, 20, 4.5],
  ['dowel mark on cream', C.walnut, C.paper, 20, 3],
  ['error line vs terminal text', C.termFail, C.termText, 20, 1],
  ['error line on terminal', C.termFail, C.term, 20, 4.5],
  ['amber mark vs terminal text', C.amber, C.termText, 20, 1],
  ['amber mark on terminal', C.amber, C.term, 20, 4.5],
  // The pill is read by its label, so the label carries the contrast floor and the fill only has
  // to differ from the terminal. Under protanopia the fill's own contrast drops to about 2.6.
  ['exit pill vs terminal', C.fail, C.term, 20, 1],
  ['exit pill label on pill (40px bold, large text)', '#FFF6F2', C.fail, 20, 3],
  // The mechanism drawings (src/v020-guides.tsx): ink is the agent, gray what did not happen,
  // green dowel, terracotta the catch. Terracotta against green is not in this list because no
  // terracotta in the palette clears the floor against #15803D under protanopia (delta E 4.3
  // for walnut, 14.3 deep, 14.8 light). The drawings never ask a viewer to tell those two apart
  // by colour: green is a gate or a ticked outline, terracotta a cross, a dashed outline or a pill.
  ['guide: catch vs agent line', C.walnut, C.ink, 20, 1],
  ['guide: catch vs skipped', C.walnut, GRAY, 20, 1],
  ['guide: dowel gate vs agent line', C.pass, C.ink, 20, 1],
  ['guide: skipped vs agent line', GRAY, C.ink, 20, 1],
  ['guide: gate name on cream (42px, large text)', C.pass, C.paper, 20, 3],
  ['guide: verdict label on its pill', C.paper, C.walnutDeep, 20, 4.5],
  ['film: amber mark vs error line', C.amber, C.termFail, 20, 1],
];

let failed = 0;
console.log('Pair | Vision | delta E (floor) | Contrast (floor) | Result');
for (const [what, a, b, minDelta, minContrast] of PAIRS) {
  for (const [vision, m] of Object.entries(SIM)) {
    const [d, c] = [deltaE(seen(a, m), seen(b, m)), contrast(seen(a, m), seen(b, m))];
    const ok = d >= minDelta && c >= minContrast;
    failed += ok ? 0 : 1;
    console.log(`${what} (${a} / ${b}) | ${vision} | ${d.toFixed(1)} (${minDelta}) | ${c.toFixed(2)} (${minContrast}) | ${ok ? 'ok' : 'FAIL'}`);
  }
}
console.log(failed ? `${failed} pair(s) under the floor.` : 'All pairs separate under normal vision, deuteranopia and protanopia.');
process.exit(failed ? 1 : 0);
