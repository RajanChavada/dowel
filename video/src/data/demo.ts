/**
 * Everything the terminal prints in the film, read from captured-demo.json.
 *
 * That file is written by scripts/capture-demo.mjs, which runs a real two-agent dowel swarm
 * on a throwaway repo. Nothing here rewrites a line: it only picks lines out of the capture.
 * If an expected line is missing the render fails and says which, so the film can never show
 * CLI output that dowel, git or tsc did not print.
 */
import raw from './captured-demo.json';

type Step = {cmd: string; cwd: string; stdout: string; stderr: string; exit: number | null};

const fail = (what: string): never => {
  throw new Error(`[dowel-video] captured-demo.json: ${what}. Re-run video/scripts/capture-demo.mjs.`);
};
const lines = (text: string): string[] => text.replace(/\n+$/, '').split('\n');
const find = (step: Step, pattern: RegExp, what: string): string => lines(step.stdout).find((l) => pattern.test(l)) ?? fail(`no ${what} in the output of \`${step.cmd}\``);
/** The added or removed lines of a `git diff`, exactly as git printed them. */
const changed = (step: Step, sign: '+' | '-', pattern: RegExp, what: string): string =>
  lines(step.stdout).find((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3)) && pattern.test(l)) ?? fail(`no ${what} in \`${step.cmd}\` (${step.cwd})`);
const exit = (step: Step, expected: number, what: string): number => (step.exit === expected ? expected : fail(`${what} exited ${String(step.exit)}, expected ${expected}`));
const branches = (cmd: string): {data: string; api: string} => {
  const m = /git merge (\S+) (\S+)/.exec(cmd);
  return m ? {data: m[1], api: m[2]} : fail(`cannot read the branch names from \`${cmd}\``);
};

const without = raw.without as Record<string, Step>;
const dowel = raw.withDowel as unknown as Record<string, Step>;

