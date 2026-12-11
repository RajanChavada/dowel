import React from 'react';
import {registerRoot, Still} from 'remotion';
import {CANVAS} from './rules';
import {V020Audit, V020Perf, V020PrecompileSeam, V020ShellGuard} from './V020';

/** The four v0.2.0 cards, in the order they read. Each id is the file name it is published under in docs/assets/v0.2.0. */
const cards = {
  'dowel-v020-audit': V020Audit,
  'dowel-v020-shell-guard': V020ShellGuard,
  'dowel-v020-precompile-seam': V020PrecompileSeam,
  'dowel-v020-perf': V020Perf,
};

const Root: React.FC = () => (
  <>
    {Object.entries(cards).map(([id, component]) => (
      <Still key={id} id={id} component={component} width={CANVAS.width} height={CANVAS.height} />
    ))}
  </>
);

registerRoot(Root);
