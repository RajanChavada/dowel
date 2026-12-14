import React from 'react';
import {T} from './social/rules';
import {C} from './theme';
import {GRAY} from './v020-guides';

/** One file, the agent that owns it, and how much of the path that agent's claim spells out. */
export type PathRow = {
  readonly path: string;
  readonly owner: string;
  /** Leading characters that are the owner's `--owns` path. */
  readonly owned: number;
};

/** The first column where two paths differ: the slash and the hyphen. */
export const partAt = (a: string, b: string): number => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
};

type Props = {
  readonly rows: readonly PathRow[];
  readonly size: number;
  readonly ownerSize: number;
  readonly pitch: number;
  /** Paper between the paths, the owners and the status column. */
  readonly gap: number;
  readonly ownerWidth: number;
  /** 0 to 1: each owner's claim underlined and named. */
  readonly owners?: number;
  /** Beside each row, after its owner. */
  readonly status?: readonly React.ReactNode[];
};

// JetBrains Mono advances 0.6em, so columns are exact.
const ADVANCE = 0.6;
const LINE = 1.16;

export const pathsWidth = (rows: readonly PathRow[], size: number): number => Math.max(...rows.map((row) => row.path.length)) * size * ADVANCE;

/**
 * The two paths, one above the other, so the slash and the hyphen line up in one column, picked
 * out in terracotta. Ink underlines what each owner claimed; gray continues it under the files
 * inside a claimed folder.
 */
export const Paths: React.FC<Props> = ({rows, size, ownerSize, pitch, gap, ownerWidth, owners = 1, status = []}) => {
  const cell = size * ADVANCE;
  const width = pathsWidth(rows, size);
  const part = partAt(rows[0].path, rows[1].path);
  const tint = {height: size * 1.12, radius: size * 0.14};
  const rule = Math.max(4, size * 0.08);
  return (
    <div style={{position: 'relative', width: width + gap + ownerWidth, height: pitch * (rows.length - 1) + size * LINE + rule + 10}}>
      {rows.map((row, i) => {
        const top = i * pitch;
        const named = Math.min(1, Math.max(0, owners * 1.4 - i * 0.4));
        return (
          <React.Fragment key={row.path}>
            <div style={{position: 'absolute', left: part * cell - 3, top: top + (size * LINE - tint.height) / 2, width: cell + 6, height: tint.height, borderRadius: tint.radius, backgroundColor: 'rgba(201, 100, 66, 0.18)'}} />
            <div style={{position: 'absolute', left: 0, top, height: size * LINE, display: 'flex', alignItems: 'center'}}>
              <T size={size} mono weight={500} color={C.ink}>
                {row.path.slice(0, part)}
              </T>
              <T size={size} mono weight={700} color={C.walnutDeep}>
                {row.path.slice(part, part + 1)}
              </T>
              <T size={size} mono weight={500} color={C.ink}>
                {row.path.slice(part + 1)}
              </T>
            </div>
            <div style={{position: 'absolute', left: 0, top: top + size * LINE + 6, width: row.owned * cell * named, height: rule, borderRadius: rule / 2, backgroundColor: C.ink}} />
            <div style={{position: 'absolute', left: row.owned * cell, top: top + size * LINE + 6, width: (row.path.length - row.owned) * cell * named, height: rule, borderRadius: rule / 2, backgroundColor: GRAY}} />
            <div style={{position: 'absolute', left: width + gap, top, height: size * LINE, display: 'flex', alignItems: 'center', opacity: named, translate: `${(1 - named) * 24}px 0`}}>
              <T size={ownerSize} weight={600} color={C.inkSoft}>
                owned by <span style={{fontWeight: 700, color: C.ink}}>{row.owner}</span>
              </T>
            </div>
            {status[i] ? <div style={{position: 'absolute', left: width + gap + ownerWidth + gap, top, height: size * LINE, display: 'flex', alignItems: 'center'}}>{status[i]}</div> : null}
          </React.Fragment>
        );
      })}
    </div>
  );
};

/** A verdict beside a row: terracotta pill for the catch, green with a tick for a pass. Told apart by shape and words, never by colour alone. */
export const Verdict: React.FC<{readonly text: string; readonly tone: 'caught' | 'pass'; readonly size: number; readonly style?: React.CSSProperties}> = ({text, tone, size, style}) =>
  tone === 'caught' ? (
    <span style={{display: 'inline-flex', alignItems: 'center', padding: `${size * 0.1}px ${size * 0.42}px`, borderRadius: size * 0.24, backgroundColor: C.walnutDeep, ...style}}>
      <T size={size} weight={700} color={C.paper}>
        {text}
      </T>
    </span>
  ) : (
    <span style={{display: 'inline-flex', alignItems: 'center', gap: size * 0.3, ...style}}>
      <svg width={size * 0.8} height={size * 0.8} viewBox="0 0 24 24" fill="none" stroke={C.pass} strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 12.5l5 5L20 6.5" />
      </svg>
      <T size={size} weight={700} color={C.pass}>
        {text}
      </T>
    </span>
  );
