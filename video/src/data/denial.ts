import raw from './captured-denial.json' with {type: 'json'};

const take = (output: string, pattern: RegExp) => {
  const result = output.match(pattern)?.[0];
  if (!result) throw new Error(`Missing denial capture excerpt: ${pattern}`);
  return result;
};

if ([raw.first, raw.repeat, raw.workaround].some((step) => step.exit !== 2 || step.stderr.includes('Fix:'))) {
  throw new Error('Expected hint-free exit 2 in each denial capture.');
}

export const DENIAL = {
  first: {
    cmd: raw.first.cmd,
    exit: raw.first.exit,
    rule: take(raw.first.stderr, /^DENIED [^\n]+?:\d+/m),
    message: take(raw.first.stderr, /(?<=\u2014 )[^\n]+/),
  },
  repeat: {
    cmd: raw.repeat.cmd,
    exit: raw.repeat.exit,
    output: take(raw.repeat.stderr, /REPEAT DENIAL \(attempt \d+,/),
  },
  workaround: {
    cmd: raw.workaround.cmd,
    shell: raw.shell,
    exit: raw.workaround.exit,
    rule: take(raw.workaround.stderr, /has an open denial;/),
    result: take(raw.workaround.stderr, /is blocked \(attempt \d+\)\./),
  },
} as const;
