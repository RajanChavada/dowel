import React from 'react';
import {GROWTH_BENCH as B} from '../data/growth-benchmarks';
import {C} from '../theme';
import {GrowthFrame} from './GrowthFrame';
import {T} from './rules';

const gray = '#8F8D85';
const notes = '#AFBDA7';

type Metric = {text: string; fraction: number};

const BenchRow: React.FC<{label: string; values: readonly Metric[]}> = ({label, values}) => (
  <div style={{display: 'grid', gridTemplateColumns: `228px repeat(${values.length}, minmax(0, 1fr))`, alignItems: 'center', gap: 14}}>
    <T size={40}>{label}</T>
    {values.map(({text, fraction}, i) => {
      const color = i === 0 ? gray : i === values.length - 1 ? C.pass : notes;
      return (
        <div key={i} style={{display: 'grid', gridTemplateRows: '45px 5px', justifyItems: 'stretch'}}>
          <T size={42} mono weight={600} style={{textAlign: 'center'}}>{text}</T>
          <div style={{background: '#E8E5D9', borderRadius: 3}}>
            <div style={{width: `${fraction * 100}%`, height: 5, borderRadius: 3, background: color}} />
          </div>
        </div>
      );
    })}
  </div>
);

const Panel: React.FC<{title: string; sample?: string; children: React.ReactNode}> = ({title, sample, children}) => (
  <div style={{display: 'grid', alignContent: 'start', gap: 3, minWidth: 0, padding: '7px 15px', border: `2px solid ${C.rule}`, borderRadius: 15, background: C.paperLift}}>
    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', paddingBottom: 1, borderBottom: `1px solid ${C.rule}`}}>
      <T size={44} weight={700}>{title}</T>
      {sample && <T size={40} color={C.inkSoft}>{sample}</T>}
    </div>
    {children}
  </div>
);

export const GrowthBenchmarks: React.FC = () => (
  <GrowthFrame title="Where dowel helped" section="Paired benchmark results">
    <div style={{position: 'absolute', top: 144, right: 72, display: 'flex', gap: 22}}>
      {[[gray, 'Without dowel'], [notes, 'Notes only'], [C.pass, 'With dowel']].map(([color, label]) => (
        <div key={label} style={{display: 'flex', alignItems: 'center', gap: 9}}>
          <div style={{width: 19, height: 19, borderRadius: '50%', background: color}} />
          <T size={40}>{label}</T>
        </div>
      ))}
    </div>
    <div style={{position: 'absolute', inset: '222px 72px 105px', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gridTemplateRows: '286px minmax(0, 1fr)', gap: 15}}>
      <Panel title={`DevSim ${B.opus.model}`} sample={`${B.opus.runs} pairs`}>
        <BenchRow label="Merge tsc" values={B.opus.merge} />
        <BenchRow label="Merge E2E" values={B.opus.hidden} />
        <BenchRow label="Full sprint" values={B.opus.sprint} />
        <T size={40} weight={600} color={C.inkSoft}>{B.opus.cost} per sprint</T>
      </Panel>
      <Panel title="DevSim Sonnet" sample={`${B.sonnet.runs} pairs`}>
        <BenchRow label="Merge tsc" values={B.sonnet.merge} />
        <BenchRow label="Final E2E" values={B.sonnet.hidden} />
        <T size={40} weight={700}>Single-agent logic ceiling</T>
        <T size={40} color={C.inkSoft}>Wait barrier · {B.sonnet.wait.join(' → ')}</T>
      </Panel>
      <Panel title={B.ky.repo} sample={`${B.ky.model} · ${B.ky.runs}/arm`}>
        <BenchRow label="Typecheck" values={B.ky.merge} />
        <BenchRow label="Hidden tests" values={B.ky.hidden} />
        <T size={40} weight={700} color={C.pass}>{B.ky.lift} with notes + seam</T>
      </Panel>
      <Panel title={`${B.hono.repo} #${B.hono.pr}`}>
        <BenchRow label="Sonnet tests" values={B.hono.sonnetHidden} />
        <BenchRow label="Opus build" values={B.hono.opusBuild} />
        <T size={40} weight={600} style={{lineHeight: 1.05}}>{B.hono.meanGain} Sonnet · {B.hono.pairGains.join(', ')} pts</T>
        <T size={40} color={C.inkSoft} style={{lineHeight: 1.05}}>{B.hono.pairs} Sonnet pairs, {B.hono.opusPairs} Opus pair</T>
      </Panel>
    </div>
    <div style={{position: 'absolute', inset: '812px 72px auto', display: 'flex', justifyContent: 'space-between', borderTop: `3px solid ${C.walnut}`, paddingTop: 12}}>
      <T size={42} weight={700} color={C.walnutDeep}>Killed always-on prose memory</T>
      <T size={40}>{B.prose.cost} cost, {B.prose.lift} lift · {B.prose.replays} ky PRs in report</T>
    </div>
  </GrowthFrame>
);
