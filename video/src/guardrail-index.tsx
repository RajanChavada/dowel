import React from 'react';
import {Composition, registerRoot} from 'remotion';
import {CLIP_VIDEO, GuardrailClip} from './GuardrailClip';

const Root: React.FC = () => (
  <Composition id="dowel-guardrail-clip" component={GuardrailClip} {...CLIP_VIDEO} defaultProps={{layout: 'full' as const}} />
);

registerRoot(Root);
