import React from 'react';
import {C} from '../theme';
import {GrowthFrame} from './GrowthFrame';
import {T} from './rules';

const clients = [
  {title: 'Claude Code', detail: 'Automatic hooks + MCP', routes: 'PreToolUse / PostToolUse / Stop'},
  {title: 'Codex CLI and Cursor', detail: '7-tool MCP stdio + dowel capture'},
  {title: 'Nous Hermes', detail: '7-tool MCP via stdio'},
  {title: 'Remote assistants', detail: 'Bearer-auth MCP via --http'},
];

export const GrowthArchitecture: React.FC = () => (
  <GrowthFrame title="Where dowel runs and enforces rules" section="System context">
    <div style={{position: 'absolute', inset: '238px 72px 132px', display: 'grid', gridTemplateColumns: '650px 1fr', gap: 70}}>
      <div style={{display: 'grid', gridTemplateRows: '1.3fr repeat(3, 1fr)', gap: 10}}>
        {clients.map(({title, detail, routes}) => (
          <div key={title} style={{position: 'relative', display: 'grid', alignContent: 'center', gap: 2, paddingLeft: 23, borderRadius: 13, border: `2px solid ${C.rule}`, borderLeft: `7px solid ${routes ? C.walnut : C.rule}`, background: C.paperLift}}>
            <T size={44} weight={700}>{title}</T>
            <T size={40} color={routes ? C.walnutDeep : C.inkSoft}>{detail}</T>
            {routes && <T size={40} weight={600}>{routes}</T>}
            <div style={{position: 'absolute', right: -68, top: '50%', width: 64, height: 3, background: routes ? C.walnut : C.inkFaint}}>
              <div style={{position: 'absolute', right: -1, top: -6, borderLeft: `12px solid ${routes ? C.walnut : C.inkFaint}`, borderTop: '7px solid transparent', borderBottom: '7px solid transparent'}} />
            </div>
          </div>
        ))}
      </div>
      <div style={{border: `3px solid ${C.ink}`, borderRadius: 20, overflow: 'hidden', display: 'grid', gridTemplateRows: '94px 1fr 1fr', background: C.paperLift}}>
        <div style={{paddingLeft: 25, display: 'flex', alignItems: 'center', background: C.term}}>
          <T size={48} weight={700} color={C.termText}>Local dowel process</T>
        </div>
        <div style={{padding: '16px 25px', display: 'grid', alignContent: 'center', gap: 3}}>
          <T size={44} weight={700}>Tracked in git · .context/</T>
          <T size={42} mono>config.yaml    checks/</T>
          <T size={42} mono>lessons/       evals/</T>
        </div>
        <div style={{borderTop: `2px solid ${C.rule}`, padding: '16px 25px', display: 'grid', alignContent: 'center', gap: 3}}>
          <T size={44} weight={700}>Local only</T>
          <T size={42} mono>SQLite FTS5 + denials.jsonl</T>
          <T size={40} color={C.inkSoft}>Secrets redacted on this machine.</T>
        </div>
      </div>
    </div>
    <div style={{position: 'absolute', inset: '793px 72px auto', display: 'flex', justifyContent: 'space-between', borderTop: `2px solid ${C.rule}`, paddingTop: 15}}>
      <T size={40} weight={600}>Local checks make zero cloud calls.</T>
      <T size={40} color={C.inkSoft}>HTTP clients connect inbound.</T>
    </div>
  </GrowthFrame>
);
