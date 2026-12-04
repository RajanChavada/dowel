// The tables of docs/BENCHMARKS.md, read at build time so the Benchmarks page cannot drift from the report.
// tests/content.spec.ts checks that each rendered row shows exactly the figures of its report line.
import report from '../../../docs/BENCHMARKS.md?raw';

// `strong` was **bold** in the report, `note` was an *(italic aside)*, `br` was a <br>.
export type Segment = { text: string; strong?: boolean; note?: boolean; br?: boolean };
export type Row = { line: number; cells: Segment[][] };
export type Table = { head: Row; rows: Row[]; trials: Row[] };

// The Next.js replay ran on a private repo, so the site names it by its stack.
const rename = (md: string) => md.replace('roadside-english #4', 'Next.js App Router PR #4');

const inline = (md: string): Segment[] =>
  rename(md.replace(/`/g, ''))
    .split(/(<br>|\*\*[^*]+\*\*|\*[^*]+\*)/)
    .filter(Boolean)
    .map((part) =>
      part === '<br>' ? { text: '', br: true }
      : part.startsWith('**') ? { text: part.slice(2, -2), strong: true }
      : part.startsWith('*') ? { text: part.slice(1, -1), note: true }
      : { text: part },
    );

const lines = report.split('\n');
const row = (i: number): Row => ({ line: i + 1, cells: lines[i].split('|').slice(1, -1).map((cell) => inline(cell.trim())) });

// Every table in the report, in order, with the per-trial breakdown that follows it, if any.
export const tables: Table[] = lines.flatMap((line, start) => {
  if (!line.startsWith('|') || lines[start - 1].startsWith('|')) return [];
  const rows: Row[] = [];
  let i = start + 2; // skip the header and the separator
  for (; lines[i].startsWith('|'); i++) rows.push(row(i));
  while (lines[i] === '') i++;
  const trials: Row[] = [];
  if (lines[i].startsWith('Per-trial')) {
    for (; lines[i].startsWith('Per-trial') || lines[i].startsWith('- '); i++) {
      trials.push({ line: i + 1, cells: [inline(lines[i].replace(/^- /, ''))] });
    }
  }
  return [{ head: row(start), rows, trials }];
});
