import React from 'react';
import {AbsoluteFill} from 'remotion';
import {Card} from '../components/Card';
import {DowelPin} from '../components/DowelPin';
import {Arrow} from '../components/Icons';
import {Masked} from '../components/Masked';
import {Typed} from '../components/Typed';
import {COPY} from '../data/demo';
import type {Proof} from '../data/scorecard';
import {fraction} from '../data/scorecard';
import {MONO, SANS, SERIF} from '../fonts';
import {useLook} from '../look';
import {ramp, useFilmTime} from '../motion';
import {C, ELEVATION, MARK, UNDERFILL} from '../theme';
import {CUE} from '../timeline';

const row: React.CSSProperties = {position: 'absolute', left: 0, right: 0, display: 'flex', justifyContent: 'center', whiteSpace: 'nowrap'};
const figure: React.CSSProperties = {fontFamily: SANS, fontWeight: 700, fontSize: 230, lineHeight: 1.08, letterSpacing: '-0.035em', fontVariantNumeric: 'lining-nums tabular-nums'};
const armLabel: React.CSSProperties = {fontFamily: SANS, fontSize: 40, fontWeight: 600, lineHeight: 1.2};

/** One arm of the benchmark: its name over its count. */
const Arm: React.FC<{readonly t: number; readonly at: number; readonly label: string; readonly value: string; readonly color: string}> = ({t, at, label, value, color}) => (
  <div style={{display: 'flex', flexDirection: 'column', alignItems: 'center', color}}>
    <Masked t={t} inAt={at} outAt={CUE.statOut} style={armLabel}>
      {label}
    </Masked>
    <Masked t={t} inAt={at + 0.06} outAt={CUE.statOut + 0.04} style={figure}>
      {value}
    </Masked>
  </div>
);

/** The two parchment cards: the stat (beat 8) and the end card (beat 9). */
export const Cards: React.FC<{readonly proof: Proof}> = ({proof}) => {
  const t = useFilmTime(0);
  const typewriter = useLook().captions === 'typewriter';
  const command = ramp(t, CUE.command, 0.8);
  const pin = ramp(t, CUE.endMark, 0.5);
  const arrow = ramp(t, CUE.stat + 0.2, 0.4) * (1 - ramp(t, CUE.statOut, 0.3));

  return (
    <AbsoluteFill>
      {/* 8. The stat, as the fractions they are, counted from devsim-scorecard.json */}
      <div style={{...row, top: 196, fontFamily: SANS, fontSize: 54, fontWeight: 600, letterSpacing: '-0.015em', lineHeight: 1.2, color: C.ink}}>
        <Masked t={t} inAt={CUE.stat} outAt={CUE.statOut}>
          {COPY.statLabel}
        </Masked>
      </div>
      <div style={{...row, top: 326, alignItems: 'flex-end', gap: 70}}>
        <Arm t={t} at={CUE.stat + 0.06} label={COPY.statWithout} value={fraction(proof.isolated.merges)} color={C.inkSoft} />
        <span style={{fontSize: 130, lineHeight: 1, paddingBottom: 66, opacity: arrow}}>
          <Arrow color={C.inkFaint} />
        </span>
        <Arm t={t} at={CUE.stat + 0.14} label={COPY.statWith} value={fraction(proof.dowel.merges)} color={C.pass} />
      </div>
      <div style={{...row, top: 742, fontFamily: SANS, fontSize: 42, fontWeight: 500, lineHeight: 1.2, color: C.inkSoft}}>
        <Masked t={t} inAt={CUE.statSub} outAt={CUE.statOut + 0.08}>
          {COPY.statE2e} <span style={{color: C.ink, fontWeight: 600}}>{fraction(proof.isolated.e2e)}</span>
          <span style={{fontSize: '0.8em', margin: '0 0.12em'}}>
            <Arrow color={C.inkFaint} />
          </span>
          <span style={{color: C.pass, fontWeight: 600}}>{fraction(proof.dowel.e2e)}</span>
          {' · '}
          {COPY.statRun(proof.trials)}
        </Masked>
      </div>

      {/* 9. End card. The wordmark is the one place the serif stays: it is the mark, not text. */}
      <div style={{...row, top: 138, alignItems: 'center', gap: 40}}>
        <DowelPin width={MARK.width} height={MARK.height} style={{opacity: ramp(t, CUE.endMark, 0.14), translate: `${(1 - pin) * -220}px 22px`}} />
        <Masked t={t} inAt={CUE.wordmark} style={{fontFamily: SERIF, fontSize: 200, lineHeight: 1.04, letterSpacing: '-0.02em', color: C.ink}}>
          dowel
        </Masked>
      </div>
      {typewriter ? (
        // The typewriter cuts type the headline, in the captions' face.
        <Typed t={t} lines={[COPY.headline]} inAt={CUE.headline} size={64} lineHeight={1.2} align="center" style={{position: 'absolute', left: 0, right: 0, top: 410}} />
      ) : (
        <div style={{...row, top: 398, fontFamily: SANS, fontWeight: 700, fontSize: 84, lineHeight: 1.14, letterSpacing: '-0.025em', color: C.ink}}>
          <Masked t={t} inAt={CUE.headline}>
            {COPY.headline}
          </Masked>
        </div>
      )}
      <div style={{...row, top: 548, fontFamily: SANS, fontSize: 40, fontWeight: 500, lineHeight: 1.2, color: C.inkSoft}}>
        <Masked t={t} inAt={CUE.subline}>
          {COPY.subline}
        </Masked>
      </div>
      <div style={{...row, top: 656}}>
        <Card elevation={ELEVATION} edge={C.termEdge} underfill={UNDERFILL} style={{opacity: command, translate: `0 ${(1 - command) * 30}px`, padding: '28px 54px', borderRadius: 22, backgroundColor: C.term, fontFamily: MONO, fontSize: 46, fontWeight: 500, lineHeight: 1.2, color: C.termText, whiteSpace: 'pre'}}>
          <span style={{color: C.walnutLight}}>$ </span>
          {COPY.install}
        </Card>
      </div>
      <div style={{...row, top: 848, fontFamily: SANS, fontSize: 38, fontWeight: 500, lineHeight: 1.2, color: C.inkSoft, opacity: ramp(t, CUE.footer, 0.6)}}>{COPY.footer}</div>
    </AbsoluteFill>
  );
};
