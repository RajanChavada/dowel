import React from 'react';
import {DEMO} from '../data/demo';
import {C} from '../theme';
import {GrowthFrame} from './GrowthFrame';
import {T} from './rules';

const {dowel} = DEMO;
const spawn = dowel.spawnApi.match(/^dowel swarm spawn\b/)?.[0];
const ownsFlag = dowel.spawnApi.match(/--owns\b/)?.[0];
if (!spawn || !ownsFlag) throw new Error('Missing spawn command in captured-demo.json');

export const GrowthSeam: React.FC = () => (
  <GrowthFrame title="Shadow-merge seam check" section="Claude Code Stop hook">
    <div style={{position: 'absolute', inset: '228px 72px auto', display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 32}}>
      {[
        {title: 'Assign work', detail: <><T size={42} mono>{spawn}</T><T size={42} mono>{ownsFlag} {dowel.owns.api}</T><T size={40}>Share with <b>dowel note</b>.</T></>},
        {title: 'Hold at Stop', detail: <><T size={40}>Publish owned files.</T><T size={40}>Wait for peer files.</T><T size={40} color={C.inkSoft}>The wait is time limited.</T></>},
        {title: 'Check the merge', detail: <><T size={40}>Merge in a scratch copy.</T><T size={40}>Run your typechecker.</T><T size={42} weight={600}>tsc / mypy / pyright</T></>},
      ].map(({title, detail}, i) => (
        <div key={title} style={{minHeight: 236, position: 'relative', borderRadius: 15, border: `2px solid ${C.rule}`, padding: '15px 18px', background: C.paperLift}}>
          <div style={{display: 'grid', gap: 3}}><T size={46} weight={700}>{title}</T>{detail}</div>
          {i < 2 && <div style={{position: 'absolute', right: -33, top: 'calc(50% - 2px)', width: 31, height: 4, background: C.walnut}}>
            <div style={{position: 'absolute', right: -1, top: -5, borderLeft: `11px solid ${C.walnut}`, borderTop: '7px solid transparent', borderBottom: '7px solid transparent'}} />
          </div>}
        </div>
      ))}
    </div>
    <div style={{position: 'absolute', inset: '494px 72px auto', display: 'grid', gridTemplateColumns: '960px 1fr', gap: 22}}>
      <div style={{display: 'grid', gap: 7, alignContent: 'start', background: C.term, borderRadius: 16, padding: '16px 26px'}}>
        <div style={{display: 'flex', justifyContent: 'space-between'}}>
          <T size={46} weight={700} color={C.termText}>Send errors to the file owner</T>
          <T size={42} mono color={C.termFail}>exit {dowel.stopApiExit}</T>
        </div>
        <T size={42} mono color={C.termFail} style={{whiteSpace: 'pre-wrap'}}>{dowel.block.error}</T>
        <T size={40} color={C.termText}>Peer code attached</T>
        <T size={42} mono color={C.termPass}>{dowel.block.snippetHit.trimStart()}</T>
      </div>
      <div style={{display: 'grid', gap: 16}}>
        <div style={{padding: '12px 20px', borderRadius: 14, background: C.paperLift, border: `2px solid ${C.rule}`, display: 'grid'}}>
          <T size={44} weight={700}>One repair round</T>
          <T size={40}>Fix your own files.</T>
        </div>
        <div style={{padding: '12px 20px', borderRadius: 14, background: '#E5F1E4', display: 'grid'}}>
          <T size={44} color={C.pass} weight={700}>Clean pass · exit {dowel.mergeExit}</T>
          <T size={40}>$0 in model tokens.</T>
        </div>
      </div>
    </div>
  </GrowthFrame>
);
