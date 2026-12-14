import React from 'react';
import {OWNER, PATHS, proofRows, RULES} from '../data/owner';
import {MONO as MONO_FONT} from '../fonts';
import {Paths, pathsWidth, Verdict} from '../owner-paths';
import {C} from '../theme';
import {at, Frame} from './Frame';
import {CANVAS, T, TERMS} from './rules';

/**
 * The five v0.1.3 cards, one claim each, in the film's order. Each reads top down: the claim,
 * the two paths and their owners where the claim is about them (the film's drawing), and the
 * captured lines that prove it in the only dark container. Pane titles and pills are our
 * annotations of captured exit codes, as in the film.
 *
 * Every line, path, name and code is read from src/data/captured-owner.json (data/owner.ts). A
 * line that is not in the capture, terminal type under 48px or past three rows, any text under
 * 40px or against the rules in rules.tsx, or a drawing that runs into the terminal: each fails
 * the render.
 */
const {without: W, dowel: D, repair: R, api: API, client: CLIENT} = OWNER;

const HEAD = {size: 72, top: 116, pitch: 84} as const;
/** The drawing beside a proof, and larger where the drawing is the proof. */
const BOARD = {size: 50, ownerSize: 44, pitch: 80, gap: 48, ownerWidth: 340, statusWidth: 440, status: 44, top: 344} as const;
const BOARD_ALONE = {size: 68, ownerSize: 56, pitch: 110, gap: 60, ownerWidth: 470, top: 420} as const;
const boardBottom = (board: {readonly top: number; readonly pitch: number; readonly size: number}): number => board.top + board.pitch + board.size * 1.16 + 14;
const MONO = RULES.proof.card;
const TERM = {pad: 22, line: 62, header: 66, bottom: CANVAS.height - 56, width: CANVAS.width - CANVAS.margin * 2} as const;
// JetBrains Mono advances 0.6em, so columns are exact.
const COLS = Math.floor((TERM.width - TERM.pad * 2) / (MONO * 0.6) + 1e-6);
const NOTE = {size: 40, pitch: 52} as const;

type Pill = {readonly text: string; readonly tone: 'pass' | 'fail'};
const exitPill = (code: number | null, what = ''): Pill => ({text: `${what}exit ${String(code)}`, tone: code === 0 ? 'pass' : 'fail'});
type Line = {
  /** As printed. Leading indent is dropped; nothing else is. */
  readonly text: string;
  /** A command, drawn after a `$ ` prompt. */
  readonly prompt?: boolean;
  readonly color?: string;
  /** The one token in it to look at. */
  readonly mark?: string;
};
type Proof = {readonly title: string; readonly note?: string; readonly pills?: readonly Pill[]; readonly lines: readonly Line[]};
type Spec = {
  readonly headline: readonly [React.ReactNode, React.ReactNode];
  /** The two paths and their owners, with what to set beside each row. `alone`: the drawing is the proof, so it is drawn larger. */
  readonly board?: {readonly status?: readonly React.ReactNode[]; readonly alone?: boolean};
  readonly proof?: Proof;
  /** Under the terminal, in soft type. */
  readonly notes?: readonly string[];
};

const Mono: React.FC<{readonly color?: string; readonly style?: React.CSSProperties; readonly children: React.ReactNode}> = ({color = C.termText, style, children}) => (
  <T size={MONO} mono weight={400} color={color} style={{lineHeight: `${TERM.line}px`, ...style}}>
    {children}
  </T>
);
/** One row of the terminal: the prompt in terracotta, and the marked token boxed if it is on this row. */
const Row: React.FC<{readonly text: string; readonly prompt: boolean; readonly color?: string; readonly mark?: string}> = ({text, prompt, color, mark}) => {
  const body = prompt ? text.slice(2) : text;
  const i = mark ? body.indexOf(mark) : -1;
  const [before, token, after] = i < 0 || !mark ? [body, '', ''] : [body.slice(0, i), mark, body.slice(i + mark.length)];
  return (
    <div style={{height: TERM.line}}>
      {prompt ? <Mono color={C.walnutLight}>{'$ '}</Mono> : null}
      {before ? <Mono color={color}>{before}</Mono> : null}
      {token ? (
        <Mono color="#FFE9DF" style={{borderRadius: 6, backgroundColor: 'rgba(220, 135, 103, 0.3)', boxShadow: `0 0 0 3px ${C.walnutLight}`}}>
          {token}
        </Mono>
      ) : null}
      {after ? <Mono color={color}>{after}</Mono> : null}
    </div>
  );
};
const termHeight = (rows: number): number => TERM.header + rows * TERM.line + TERM.pad * 2;

