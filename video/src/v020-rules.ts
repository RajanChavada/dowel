/**
 * The layout rules for the v0.2.0 cards and film, as numbers they assert against. A viewer gets
 * the number first, so it is large. The terminal is the receipt, so it is short.
 */
import {verbatim} from './data/v020';
import {wrap} from './terminal/text';

export const RULES = {
  /** The smallest a card's lead number may be set, in px on the 1600x900 canvas. */
  hero: 160,
  /** The film's lead number, in px on the 1920x1080 frame: beside the open terminal, and alone. */
  filmHero: {min: 240, max: 320},
  /** Rows of terminal one card or one beat may show, and the smallest type they may be set in. */
  proof: {rows: 3, card: 48, film: 56},
} as const;

const fail = (what: string): never => {
  throw new Error(`[dowel-v020] ${what}`);
};

export const checkHero = (size: number, floor: number = RULES.hero): number => (size >= floor ? size : fail(`the lead number is set at ${size}px; the floor is ${floor}px`));

/**
 * The rows a block of terminal lines takes on a grid of `cols`. It fails the render when a line
 * is not in the capture word for word, when the type is under `floor`, or when the block runs
 * past RULES.proof.rows. A wall of terminal text cannot be drawn.
 */
export const proofRows = (lines: readonly string[], cols: number, size: number, floor: number): string[][] => {
  if (size < floor) fail(`terminal proof is set at ${size}px; the floor is ${floor}px`);
  const rows = lines.map((text) => wrap([{text: verbatim(text), tone: 'bright'}], cols, true).map((row) => row.map((seg) => seg.text).join('')));
  const count = rows.reduce((n, r) => n + r.length, 0);
  if (count > RULES.proof.rows) fail(`${count} rows of terminal at ${cols} columns; a card or a beat shows ${RULES.proof.rows} at most`);
  return rows;
};
