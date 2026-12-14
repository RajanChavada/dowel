/**
 * Everything the v0.1.3 owner film and cards show, read from captured-owner.json
 * (scripts/capture-owner.mjs: a real run of dowel v0.1.3, git and tsc in a throwaway repo).
 * Nothing here rewrites a line: it only picks lines out and checks the results the film rests
 * on. A missing line or a changed result fails the render.
 */
import {RULES} from '../proof-rules';
import {wrap} from '../terminal/text';
import raw from './captured-owner.json' with {type: 'json'};

const fail = (what: string): never => {
  throw new Error(`[dowel-owner] ${what}. Re-run video/scripts/capture-owner.mjs.`);
};
type Step = {readonly cmd: string; readonly stdout: string; readonly stderr?: string; readonly exit: number | null};
const lines = (text: string): string[] => text.split('\n').filter((l) => l.length > 0);
const line = (text: string, pattern: RegExp, what: string): string => lines(text).find((l) => pattern.test(l)) ?? fail(`no ${what} in the capture`);
/** The first group of `pattern` in `text`. */
const token = (text: string, pattern: RegExp, what: string): string => pattern.exec(text)?.[1] ?? fail(`no ${what} in "${text}"`);
const exit = (step: Step, expected: number, what: string): number => (step.exit === expected ? expected : fail(`${what} exited ${String(step.exit)}, expected ${expected}`));
const silent = (step: Step, what: string): Step => (step.stdout + (step.stderr ?? '') === '' ? step : fail(`${what} printed output`));
/** The + and - lines of a diff, without its headers. */
const diffLines = (step: Step): string[] => lines(step.stdout).filter((l) => /^[+-](?![+-]{2} )/.test(l));
const DIAGNOSTIC = /^\S+\(\d+(?:,\d+)?\): error TS\d+: /;

if (raw.version !== '0.1.3') fail('the capture must be of dowel 0.1.3');
const {without: W, dowel: D, repair: R} = raw;

// ---- Without dowel: each branch passes its own typecheck, Git merges, the same tsc fails -------
exit(W.api.tsc, 0, "api's own typecheck");
exit(W.client.tsc, 0, "client's own typecheck");
exit(W.merge, 0, 'git merge');
silent(W.merge, 'git merge');
exit(W.tsc, 2, 'the merged typecheck');
const mergeErrors = lines(W.tsc.stdout).filter((l) => DIAGNOSTIC.test(l));
if (mergeErrors.length !== 1) fail(`the merged typecheck printed ${mergeErrors.length} errors, expected 1`);
if (!mergeErrors[0].includes(': error TS2305: ')) fail(`the merged typecheck printed "${mergeErrors[0]}", expected TS2305`);

