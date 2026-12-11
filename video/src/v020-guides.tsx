import React from 'react';
import {MONO, SANS} from './fonts';
import {checkText} from './social/rules';
import {C} from './theme';

/**
 * One drawing per v0.2.0 mechanism, shared by the cards (drawn whole) and the film (drawn on
 * over time). Four colours and what each means, the same in all three:
 *   ink         what the agent does, and the files it touches
 *   gray        the baseline: the thing that did not happen
 *   green       dowel
 *   terracotta  the one thing to look at: the catch
 * Terracotta and green are the same colour to a viewer with protanopia (delta E 4.3, see
 * scripts/check-palette.mjs), so they never draw the same kind of mark. Green is a gate or a
 * ticked outline. Terracotta is a cross, a dashed outline, a verdict pill or the one flagged file.
 * Names in mono are tokens from the capture. Labels in sans are ours.
 */
export const GRAY = '#8F8D85';
const GREEN = C.pass;
const HOT = C.walnut;
const HOT_TEXT = C.walnutDeep;

export const GUIDE = {width: 760, height: 400} as const;
const TYPE = 42;
const CELL = TYPE * 0.6;
const STROKE = 6;
const NODE = {height: 84, pad: 22, radius: 16} as const;
/** Every drawing runs along this line, or hangs off it. */
const AXIS = GUIDE.height / 2;
/** A dowel gate stands across the axis. Its name goes above it and its verdict below. */
const GATE = {top: 100, height: 200, width: 16, name: 62, verdict: 350} as const;

type Progress = number;
const shown = (p: Progress): number => Math.min(1, Math.max(0, p));
const pop = (p: Progress): string => `scale(${0.5 + 0.5 * shown(p)})`;

type LabelProps = {readonly x: number; readonly y: number; readonly text: string; readonly mono?: boolean; readonly color?: string; readonly anchor?: 'start' | 'middle'; readonly opacity?: number};
/** The only way text gets into a drawing. It is held to the cards' type floor. */
const Label: React.FC<LabelProps> = ({x, y, text, mono = false, color = C.ink, anchor = 'start', opacity = 1}) => {
  checkText(text, TYPE, mono ? 'mono' : 'text');
  return (
    <text x={x} y={y} fontFamily={mono ? MONO : SANS} fontSize={TYPE} fontWeight={mono ? 500 : 600} fill={color} textAnchor={anchor} dominantBaseline="central" opacity={opacity} style={{whiteSpace: 'pre'}}>
      {text}
    </text>
  );
};