/** The only dark container: a title bar, then the lines as printed, on three rows at most. */
const Term: React.FC<{readonly proof: Proof; readonly bottom: number; readonly above: number}> = ({proof, bottom, above}) => {
  const rows = proofRows(proof.lines, COLS, MONO, RULES.proof.card);
  proof.lines.forEach((line, i) => {
    if (line.mark && rows[i].filter((row) => row.includes(line.mark ?? '')).length !== 1) throw new Error(`[dowel-owner] "${line.mark}" has to sit on one row of ${JSON.stringify(rows[i])}`);
  });
  const height = termHeight(rows.flat().length);
  if (bottom - height < above + 32) throw new Error(`[dowel-owner] the terminal on "${proof.title}" runs into what is above it`);
  return (
    <div style={{position: 'absolute', left: CANVAS.margin, top: bottom - height, width: TERM.width, height, borderRadius: 20, backgroundColor: C.term, overflow: 'hidden'}}>
      <div style={{height: TERM.header, boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: `0 ${TERM.pad}px`, backgroundColor: C.termRaised, borderBottom: `1px solid ${C.termRule}`}}>
        <span>
          <T size={40} weight={600} color={C.termText}>
            {proof.title}
          </T>
          {proof.note ? (
            <T size={40} weight={500} color={C.termDim}>
              {` \u00b7 ${proof.note}`}
            </T>
          ) : null}
        </span>
        <span style={{display: 'flex', alignItems: 'center', gap: 14}}>
          {(proof.pills ?? []).map((pill) => (
            <span key={pill.text} style={{padding: '1px 16px', borderRadius: 10, backgroundColor: pill.tone === 'fail' ? C.fail : C.pass}}>
              <T size={40} weight={600} color={pill.tone === 'fail' ? '#FFF6F2' : '#F2FFF6'}>
                {pill.text}
              </T>
            </span>
          ))}
        </span>
      </div>
      <div style={{padding: TERM.pad}}>
        {proof.lines.flatMap((line, i) => rows[i].map((row, r) => <Row key={`${i}-${r}`} text={row} prompt={Boolean(line.prompt) && r === 0} color={line.color} mark={line.mark} />))}
      </div>
    </div>
  );
};

const Card: React.FC<Spec> = ({headline, board, proof, notes = []}) => {
  const bottom = TERM.bottom - (notes.length ? notes.length * NOTE.pitch + 12 : 0);
  const drawing = board?.alone ? BOARD_ALONE : BOARD;
  const above = board ? boardBottom(drawing) : HEAD.top + 2 * HEAD.pitch;
  if (pathsWidth(PATHS, BOARD.size) + BOARD.gap * 2 + BOARD.ownerWidth + BOARD.statusWidth > TERM.width || pathsWidth(PATHS, BOARD_ALONE.size) + BOARD_ALONE.gap + BOARD_ALONE.ownerWidth > TERM.width) throw new Error('[dowel-owner] the drawing is wider than the card');
  if (board && (drawing.top < HEAD.top + 2 * HEAD.pitch + 40 || (!proof && boardBottom(drawing) > TERM.bottom - notes.length * NOTE.pitch - 32))) throw new Error('[dowel-owner] the drawing runs into the headline or the notes');
  return (
    <Frame>
      {headline.map((text, i) => (
        <div key={i} style={at(HEAD.top + i * HEAD.pitch)}>
          <T size={HEAD.size} weight={700}>
            {text}
          </T>
        </div>
      ))}
      {board ? (
        <div style={{position: 'absolute', left: CANVAS.margin, top: drawing.top}}>
          <Paths rows={PATHS} size={drawing.size} ownerSize={drawing.ownerSize} pitch={drawing.pitch} gap={drawing.gap} ownerWidth={drawing.ownerWidth} status={board.status} />
        </div>
      ) : null}
      {proof ? <Term proof={proof} bottom={bottom} above={above} /> : null}
      {notes.map((text, i) => (
        <div key={i} style={at(TERM.bottom - (notes.length - i) * NOTE.pitch + 4)}>
          <T size={NOTE.size} color={C.inkSoft}>
            {text}
          </T>
        </div>
      ))}
    </Frame>
  );
};

