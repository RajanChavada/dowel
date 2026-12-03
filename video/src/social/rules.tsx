import React from 'react';
import {MONO, SANS} from '../fonts';

/**
 * The subtraction rules for the social cards, written as assertions. Every piece of text on a
 * card goes through <T>, and a card that breaks a rule does not render.
 *
 *   - nothing under 40px on the 1600x900 canvas (42px for terminal text), which is 9px in a
 *     360px-wide feed
 *   - no em or en dashes, no chains of middle dots, no words set in capitals, no self-labels
 *   - one name per thing: "without dowel" and "with dowel", never the benchmark's arm names
 */
export const CANVAS = {width: 1600, height: 900, margin: 72} as const;
export const FLOOR = {text: 40, mono: 42} as const;
export const TERMS = {without: 'without dowel', with: 'with dowel'} as const;

const BANNED: readonly (readonly [RegExp, string])[] = [
  [/[\u2014\u2013]/, 'an em or en dash'],
  [/·[^·]*·/, 'a chain of middle dots'],
  [/\bhonest/i, 'a self-label'],
  [/\b(isolated|baseline arm|ctx)\b/i, 'a benchmark arm name (say "without dowel" or "with dowel")'],
];

export const checkText = (text: string, size: number, kind: keyof typeof FLOOR = 'text'): void => {
  const fail = (why: string): never => {
    throw new Error(`[dowel-social] "${text}" ${why}`);
  };
  if (size < FLOOR[kind]) fail(`is set at ${size}px; the floor for ${kind} is ${FLOOR[kind]}px`);
  for (const [pattern, name] of BANNED) {
    if (pattern.test(text)) fail(`contains ${name}`);
  }
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (kind === 'text' && letters.length >= 4 && letters === letters.toUpperCase()) fail('is set in capitals');
};

const flatten = (node: React.ReactNode): string => {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flatten).join('');
  if (React.isValidElement(node)) return flatten((node.props as {children?: React.ReactNode}).children);
  return '';
};

type TProps = {
  readonly size: number;
  readonly weight?: 400 | 500 | 600 | 700;
  readonly color?: string;
  /** Terminal text: JetBrains Mono, checked against the terminal floor. */
  readonly mono?: boolean;
  readonly style?: React.CSSProperties;
  readonly children: React.ReactNode;
};

/** The only way text gets onto a card. It checks the rules above, then sets the type. */
export const T: React.FC<TProps> = ({size, weight = 500, color, mono = false, style, children}) => {
  checkText(flatten(children), size, mono ? 'mono' : 'text');
  return (
    <span style={{fontFamily: mono ? MONO : SANS, fontSize: size, fontWeight: weight, lineHeight: 1.16, letterSpacing: mono ? 0 : size >= 60 ? '-0.025em' : '-0.012em', color, whiteSpace: 'pre', fontVariantNumeric: 'lining-nums', ...style}}>
      {children}
    </span>
  );
};
