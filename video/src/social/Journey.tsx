import React from 'react';
import {Arrow} from '../components/Icons';
import {BENCH} from '../data/benchmarks';
import {C} from '../theme';
import {at, Frame} from './Frame';
import {CANVAS, T} from './rules';

const SIZE = 46;
const COL = {name: 112, verdict: 700, result: 862} as const;

type RowProps = {readonly n: string; readonly name: string; readonly verdict: 'killed' | 'kept'; readonly top: number; readonly children: React.ReactNode};

/** One feature, one verdict, one number. The killed one is struck through in terracotta. */
const Row: React.FC<RowProps> = ({n, name, verdict, top, children}) => {
  const killed = verdict === 'killed';
  const color = killed ? C.walnutDeep : C.ink;
  return (
    <div style={at(top, {width: CANVAS.width - CANVAS.margin * 2, height: 60})}>
      <T size={SIZE} weight={500} color={killed ? C.walnutDeep : C.inkSoft} style={{position: 'absolute', left: 0}}>
        {n}
      </T>
      <T size={SIZE} weight={600} color={color} style={{position: 'absolute', left: COL.name, textDecoration: killed ? 'line-through' : 'none', textDecorationThickness: 4, textDecorationColor: C.walnut}}>
        {name}
      </T>
      <T size={SIZE} weight={500} color={killed ? C.walnutDeep : C.inkSoft} style={{position: 'absolute', left: COL.verdict}}>
        {verdict}
      </T>
      <T size={SIZE} weight={600} color={color} style={{position: 'absolute', left: COL.result}}>
        {children}
      </T>
    </div>
  );
};

/** Card 3, the credibility card: type only. Four features, each kept or killed by a measured number. */
export const Journey: React.FC = () => (
  <Frame>
    <div style={at(140)}>
      <T size={72} weight={700}>
        Every feature had to beat plain agents.
      </T>
    </div>
    <div style={at(224)}>
      <T size={72} weight={700}>
        Or get deleted.
      </T>
    </div>

    <Row n="01" name="Always-on prose memory" verdict="killed" top={376}>
      {BENCH.prose.cost} cost, {BENCH.prose.lift} lift
    </Row>
    <Row n="02" name="Shared notes" verdict="kept" top={472}>
      {BENCH.notes.before}
      <span style={{fontSize: '0.8em'}}>
        <Arrow color={C.inkSoft} />
      </span>
      {BENCH.notes.after} hidden tests
    </Row>
    <Row n="03" name="Seam check at Stop" verdict="kept" top={568}>
      {BENCH.seam.before}
      <span style={{fontSize: '0.8em'}}>
        <Arrow color={C.inkSoft} />
      </span>
      {BENCH.seam.after} typecheck
    </Row>
    <Row n="04" name="Warm handoff" verdict="kept" top={664}>
      {BENCH.handoffFaster} faster next-day pickup
    </Row>

    <div style={at(790)}>
      <T size={40} color={C.inkSoft}>
        Measured on real ky pull requests and {BENCH.trials} paired sprints.
      </T>
    </div>
  </Frame>
);
