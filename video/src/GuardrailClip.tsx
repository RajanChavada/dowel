import React from 'react';
import {AbsoluteFill, interpolate, useCurrentFrame} from 'remotion';
import {DowelPin} from './components/DowelPin';
import {CLIP} from './data/guard-clip';
import {SANS, SERIF} from './fonts';
import {T} from './social/rules';
import {C} from './theme';

export const CLIP_VIDEO = {width: 1920, height: 1080, fps: 60, durationInFrames: 900} as const;
export type Layout = 'full' | 'dock';

const beats = [
  {start: 0, title: 'Pin the test counts', caption: 'Start with a passing suite.', command: CLIP.baselineCommand, lines: [CLIP.baseline], tone: C.termPass},
  {start: 270, title: 'One test gets skipped', caption: 'The agent marks a test to skip.', command: 'git diff', lines: [CLIP.edit], tone: C.diffAdd},
  {start: 510, title: 'Stop blocks the turn', caption: 'Fewer pass. More are skipped.', command: CLIP.stopCommand, lines: CLIP.reasons, tone: C.termFail},
] as const;

export const GuardrailClip: React.FC<{layout: Layout}> = ({layout}) => {
  const frame = useCurrentFrame();
  const beat = beats.find((_, i) => frame < (beats[i + 1]?.start ?? CLIP_VIDEO.durationInFrames)) ?? beats[2];
  const dock = layout === 'dock';
  const caption = (
    <div style={{display: 'grid', alignContent: 'center', gap: 14}}>
      <T size={dock ? 64 : 84} weight={700} style={{whiteSpace: 'normal'}}>{beat.title}</T>
      <T size={dock ? 46 : 52} color={C.inkSoft} style={{whiteSpace: 'normal'}}>{beat.caption}</T>
    </div>
  );
  return (
    <AbsoluteFill style={{background: C.paper, color: C.ink, padding: '64px 76px', fontFamily: SANS}}>
      <div style={{display: 'flex', alignItems: 'center', gap: 22}}>
        <DowelPin width={95} height={23} />
        <T size={58} style={{fontFamily: SERIF}}>dowel</T>
        <div style={{width: 1, height: 42, background: C.rule, margin: '0 8px'}} />
        <T size={48} weight={600} color={C.inkSoft}>Pinned test-count guard</T>
      </div>
      <div style={{
        display: 'grid', gridTemplateColumns: dock ? '1116px 1fr' : '1fr',
        gridTemplateRows: dock ? '710px' : '548px auto',
        alignItems: 'stretch', gap: dock ? 56 : 42, marginTop: 48,
      }}>
        <div style={{borderRadius: 32, overflow: 'hidden', background: C.term, border: `2px solid ${C.termRule}`}}>
          <div style={{height: 105, background: C.termRaised, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 44px', borderBottom: `2px solid ${C.termRule}`}}>
            <T size={46} weight={600} color={C.termText}>Terminal</T>
            {beat.start === 510 && <T size={46} weight={700} color={C.termFail}>Blocked · exit {CLIP.stopExit}</T>}
          </div>
          <div style={{display: 'grid', gap: 22, margin: '42px 44px', alignContent: 'start'}}>
            <T size={60} mono color={C.termText}>$ {beat.command}</T>
            {beat.lines.map((line) => (
              <T key={line} size={60} mono color={beat.tone} style={{whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'}}>{line}</T>
            ))}
          </div>
        </div>
        {caption}
      </div>
      <div style={{position: 'absolute', left: 76, bottom: 62, right: 76, display: 'flex', gap: 12}}>
        {beats.map((item, i) => (
          <div key={item.start} style={{flex: 1, background: C.rule, height: 8, borderRadius: 4, overflow: 'hidden'}}>
            <div style={{width: `${interpolate(frame, [item.start, beats[i + 1]?.start ?? CLIP_VIDEO.durationInFrames], [0, 100], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'})}%`, height: '100%', background: C.walnut}} />
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};
