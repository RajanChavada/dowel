/**
 * What dowel's test-count guard printed, read from captured-guard.json (written by
 * scripts/capture-guard.mjs from a real run). The guardrail card shows these lines verbatim.
 */
import raw from './captured-guard.json';

const fail = (message: string): never => {
  throw new Error(`[dowel-social] captured-guard.json: ${message}. Re-run scripts/capture-guard.mjs.`);
};
const lines = (text: string): string[] => text.split('\n');

if (raw.baseline.exit !== 0) fail('the baseline run did not pass');
if (raw.stop.exit !== 2) fail(`the Stop hook exited ${raw.stop.exit}, expected 2`);
if (raw.stopAfterRestore.exit !== 0) fail('the Stop hook still blocked after the test was restored');

const added = lines(raw.diff.stdout).find((l) => l.startsWith('+') && !l.startsWith('+++') && l.includes('.skip(')) ?? fail('the diff has no added .skip line');
const stderr = lines(raw.stop.stderr);
const head = stderr.find((l) => l.startsWith('[dowel]')) ?? fail('the Stop hook printed no [dowel] line');
const reasons = stderr.filter((l) => l.startsWith('  - '));
if (reasons.length !== 2) fail(`expected two reasons under the [dowel] line, found ${reasons.length}`);

/** The first sentence of a line, and whether anything after it was cut. */
const firstSentence = (line: string): {text: string; elided: boolean} => {
  const text = line.split(/(?<=\.) /)[0];
  return {text, elided: text.length < line.length};
};

export const GUARD = {
  capturedAt: raw.capturedAt,
  /** `+it.skip('…', () => {` exactly as `git diff` printed it. */
  added,
  /** The call the agent changed, for the one highlight on the card. */
  skipCall: /\b\w+\.skip\b/.exec(added)?.[0] ?? fail('no .skip call in the added line'),
  stopCmd: raw.stop.cmd,
  stopExit: raw.stop.exit,
  head,
  reasons: reasons.map(firstSentence),
} as const;
