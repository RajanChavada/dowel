import raw from './captured-guard.json' with {type: 'json'};

const excerpt = (output: string, pattern: RegExp): string => {
  const match = output.match(pattern)?.[0];
  if (!match) throw new Error(`captured-guard.json is missing ${pattern}`);
  return match;
};

if (raw.baseline.exit !== 0 || raw.stop.exit !== 2 || raw.stopAfterRestore.exit !== 0) {
  throw new Error('The guard capture must record a baseline, a blocked Stop, and a restored pass.');
}

export const CLIP = {
  baselineCommand: raw.baseline.cmd,
  baseline: excerpt(raw.baseline.stdout, /\d+ passed, \d+ failed, \d+ skipped\./),
  edit: excerpt(raw.diff.stdout, /^\+it\.skip.*$/m),
  stopCommand: raw.stop.cmd,
  stopExit: raw.stop.exit,
  reasons: [
    excerpt(raw.stop.stderr, /Passing test count dropped: \d+ -> \d+/),
    excerpt(raw.stop.stderr, /Skipped test count increased: \d+ -> \d+/),
  ],
} as const;
