import React from 'react';
import {DENIAL} from '../data/denial';
import {C} from '../theme';
import {GrowthFrame} from './GrowthFrame';
import {T} from './rules';

const rows = [
  {title: 'Edit denied', cmd: DENIAL.first.cmd, code: DENIAL.first.exit, output: [DENIAL.first.rule, DENIAL.first.message]},
  {title: 'Edit denied again', cmd: DENIAL.repeat.cmd, code: DENIAL.repeat.exit, output: [DENIAL.repeat.output + ' …']},
  {title: 'Shell write blocked', cmd: DENIAL.workaround.cmd, code: DENIAL.workaround.exit, output: [DENIAL.workaround.shell, '… ' + DENIAL.workaround.rule, '… ' + DENIAL.workaround.result]},
];

export const GrowthDenial: React.FC = () => (
  <GrowthFrame title="A denied edit stays denied" section="Denial memory">
    <div style={{position: 'absolute', inset: '232px 72px auto', background: C.term, borderRadius: 21, overflow: 'hidden', color: C.termText}}>
      {rows.map(({title, cmd, code, output}) => (
        <div key={title} style={{display: 'grid', gridTemplateColumns: '550px 1fr', borderBottom: `2px solid ${C.termRule}`}}>
          <div style={{display: 'grid', alignContent: 'center', gap: 5, padding: '14px 18px', background: C.termRaised}}>
            <T size={44} weight={700}>{title}</T>
            <T size={42} mono>{cmd}</T>
            <T size={42} mono color={C.termFail}>exit {code}</T>
          </div>
          <div style={{display: 'grid', alignContent: 'center', padding: '14px 18px', gap: 5}}>
            {output.map((line) => <T key={line} size={42} mono style={{whiteSpace: 'pre-wrap'}}>{line}</T>)}
          </div>
        </div>
      ))}
    </div>
    <div style={{position: 'absolute', inset: '822px 72px auto', display: 'flex', justifyContent: 'space-between'}}>
      <T size={40} weight={600}>The rule names the problem. No fix hint.</T>
      <T size={40} color={C.inkSoft}>Terminal output excerpts.</T>
    </div>
  </GrowthFrame>
);