const nodeWidth = (text: string, extra = 0): number => text.length * CELL + NODE.pad * 2 + extra;
type NodeProps = {readonly x: number; readonly y?: number; readonly text: string; readonly stroke?: string; readonly color?: string; readonly dashed?: boolean; readonly ticked?: boolean; readonly opacity?: number};
/** A file or a check: one token in an outline. Dashed means it is not there. */
const Node: React.FC<NodeProps> = ({x, y = AXIS, text, stroke = C.ink, color = C.ink, dashed = false, ticked = false, opacity = 1}) => {
  const tick = ticked ? 46 : 0;
  return (
    <g opacity={opacity}>
      <rect x={x} y={y - NODE.height / 2} width={nodeWidth(text, tick)} height={NODE.height} rx={NODE.radius} fill={C.paperLift} stroke={stroke} strokeWidth={STROKE} strokeDasharray={dashed ? '18 12' : undefined} />
      {ticked ? <path d={`M ${x + NODE.pad} ${y + 2} l 11 11 l 21 -24`} fill="none" stroke={stroke} strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" /> : null}
      <Label x={x + NODE.pad + tick} y={y} text={text} mono color={color} />
    </g>
  );
};

/** A line that draws on from its start. `head` is where it ends and which way it points. */
const Line: React.FC<{readonly d: string; readonly p?: Progress; readonly stroke?: string; readonly head?: {readonly x: number; readonly y: number}}> = ({d, p = 1, stroke = C.ink, head}) => (
  <g opacity={p > 0 ? 1 : 0}>
    <path d={d} pathLength={1} fill="none" stroke={stroke} strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={1} strokeDashoffset={1 - shown(p)} />
    {head ? <path d={`M ${head.x - 14} ${head.y - 13} L ${head.x} ${head.y} L ${head.x - 14} ${head.y + 13}`} fill="none" stroke={stroke} strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" opacity={shown((p - 0.85) / 0.15)} /> : null}
  </g>
);

/** A cross that breaks the line it sits on. */
const Cross: React.FC<{readonly x: number; readonly y: number; readonly p?: Progress; readonly stroke?: string}> = ({x, y, p = 1, stroke = HOT}) => (
  <g transform={`translate(${x} ${y}) ${pop(p)}`} opacity={shown(p * 3)}>
    <circle r={30} fill={C.paper} />
    <path d="M -15 -15 L 15 15 M 15 -15 L -15 15" fill="none" stroke={stroke} strokeWidth={8} strokeLinecap="round" />
  </g>
);

/** dowel, standing across the axis at `x`. */
const Gate: React.FC<{readonly x: number; readonly name: string; readonly p?: Progress}> = ({x, name, p = 1}) => (
  <g opacity={shown(p)}>
    <rect x={x - GATE.width / 2} y={GATE.top + (1 - shown(p)) * 40} width={GATE.width} height={GATE.height - (1 - shown(p)) * 80} rx={GATE.width / 2} fill={GREEN} />
    <Label x={x} y={GATE.name} text={name} mono color={GREEN} anchor="middle" />
  </g>
);

/** What the gate did, under it. */
const Verdict: React.FC<{readonly x: number; readonly text: string; readonly p?: Progress}> = ({x, text, p = 1}) => (
  <g transform={`translate(${x} ${GATE.verdict}) ${pop(p)}`} opacity={shown(p * 3)}>
    <rect x={-84} y={-32} width={168} height={64} rx={32} fill={HOT_TEXT} />
    <Label x={0} y={0} text={text} color={C.paper} anchor="middle" />
  </g>
);

const Svg: React.FC<{readonly width: number; readonly children: React.ReactNode}> = ({width, children}) => (
  <svg viewBox={`0 0 ${GUIDE.width} ${GUIDE.height}`} width={width} height={(width * GUIDE.height) / GUIDE.width} style={{display: 'block', overflow: 'visible'}}>
    {children}
  </svg>
);

// ---- dowel audit --------------------------------------------------------------------------------

type AuditProps = {
  readonly width?: number;
  /** The file that was audited, the path in it that is not in the repo, and the check it wrote. */
  readonly source: string;
  readonly path: string;
  readonly check: string;
  /** AGENTS.md points at the file. */
  readonly link?: Progress;
  /** The file is not there. */
  readonly broken?: Progress;
  /** A rule becomes a warning check. */
  readonly minted?: Progress;
};
const AUDIT = {stem: 60, branch: 126, top: 70, bottom: 330} as const;

/** AGENTS.md names a file that is not in the repo, and holds a rule that becomes a check. */
export const AuditGuide: React.FC<AuditProps> = ({width = GUIDE.width, source, path, check, link = 1, broken = 1, minted = 1}) => {
  const hot = broken > 0.5;
  return (
    <Svg width={width}>
      <Line d={`M ${AUDIT.stem} ${AXIS - NODE.height / 2} V ${AUDIT.top} H ${AUDIT.branch - 12}`} p={link} stroke={hot ? HOT : C.ink} head={{x: AUDIT.branch - 12, y: AUDIT.top}} />
      <Node x={AUDIT.branch} y={AUDIT.top} text={path} dashed stroke={hot ? HOT : GRAY} color={hot ? HOT_TEXT : C.inkSoft} opacity={shown(link * 2)} />
      <Cross x={AUDIT.stem} y={(AUDIT.top + AXIS - NODE.height / 2) / 2 + 6} p={broken} />

      <Line d={`M ${AUDIT.stem} ${AXIS + NODE.height / 2} V ${AUDIT.bottom} H ${AUDIT.branch - 12}`} p={minted} stroke={GREEN} head={{x: AUDIT.branch - 12, y: AUDIT.bottom}} />
      <Node x={AUDIT.branch} y={AUDIT.bottom} text={check} ticked stroke={GREEN} opacity={shown(minted * 2 - 1)} />
      <Label x={AUDIT.branch + nodeWidth(check, 46) + 20} y={AUDIT.bottom} text="warning check" color={C.inkSoft} opacity={shown(minted * 2 - 1)} />

      <Node x={0} text={source} />
    </Svg>
  );
};

// ---- Shell effect denial ------------------------------------------------------------------------

type ShellProps = {
  readonly width?: number;
  /** The denied tool, the file it was denied on, and the hook's exit code. */
  readonly tool: string;
  readonly file: string;
  readonly exit: number;
  /** The edit sets off for the file. */
  readonly edit?: Progress;
  /** A rule denies it. */
  readonly denied?: Progress;
  /** dowel pins the file's sha256. */
  readonly pinned?: Progress;
  /** The same change goes round, through the shell. */
  readonly detour?: Progress;
  /** The pin holds it. */
  readonly held?: Progress;
};
const SHELL = {cross: 226, leave: 150, dip: 300, gate: 392} as const;

/** A denied edit, the shell route round it, and the pinned sha256 that holds the route. */
export const ShellGuide: React.FC<ShellProps> = ({width = GUIDE.width, tool, file, exit, edit = 1, denied = 1, pinned = 1, detour = 1, held = 1}) => {
  const arrive = SHELL.gate - GATE.width / 2 - 10;
  return (
    <Svg width={width}>
      <Label x={0} y={AXIS - 46} text={tool} />
      <Line d={`M 0 ${AXIS} H ${SHELL.cross - 28}`} p={edit} />
      <Line d={`M ${SHELL.leave} ${AXIS} C ${SHELL.leave} ${AXIS + 62}, ${SHELL.leave + 26} ${SHELL.dip}, ${SHELL.leave + 86} ${SHELL.dip} H 286 C 340 ${SHELL.dip}, 322 ${AXIS}, ${arrive} ${AXIS}`} p={detour} head={{x: arrive, y: AXIS}} />
      <Label x={SHELL.leave + 86} y={SHELL.dip + 46} text="shell" anchor="middle" opacity={shown(detour * 3)} />
      <Cross x={SHELL.cross} y={AXIS} p={denied} stroke={C.ink} />

      <Node x={GUIDE.width - nodeWidth(file)} text={file} />
      <Gate x={SHELL.gate} name="sha256" p={pinned} />
      <Verdict x={SHELL.gate} text={`exit ${exit}`} p={held} />
    </Svg>
  );
};

// ---- Pre-compile seam ---------------------------------------------------------------------------

type SeamProps = {
  readonly width?: number;
  /** The two lanes, the file both changed, the compiler, how often it ran, and the hook's exit code. */
  readonly lanes: readonly [string, string];
  readonly file: string;
  readonly compiler: string;
  readonly runs: number;
  readonly exit: number;
  /** The lanes run in parallel and meet at one file. */
  readonly meet?: Progress;
  /** Both changed it. */
  readonly clash?: Progress;
  /** dowel stands between the file and the compiler. */
  readonly seam?: Progress;
  /** Caught there. The compiler never starts. */
  readonly caught?: Progress;
};
const SEAM = {spread: 70, run: 96, file: 184, gate: 588, compiler: 636} as const;

/** Two lanes change one file. The seam catches it, and the compiler after the seam is skipped. */
export const SeamGuide: React.FC<SeamProps> = ({width = GUIDE.width, lanes, file, compiler, runs, exit, meet = 1, clash = 1, seam = 1, caught = 1}) => {
  const skipped = caught > 0.5;
  const lane = (y: number): string => `M 0 ${y} H ${SEAM.run} C ${SEAM.run + 54} ${y}, ${SEAM.file - 54} ${AXIS}, ${SEAM.file - 12} ${AXIS}`;
  const compilerWidth = GUIDE.width - SEAM.compiler;
  return (
    <Svg width={width}>
      <Label x={0} y={AXIS - SEAM.spread - 34} text={lanes[0]} />
      <Label x={0} y={AXIS + SEAM.spread + 36} text={lanes[1]} />
      <Line d={lane(AXIS - SEAM.spread)} p={meet} />
      <Line d={lane(AXIS + SEAM.spread)} p={meet} head={{x: SEAM.file - 12, y: AXIS}} />
      <Node x={SEAM.file} text={file} stroke={clash > 0.5 ? HOT : C.ink} color={clash > 0.5 ? HOT_TEXT : C.ink} opacity={shown(meet * 2)} />

      <Gate x={SEAM.gate} name="seam" p={seam} />
      <Verdict x={SEAM.gate} text={`exit ${exit}`} p={caught} />

      <path d={`M ${SEAM.gate + 18} ${AXIS} H ${SEAM.compiler - 8}`} stroke={GRAY} strokeWidth={STROKE} strokeLinecap="round" strokeDasharray="2 12" />
      <rect x={SEAM.compiler} y={AXIS - NODE.height / 2} width={compilerWidth} height={NODE.height} rx={NODE.radius} fill={skipped ? 'none' : C.paperLift} stroke={skipped ? GRAY : C.ink} strokeWidth={STROKE} strokeDasharray={skipped ? '18 12' : undefined} />
      <Label x={SEAM.compiler + compilerWidth / 2} y={AXIS} text={compiler} mono color={skipped ? GRAY : C.ink} anchor="middle" />
      <Label x={SEAM.compiler + compilerWidth / 2} y={AXIS + 82} text={`${runs} runs`} color={C.inkSoft} anchor="middle" opacity={shown(caught)} />
    </Svg>
  );
};
