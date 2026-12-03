import React from 'react';
import {GUARD} from '../data/guard';
import {C} from '../theme';
import {at, Frame} from './Frame';
import {CANVAS, T} from './rules';

const MONO_SIZE = 42;
const ROW = 66;
// 56 columns of 42px mono fill the width; this pad leaves the same margin on both sides.
const PAD = {x: 22, y: 26} as const;

const Row: React.FC<{readonly tint?: string; readonly children: React.ReactNode}> = ({tint, children}) => (
  <div style={{height: ROW, display: 'flex', alignItems: 'center', padding: `0 ${PAD.x}px`, backgroundColor: tint, whiteSpace: 'pre'}}>{children}</div>
);
const Mono: React.FC<{readonly color?: string; readonly children: React.ReactNode}> = ({color = C.termText, children}) => (
  <T size={MONO_SIZE} mono weight={400} color={color}>
    {children}
  </T>
);

/**
 * Card 2, the guardrail: the headline, one terminal, one line. Every terminal line is what git
 * and dowel printed (data/guard.ts); the pill reports the captured exit code.
 */
export const Guardrail: React.FC = () => {
  const [before, after] = GUARD.added.split(GUARD.skipCall);
  return (
    <Frame>
      <div style={at(140)}>
        <T size={72} weight={700}>
          Agents can&apos;t say done until it&apos;s true.
        </T>
      </div>
      <div style={at(246)}>
        <T size={40} color={C.inkSoft}>
          When an agent finishes, dowel re-runs your tests.
        </T>
      </div>
      <div style={at(298)}>
        <T size={40} color={C.inkSoft}>
          Fewer passing or more skipped, and the turn is blocked.
        </T>
      </div>

      {/* The only dark container: a real terminal, as tall as its five rows and no taller. */}
      <div style={{position: 'absolute', left: CANVAS.margin, top: 378, width: CANVAS.width - CANVAS.margin * 2, padding: `${PAD.y}px 0`, borderRadius: 20, backgroundColor: C.term, overflow: 'hidden'}}>
        <Row tint="rgba(46, 160, 67, 0.22)">
          <Mono color={C.diffAdd}>{before}</Mono>
          {/* The one highlight on the card: what the agent did to the test. */}
          <span style={{borderRadius: 6, backgroundColor: 'rgba(220, 135, 103, 0.3)', boxShadow: `inset 0 0 0 3px ${C.walnutLight}`}}>
            <Mono color="#FFE9DF">{GUARD.skipCall}</Mono>
          </span>
          <Mono color={C.diffAdd}>{after}</Mono>
        </Row>
        <Row>
          <Mono color={C.termDim}>$ </Mono>
          <Mono>{GUARD.stopCmd}</Mono>
          <span style={{marginLeft: 26, padding: '5px 20px', borderRadius: 12, backgroundColor: C.fail, display: 'inline-flex'}}>
            <T size={40} weight={600} color="#FFF6F2">
              exit {GUARD.stopExit} · blocked
            </T>
          </span>
        </Row>
        <Row>
          <Mono>{GUARD.head}</Mono>
        </Row>
        {GUARD.reasons.map((reason) => (
          <Row key={reason.text}>
            <Mono color={C.termFail}>{reason.text}</Mono>
            {reason.elided ? <Mono color={C.termDim}> …</Mono> : null}
          </Row>
        ))}
      </div>

      <div style={at(790)}>
        <T size={40} color={C.inkSoft}>
          Also blocks broken parallel merges and Bash workarounds.
        </T>
      </div>
    </Frame>
  );
};