// ---- With dowel: who received what ------------------------------------------------------------
const agent = (step: Step) => ({name: token(step.stdout, /as agent "([^"]+)"/, 'agent name'), owns: token(step.stdout, /^ {2}Owns +: (.+)$/m, 'owned path')});
const API = agent(D.join.api);
const CLIENT = agent(D.join.client);
if (D.roster.api[0] !== API.owns || D.roster.client[0] !== CLIENT.owns) fail('the roster does not match the join output');
const stopClient = D.stop.client;
exit(stopClient, 2, "the client's Stop");
silent(D.stop.api, "the api agent's Stop");
exit(D.stop.api, 0, "the api agent's Stop");
const routed = lines(stopClient.stderr).filter((l) => DIAGNOSTIC.test(l));
if (routed.length !== 1) fail(`the client received ${routed.length} errors, expected 1`);
// The hook's own end records agree with what was printed: both checked, one error to client, none to api, nothing skipped.
const {api: checkedApi, client: checkedClient} = D.checked;
if (!checkedApi.seamChecked || !checkedClient.seamChecked) fail('a Stop did not run the seam check');
if (checkedClient.seamErrors !== routed.length || checkedApi.seamErrors !== 0) fail('the hook records do not match the routed errors');
if (checkedApi.skipped !== null || checkedClient.skipped !== null) fail('a Stop skipped a check');
if (!D.oneRound.api || !D.oneRound.client) fail('each agent was expected to use its one repair round');
const peerHead = line(stopClient.stderr, /\(owned by the \S+ agent\) currently reads:$/, 'peer file heading');
const peerLine = line(stopClient.stderr, /^ {4}\d+ \| /, 'peer file line');
const missing = token(routed[0], /has no exported member '([^']+)'/, 'missing export');
const survivor = token(peerLine, /export const ([A-Za-z_$][\w$]*)/, 'surviving export');
if (token(peerHead, /^ {2}(\S+) /, 'peer file') !== raw.files.routes || token(peerHead, /owned by the (\S+) agent/, 'peer owner') !== API.name) fail('the peer detail is not the api agent\'s file');
if (token(routed[0], /^([^(]+)\(/, 'routed file') !== raw.files.client || raw.files.client !== CLIENT.owns) fail('the routed error is not in the file the client owns');
// The premise: as text, the client's file starts with the api agent's path, and the next character is a hyphen, not a slash.
if (!raw.files.routes.startsWith(`${API.owns}/`) || !raw.files.client.startsWith(API.owns) || raw.files.client[API.owns.length] !== '-') fail('the two files are not a slash and a hyphen apart');

// ---- The repair: client only, then a fresh merge and the same compiler ------------------------
const repairDiff = diffLines(R.diff);
if (repairDiff.length !== 2 || !repairDiff[0].includes(`{ ${missing} }`) || !repairDiff[1].includes(`{ ${survivor} as ${missing} }`)) fail('the repair is not the client importing the surviving export');
if (!R.apiUnchanged) fail('the api branch moved after its Stop');
exit(R.merge, 0, 'the fresh git merge');
silent(R.merge, 'the fresh git merge');
exit(R.tsc, 0, 'the typecheck of the repaired merge');
silent(R.tsc, 'the typecheck of the repaired merge');
if (R.tsc.cmd !== W.tsc.cmd || R.merge.cmd !== W.merge.cmd) fail('the repaired merge was not checked with the same commands');

export const OWNER = {
  version: `v${raw.version}`,
  files: raw.files,
  /** The agents, in the order they joined, with the path each gave to `--owns`. */
  api: API,
  client: CLIENT,
  without: {
    apiDiff: diffLines(W.api.diff),
    clientDiff: diffLines(W.client.diff),
    ownTsc: {cmd: W.api.tsc.cmd, api: W.api.tsc.exit, client: W.client.tsc.exit},
    merge: {cmd: W.merge.cmd, exit: W.merge.exit},
    tsc: {cmd: W.tsc.cmd, exit: W.tsc.exit, error: mergeErrors[0]},
  },
  dowel: {
    joinCmd: {api: D.join.api.cmd, client: D.join.client.cmd},
    stopCmd: stopClient.cmd,
    exit: {api: D.stop.api.exit, client: stopClient.exit},
    /** Errors each Stop routed, from the hook's end record. */
    errors: {api: checkedApi.seamErrors, client: checkedClient.seamErrors},
    error: routed[0],
    peerHead,
    peerLine,
    missing,
    survivor,
  },
  repair: {
    diff: repairDiff,
    revisions: R.revisions,
    merge: {cmd: R.merge.cmd, exit: R.merge.exit},
    tsc: {cmd: R.tsc.cmd, exit: R.tsc.exit},
  },
} as const;

/** The two files, each with its owner and the length of that owner's `--owns` path. */
export const PATHS = [
  {path: raw.files.routes, owner: API.name, owned: API.owns.length},
  {path: raw.files.client, owner: CLIENT.name, owned: CLIENT.owns.length},
] as const;

const strings = (value: unknown): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []);
const CAPTURED = strings(raw);
/** Text that is in the capture word for word, or the render fails. */
export const verbatim = (text: string): string => (CAPTURED.some((printed) => printed.includes(text)) ? text : fail(`"${text}" is not in the capture`));

/**
 * Terminal lines wrapped to a grid of `cols`, checked against the v0.2.0 layout rules: every line
 * in the capture word for word, type at or above `floor`, three rows at most. A command is drawn
 * after a `$ ` prompt, which is ours. Returns each line's rows.
 */
export const proofRows = (lines: readonly {readonly text: string; readonly prompt?: boolean}[], cols: number, size: number, floor: number): string[][] => {
  if (size < floor) fail(`terminal proof is set at ${size}px; the floor is ${floor}px`);
  const rows = lines.map(({text, prompt}) => wrap([{text: `${prompt ? '$ ' : ''}${verbatim(text)}`, tone: 'bright'}], cols, true).map((row) => row.map((seg) => seg.text).join('')));
  const count = rows.flat().length;
  if (count > RULES.proof.rows) fail(`${count} rows of terminal at ${cols} columns; a card or a beat shows ${RULES.proof.rows} at most`);
  return rows;
};
export {RULES};
