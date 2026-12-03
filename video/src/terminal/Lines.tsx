import React, {useMemo} from 'react';
import {Check} from '../components/Icons';
import {SANS} from '../fonts';
import {mix, ramp, typed} from '../motion';
import {C} from '../theme';
import type {Badge, Entry, Seg} from './text';
import {wrap} from './text';

const linear = (n: number): number => n;
const COLOR: Record<Seg['tone'], string> = {bright: C.termText, dim: C.termText, error: C.termFail, add: C.diffAdd, del: C.diffDel, ok: C.termPass, accent: C.walnutLight, amber: C.amber};
const DIM = 0.42;

const Glyph: React.FC<{readonly seg: Seg}> = ({seg}) => (
  <span style={{display: 'inline-flex', width: '1.2em', height: '1em', alignItems: 'center', justifyContent: 'flex-start', verticalAlign: '-0.12em', color: COLOR[seg.tone]}}>
    {seg.icon === 'check' ? <Check /> : <span style={{width: '0.46em', height: '0.46em', borderRadius: '50%', backgroundColor: 'currentColor', translate: '0 -0.15em'}} />}
  </span>
);

const Pill: React.FC<{readonly badge: Badge; readonly t: number; readonly size: number; readonly first: boolean}> = ({badge, t, size, first}) => {
  const show = ramp(t, badge.at, 0.22);
  const tone = badge.tone === 'fail' ? {bg: C.fail, fg: '#FFF6F2'} : badge.tone === 'pass' ? {bg: C.pass, fg: '#F2FFF6'} : {bg: 'rgba(255, 255, 255, 0.12)', fg: C.termText};
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0.35em',
        marginLeft: first ? 0 : '0.7em',
        padding: '0.16em 0.62em',
        borderRadius: '0.36em',
        backgroundColor: tone.bg,
        color: tone.fg,
        fontFamily: SANS,
        fontSize: size * 0.8,
        fontWeight: 600,
        lineHeight: 1.2,
        verticalAlign: '0.08em',
        opacity: Math.min(1, show * 4),
        scale: String(mix(1.12, 1, show)),
        transformOrigin: '0 50%',
      }}
    >
      {badge.check ? <Check /> : null}
      {badge.text}
    </span>
  );
};

const Cursor: React.FC = () => <span style={{display: 'inline-block', width: '0.56em', height: '1.05em', marginLeft: '0.06em', verticalAlign: 'text-bottom', backgroundColor: C.termText}} />;

type Props = {
  /** Film clock, and the same clock held to whole frames for typed characters. */
  readonly t: number;
  readonly step: number;
  readonly entries: readonly Entry[];
  readonly cols: number;
  readonly size: number;
  readonly lh: number;
  readonly padX: number;
  /** How many rows fit. Older rows scroll off the top, as in a terminal. */
  readonly visibleRows: number;
};

/** A terminal pane's contents: lines arrive over time, wrap to the grid, and scroll when the pane is full. */
export const Lines: React.FC<Props> = ({t, step, entries, cols, size, lh, padX, visibleRows}) => {
  const wrapped = useMemo(() => entries.map((entry) => ({entry, rows: wrap(entry.segs, cols, entry.balance)})), [entries, cols]);

  let shown = 0;
  for (const {entry, rows} of wrapped) {
    rows.forEach((_, r) => {
      shown += ramp(t, entry.at + (entry.stagger ?? 0) * r - 0.04, 0.22);
    });
  }
  const scroll = Math.max(0, shown - visibleRows);

  return (
    <div style={{height: visibleRows * lh, overflow: 'hidden'}}>
      <div style={{translate: `0 ${-scroll * lh}px`}}>
        {wrapped.map(({entry, rows}, e) => {
          const total = rows.reduce((n, row) => n + row.reduce((m, s) => m + s.text.length, 0), 0);
          const typedCount = entry.typed ? typed(step, entry.at, total, entry.typed) : total;
          let before = 0;
          return rows.map((row, r) => {
            const rowLength = row.reduce((m, s) => m + s.text.length, 0);
            const reveal = Math.max(0, Math.min(rowLength, typedCount - before));
            const typing = Boolean(entry.typed) && step >= entry.at && typedCount < total && typedCount >= before && typedCount <= before + rowLength;
            before += rowLength;
            const appear = entry.at + (entry.stagger ?? 0) * r;
            const opacity = entry.typed ? (step >= entry.at ? 1 : 0) : ramp(t, appear, 0.12, linear);
            const pulse = entry.pulseAt === undefined ? 0 : ramp(t, entry.pulseAt, 0.18);
            const background =
              entry.row === 'add'
                ? 'rgba(21, 128, 61, 0.24)'
                : entry.row === 'del'
                  ? 'rgba(220, 38, 38, 0.2)'
                  : entry.row === 'mark'
                    ? `rgba(242, 184, 75, ${0.2 + 0.2 * (entry.pulseAt === undefined ? 0 : pulse * (1 - ramp(t, entry.pulseAt + 0.18, 1.0)))})`
                  : entry.pulseAt !== undefined
                    ? `rgba(220, 38, 38, ${0.16 * pulse + 0.3 * pulse * (1 - ramp(t, entry.pulseAt + 0.18, 1.0))})`
                    : 'transparent';
            let left = reveal;
            return (
              <div key={`${e}-${r}`} style={{height: lh, lineHeight: `${lh}px`, padding: `0 ${padX}px`, whiteSpace: 'pre', fontSize: size, opacity, backgroundColor: background}}>
                {row.map((seg, i) => {
                  const text = seg.text.slice(0, left);
                  left -= text.length;
                  if (text.length === 0) return null;
                  if (seg.icon) return <Glyph key={i} seg={seg} />;
                  const alpha = seg.tone === 'dim' ? mix(DIM, 1, seg.brightAt === undefined ? 0 : ramp(t, seg.brightAt, 0.35)) : 1;
                  const marked = seg.markAt === undefined ? 0 : ramp(t, seg.markAt, 0.25);
                  return (
                    <span
                      key={i}
                      style={{
                        color: marked > 0.5 ? C.amber : COLOR[seg.tone],
                        opacity: alpha,
                        fontWeight: seg.tone === 'error' || marked > 0.5 ? 500 : 400,
                        backgroundColor: `rgba(242, 184, 75, ${0.22 * marked})`,
                        boxShadow: marked > 0 ? `0 0 0 ${2.5 * marked}px rgba(242, 184, 75, ${marked})` : undefined,
                        borderRadius: 4,
                      }}
                    >
                      {text}
                    </span>
                  );
                })}
                {typing ? <Cursor /> : null}
                {entry.badge && r === rows.length - 1 ? <Pill badge={entry.badge} t={t} size={size} first={rowLength === 0} /> : null}
              </div>
            );
          });
        })}
      </div>
    </div>
  );
};
