/**
 * Everything the v0.2.0 cards and film show, read from two files:
 *   captured-v020.json    what dowel v0.2.0 printed (scripts/capture-v020.mjs, a real run)
 *   v020-benchmarks.json  the measured numbers (scripts/v020-benchmarks.mjs, read from the tag)
 * Nothing here rewrites a line: it only picks lines out. A missing line fails the render.
 */
import raw from './captured-v020.json' with {type: 'json'};
import bench from './v020-benchmarks.json' with {type: 'json'};

const fail = (what: string): never => {
  throw new Error(`[dowel-v020] ${what}. Re-run video/scripts/capture-v020.mjs.`);
};
const line = (text: string, pattern: RegExp, what: string): string => text.split('\n').find((l) => pattern.test(l)) ?? fail(`no ${what} in the capture`);
const token = (text: string, pattern: RegExp, what: string): string => pattern.exec(text)?.[0] ?? fail(`no ${what} in "${text}"`);
const exit = (step: {exit: number | null}, expected: number, what: string): number => (step.exit === expected ? expected : fail(`${what} exited ${String(step.exit)}, expected ${expected}`));

if (raw.version !== '0.2.0' || bench.source.tag !== 'v0.2.0') fail('the capture and the benchmarks must both be v0.2.0');

const {audit, shell, seam} = raw;
const brokenPath = line(audit.write.stdout, / broken path /, 'broken path');
const candidate = line(audit.write.stdout, / enforceable .* written: /, 'written candidate');
const collision = line(seam.stopOrders.stderr, /error CTX_SEAM_COLLISION:/, 'collision');
const editDenied = line(shell.edit.stderr, /^DENIED \[/, 'edit denial');
const held = line(shell.postTool.stderr, /a shell command changed it and the violation is still there/, 'effect denial');
const ledgerSource = shell.ledger.at(-1)?.source ?? fail('the denial ledger is empty');
if (shell.ledger[0].sha !== shell.pinnedSha256 || shell.rewrittenSha256 === shell.pinnedSha256) fail('the denial did not pin the sha256 of the file it denied');
if (seam.tscRunsAtClash !== 0 || seam.tscRunsAfterFix < 1) fail('the compiler was expected to run only after the clash was fixed');

export const V020 = {
  version: `v${raw.version}`,
  audit: {
    cmd: audit.write.cmd,
    brokenPath,
    /** The file that was audited. */
    source: token(brokenPath, /\S+(?=:\d+ )/, 'audited file'),
    /** The path AGENTS.md names that is not in the repo: the one thing to look at. */
    stalePath: token(brokenPath, /\S+$/, 'stale path'),
    candidate,
    /** The check the audit wrote from a rule in AGENTS.md. */
    checkId: token(candidate, /(?<= enforceable\s+)[\w-]+/, 'check id'),
    deadCheck: line(audit.write.stdout, / dead check /, 'dead check'),
    severityCmd: audit.severity.cmd,
    severity: line(audit.severity.stdout, /^severity: warning$/, 'warning severity'),
  },
  shell: {
    added: line(shell.diff.stdout, /^\+ .*console\.log/, 'added line'),
    /** The edit denial up to its location. The message after the CLI's separator is elided. */
    editDenied: token(editDenied, /^DENIED \[[\w-]+\] \S+:\d+/, 'denied rule and location'),
    editCmd: shell.edit.cmd,
    editExit: exit(shell.edit, 2, 'the edit hook'),
    workaround: shell.ran.cmd,
    workaroundTool: token(shell.ran.cmd, /python3 -c/, 'python3 -c'),
    preToolExit: exit(shell.preTool, 0, 'PreToolUse on the workaround'),
    hookCmd: shell.postTool.cmd,
    hookExit: exit(shell.postTool, 2, 'PostToolUse after the workaround'),
    held,
    /** What the hook saw: the one clause to look at. */
    heldClause: token(held, /a shell command changed it/, 'what the hook saw'),
    ledgerSource: ledgerSource === 'shell-workaround' ? ledgerSource : fail(`the ledger recorded ${ledgerSource}`),
    /** The file the edit was denied on, and the tool that was denied. */
    file: shell.ledger[0].path,
    deniedTool: shell.ledger[0].tool,
  },
  seam: {
    lanes: [seam.spawnOrders, seam.spawnRefunds].map((step) => ({
      agent: token(step.cmd, /(?<=spawn )\w+/, 'agent name'),
      branch: token(step.stdout, /(?<=\(branch )[^)]+/, 'branch'),
      zeroConfig: !step.cmd.includes('--owns') || fail('the lanes were expected to spawn without --owns'),
    })),
    statusCmd: seam.ordersStatus.cmd,
    changed: [seam.ordersStatus, seam.refundsStatus].map((step) => line(step.stdout, /^ M /, 'modified file')),
    sharedFile: token(collision, /^[^(]+/, 'shared file'),
    stopCmd: seam.stopOrders.cmd,
    stopExit: exit(seam.stopOrders, 2, "the orders lane's Stop"),
    /** The block's opening clause, as printed. The rest of the paragraph is elided. */
    head: token(seam.stopOrders.stderr, /^\[dowel\] Before anything was typechecked,/, 'pre-compile header'),
    collision,
    collisionCode: token(collision, /CTX_SEAM_COLLISION/, 'collision code'),
    migrationDup: line(seam.stopOrders.stderr, /error CTX_SEAM_MIGRATION_DUP:/, 'duplicate migration'),
    tscRunsAtClash: seam.tscRunsAtClash,
    /** The compiler the seam would have started. */
    compiler: token(seam.seamCommand, /^\w+/, 'compiler name'),
  },
} as const;

export const BENCH = bench;

/**
 * A stat goes on one card and no other: taking it twice fails the render. The film is not a
 * card and reads BENCH directly.
 */
const taken = new Set<string>();
const once = <T>(name: string, value: T): T => {
  if (taken.has(name)) throw new Error(`[dowel-social] the stat "${name}" is already on another card`);
  taken.add(name);
  return value;
};
export const CARD_STATS = {
  audit: {repos: once('audit repos', bench.audit.repos), paths: once('audit paths', bench.audit.paths)},
  shell: once('shell routes', bench.shell),
  seam: {tscRuns: once('tsc runs at the clash', seam.tscRunsAtClash)},
  perf: {
    files: once('repo files', bench.hooks.files),
    nodeStart: once('Node start median', bench.hooks.nodeStart.median),
    preTool: once('PreToolUse median', bench.hooks.preTool.median),
    stopWarm: once('warm Stop median', bench.hooks.stopWarm.median),
    audit: once('audit median', bench.audit.median),
    joins: once('swarm joins', bench.joins),
  },
} as const;

const strings = (value: unknown): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []);
const CAPTURED = strings(raw);
/** Text that is in the capture word for word, or the render fails. A cut-down line is still a run of what dowel printed. */
export const verbatim = (text: string): string => (CAPTURED.some((printed) => printed.includes(text)) ? text : fail(`"${text}" is not in the capture`));
