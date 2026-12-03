import React from 'react';
import {DEMO} from '../data/demo';
import {C} from '../theme';
import {at, Frame} from './Frame';
import {CANVAS, T} from './rules';

// The names come from the captured run the film uses (data/demo.ts), not from this file.
const W = DEMO.without;
const oldField = /^-\s*([A-Za-z_$][\w$]*)/.exec(W.dataDel)?.[1] ?? 'amount';
const newField = DEMO.dowel.block.newField;
const read = /return\s+([\w$.]+);/.exec(W.apiAdd)?.[1] ?? `order.${oldField}`;
const typeName = /on type '([\w$]+)'/.exec(W.mergeError)?.[1] ?? 'Order';

const SIZE = 46;
const COL = {what: 300, result: 1060} as const;

const Code: React.FC<{readonly color?: string; readonly children: React.ReactNode}> = ({color, children}) => (
  <T size={42} mono weight={500} color={color}>
    {children}
  </T>
);

type RowProps = {readonly who: string; readonly top: number; readonly broken?: boolean; readonly result: string; readonly children: React.ReactNode};

/** Who did what, and what their own check said. The merge is the row that breaks. */
const Row: React.FC<RowProps> = ({who, top, broken = false, result, children}) => {
  const color = broken ? C.walnutDeep : C.ink;
  return (
    <div style={at(top, {width: CANVAS.width - CANVAS.margin * 2, height: 60})}>
      <T size={SIZE} weight={600} color={color} style={{position: 'absolute', left: 0}}>
        {who}
      </T>
      <span style={{position: 'absolute', left: COL.what, color}}>{children}</span>
      <T size={SIZE} weight={broken ? 600 : 500} color={broken ? C.walnutDeep : C.inkSoft} style={{position: 'absolute', left: COL.result}}>
        {result}
      </T>
    </div>
  );
};

/** Card 1, the problem: each agent is right on its own, and the merge is wrong. */
export const Problem: React.FC = () => (
  <Frame>
    <div style={at(140)}>
      <T size={66} weight={700}>
        Parallel agents each pass their own checks.
      </T>
    </div>
    <div style={at(218)}>
      <T size={66} weight={700}>
        Merged, the code breaks.
      </T>
    </div>

    <Row who="data agent" top={356} result="typecheck passes">
      <T size={SIZE}>renames </T>
      <Code>{oldField}</Code>
      <T size={SIZE}> to </T>
      <Code>{newField}</Code>
    </Row>
    <Row who="api agent" top={448} result="typecheck passes">
      <T size={SIZE}>reads </T>
      <Code>{read}</Code>
    </Row>
    <Row who="merged" top={540} broken result="the build breaks">
      <Code color={C.walnutDeep}>{oldField}</Code>
      <T size={SIZE} color={C.walnutDeep}>
        {' '}
        is gone from{' '}
      </T>
      <Code color={C.walnutDeep}>{typeName}</Code>
    </Row>

    <div style={at(686)}>
      <T size={40} color={C.inkSoft}>
        Orca, T3 Code and similar tools make it easy to run agents side by side.
      </T>
    </div>
    <div style={at(738)}>
      <T size={40} color={C.inkSoft}>
        Checking that their work fits together is still on you.
      </T>
    </div>
  </Frame>
);