const errors = (n: number): string => `${n} ${n === 1 ? 'error' : 'errors'}`;
const Revision: React.FC<{readonly rev: string; readonly label: string}> = ({rev, label}) => (
  <span style={{display: 'inline-flex', alignItems: 'baseline', gap: 16}}>
    <T size={BOARD.status} mono weight={500} color={C.ink}>
      {rev}
    </T>
    <T size={BOARD.status} weight={600} color={C.inkSoft}>
      {label}
    </T>
  </span>
);
const mono = (text: string): React.ReactNode => <span style={{fontFamily: MONO_FONT, fontWeight: 600, fontSize: '0.92em', letterSpacing: 0}}>{text}</span>;

const SPECS = {
  cleanMerge: {
    headline: ['A clean merge', 'can break an import'],
    proof: {
      title: TERMS.without,
      pills: [exitPill(W.merge.exit, 'git merge '), exitPill(W.tsc.exit, 'tsc ')],
      // At 48px the error alone takes the three rows; the pill says which command printed it.
      lines: [{text: W.tsc.error, color: C.termFail, mark: `'${D.missing}'`}],
    },
    notes: ['Each branch passed the same tsc on its own.'],
  },
  hyphen: {
    headline: ['The hyphen puts this file', <>outside {mono(API.owns)}</>],
    board: {alone: true},
    notes: [`The ${API.name} agent owns the folder. The ${CLIENT.name} owns the file beside it.`],
  },
  clientError: {
    headline: ['Only the client', 'gets this error'],
    board: {status: [<Verdict key="api" text={errors(D.errors.api)} tone={D.errors.api === 0 ? 'pass' : 'caught'} size={BOARD.status} />, <Verdict key="client" text={errors(D.errors.client)} tone={D.errors.client === 0 ? 'pass' : 'caught'} size={BOARD.status} />]},
    proof: {
      title: TERMS.with,
      pills: [exitPill(D.exit.client, `${CLIENT.name} `)],
      lines: [{text: D.error, color: C.termFail, mark: `'${D.missing}'`}],
    },
  },
  peerExport: {
    headline: ['The error shows what', `the ${API.name} still exports`],
    proof: {
      title: CLIENT.name,
      note: `owns ${CLIENT.owns}`,
      lines: [{text: D.peerHead.trimStart()}, {text: D.peerLine.trimStart(), mark: D.survivor}],
    },
    notes: [`${D.stopCmd} printed this under the client's error.`],
  },
  repairedMerge: {
    headline: ['The repaired merge', 'passes the typecheck'],
    board: {status: [<Revision key="api" rev={R.revisions.api} label="unchanged" />, <Revision key="client" rev={R.revisions.client} label="repaired" />]},
    proof: {
      title: 'fresh checkout',
      pills: [exitPill(R.merge.exit, 'git merge '), exitPill(R.tsc.exit, 'tsc ')],
      lines: [{text: R.merge.cmd, prompt: true}, {text: R.tsc.cmd, prompt: true}],
    },
    notes: ["The repair is a demo edit to the client's file."],
  },
} as const satisfies Record<string, Spec>;

export const OwnerCleanMerge: React.FC = () => <Card {...SPECS.cleanMerge} />;
export const OwnerHyphen: React.FC = () => <Card {...SPECS.hyphen} />;
export const OwnerClientError: React.FC = () => <Card {...SPECS.clientError} />;
export const OwnerPeerExport: React.FC = () => <Card {...SPECS.peerExport} />;
export const OwnerRepairedMerge: React.FC = () => <Card {...SPECS.repairedMerge} />;
