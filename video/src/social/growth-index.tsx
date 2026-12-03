import React from 'react';
import {registerRoot, Still} from 'remotion';
import {GrowthArchitecture} from './GrowthArchitecture';
import {GrowthBenchmarks} from './GrowthBenchmarks';
import {GrowthDenial} from './GrowthDenial';
import {GrowthSeam} from './GrowthSeam';
import {CANVAS} from './rules';

const cards = {
  'dowel-c4-architecture': GrowthArchitecture,
  'dowel-seam-sequence': GrowthSeam,
  'dowel-small-multiples-benchmarks': GrowthBenchmarks,
  'dowel-denial-memory': GrowthDenial,
};

const Root: React.FC = () => (
  <>
    {Object.entries(cards).map(([id, component]) => (
      <Still key={id} id={id} component={component} width={CANVAS.width} height={CANVAS.height} />
    ))}
  </>
);

registerRoot(Root);