// The Stop-hook block: what dowel wrote to stderr from "[dowel]" on. Node's own warnings are not dowel's output.
const stopErr = dowel.stopApi.stderr;
const blockStart = stopErr.indexOf('[dowel]');
if (blockStart < 0) fail('the api Stop hook printed no [dowel] block');
const block = lines(stopErr.slice(blockStart)).filter((l) => !/^\(node:\d+\)|^\(Use `node --trace-warnings/.test(l));
const SNIPPET_HEAD = /\(owned by the \S+ agent\) currently reads:$/;
const SNIPPET_LINE = /^\s+\d+ \| /;
const headIndex = block.findIndex((l) => SNIPPET_HEAD.test(l));
if (headIndex < 0) fail("the Stop-hook block has no peer snippet (\"... (owned by the data agent) currently reads:\")");
const snippetLines: string[] = [];
for (let i = headIndex + 1; i < block.length && SNIPPET_LINE.test(block[i]); i++) snippetLines.push(block[i]);
if (snippetLines.length === 0) fail('the peer snippet has no code lines');
// The block opens with one paragraph. The film shows its first sentence and elides the rest.
const firstSentence = block[0].split(/(?<=\.) /)[0];
/** The field data added, read off its diff: the peer snippet line that holds it is the one to point at. */
const newField = /^\+\s*([A-Za-z_$][\w$]*)/.exec(changed(dowel.dataDiff, '+', /amount/, 'added line'))?.[1] ?? fail("cannot read the new field name from data's diff");

/** The one snippet line the catch points at: the line of the other agent's file that holds the new field. */
const snippetHit = snippetLines.find((l) => l.includes(newField)) ?? fail(`the peer snippet has no line with "${newField}"`);
const owns = (cmd: string): string => /--owns (\S+)/.exec(cmd)?.[1] ?? fail(`no --owns in \`${cmd}\``);

/** True when the Stop hook let an agent finish and said nothing: a passing seam check adds no text to the agent's context. */
const silentPass = (step: Step): boolean => step.exit === 0 && step.stdout.trim() === '' && !step.stderr.includes('[dowel]');
const TSC_ERROR = /error TS\d+/;

export const DEMO = {
  capturedAt: raw.capturedAt,
  seamCommand: raw.seamCommand,

  without: {
    branches: branches(without.merge.cmd),
    dataDel: changed(without.dataDiff, '-', /amount/, 'removed line'),
    dataAdd: changed(without.dataDiff, '+', /amount/, 'added line'),
    apiAdd: changed(without.apiDiff, '+', /return /, 'added return line'),
    localCmd: without.dataLocal.cmd,
    dataLocalExit: exit(without.dataLocal, 0, "data's local typecheck"),
    apiLocalExit: exit(without.apiLocal, 0, "api's local typecheck"),
    mergeCmd: without.merge.cmd,
    mergeError: find(without.merge, TSC_ERROR, 'tsc error'),
    mergeExit: exit(without.merge, 2, 'the merge and typecheck without dowel'),
  },

  dowel: {
    branches: branches(dowel.merge.cmd),
    spawnData: dowel.spawnData.cmd,
    spawnApi: dowel.spawnApi.cmd,
    owns: {data: owns(dowel.spawnData.cmd), api: owns(dowel.spawnApi.cmd)},
    dataDel: changed(dowel.dataDiff, '-', /amount/, 'removed line'),
    dataAdd: changed(dowel.dataDiff, '+', /amount/, 'added line'),
    apiAdd: changed(dowel.apiDiff, '+', /return /, 'added return line'),
    stopCmd: dowel.stopApi.cmd,
    stopDataSilent: silentPass(dowel.stopData) || fail("data's Stop hook was expected to pass silently"),
    stopApiExit: exit(dowel.stopApi, 2, "api's Stop hook"),
    block: {
      firstSentence,
      elided: block[0].length > firstSentence.length,
      error: block.find((l) => TSC_ERROR.test(l)) ?? fail('the Stop-hook block has no compiler error'),
      snippetHead: block[headIndex],
      snippetLines,
      snippetHit,
      newField,
    },
    fixDel: changed(dowel.fixDiff, '-', /return /, 'removed line'),
    fixAdd: changed(dowel.fixDiff, '+', /return /, 'added line'),
    stopAfterFixSilent: silentPass(dowel.stopApiAfterFix) || fail("api's second Stop was expected to pass silently"),
    mergeCmd: dowel.merge.cmd,
    mergeExit: exit(dowel.merge, 0, 'the merge and typecheck with dowel'),
    mergeErrors: lines(dowel.merge.stdout + dowel.merge.stderr).filter((l) => TSC_ERROR.test(l)).length,
  },
} as const;

/**
 * Staged, not captured: no Claude session was recorded, so the labels on an agent's steps stand
 * in for one. "tsc passed" reports a captured exit code (each branch's own `npx tsc --noEmit`
 * exited 0). Every command, diff line, error and snippet next to them is from the capture.
 */
export const STAGED = {
  done: 'tsc passed \u00b7 Done',
  stopLabel: 'Stop hook',
  stopPassed: 'Stop hook exit 0 \u00b7 Done',
  apiFixTool: 'Update(src/api/refund.ts)',
  shellTitle: 'Terminal \u00b7 you',
} as const;

// Captions are one sentence to a line, two lines at most, each under 42 characters: the usual subtitle limit.
export const COPY = {
  caption1: ["Each agent's typecheck passes.", 'Both say done.'],
  caption2: ['Merged together, it breaks.', "Now it's your bug."],
  caption3: ['Same task, with dowel.', 'Each agent owns a folder.'],
  caption4: ['The api agent tries to finish\u2026'],
  caption5a: ['Before it can say done,', 'dowel test-merges both agents.'],
  caption5b: ['Blocked before done,', "with the other agent's new type attached."],
  caption6: ['The api agent fixes its own file.', 'Zero babysitting.'],
  caption7: ['Same merge.', 'Now it compiles.'],
  // The same captions, broken for the column beside a docked terminal (the moving cut): 19 characters a line at most.
  side: {
    caption2: ['Merged together,', 'it breaks.', "Now it's", 'your bug.'],
    caption6: ['The api agent fixes', 'its own file.', 'Zero babysitting.'],
    caption7: ['Same merge.', 'Now it compiles.'],
  },
  note: 'verbatim dowel & tsc output',
  statLabel: 'Parallel merges that compiled',
  statWithout: 'without dowel',
  statWith: 'with dowel',
  statE2e: 'Hidden E2E tests at merge:',
  statRun: (trials: number): string => `Claude Opus 5.5 (${trials} paired runs)`,
  headline: "Agents can't say done until it's true.",
  subline: 'Seam checks \u00b7 enforced repo rules \u00b7 test-count guard \u00b7 blocks Bash workarounds',
  install: 'github.com/RajanChavada/dowel',
  footer: 'Auto-block in Claude Code \u00b7 Codex & Cursor via MCP \u00b7 github.com/RajanChavada/dowel',
} as const;
