import React from 'react';
import {registerRoot, Still} from 'remotion';
import {Guardrail} from './Guardrail';
import {HowItWorks} from './HowItWorks';
import {Journey} from './Journey';
import {Problem} from './Problem';
import {Proof} from './Proof';
import {CANVAS} from './rules';

/**
 * The five social cards, as stills, in the order they read. Each id is the file name it is published under in
 * docs/assets. They have their own entry point so the film's bundle does not carry them.
 *
 *   npx remotion still src/social/index.tsx dowel-benchmark-results out/social/dowel-benchmark-results.png --scale=2
 */
const SocialRoot: React.FC = () => (
  <>
    <Still id="dowel-problem" component={Problem} width={CANVAS.width} height={CANVAS.height} />
    <Still id="dowel-how-it-works" component={HowItWorks} width={CANVAS.width} height={CANVAS.height} />
    <Still id="dowel-benchmark-results" component={Proof} width={CANVAS.width} height={CANVAS.height} />
    <Still id="dowel-guardrails-overview" component={Guardrail} width={CANVAS.width} height={CANVAS.height} />
    <Still id="dowel-benchmark-journey" component={Journey} width={CANVAS.width} height={CANVAS.height} />
  </>
);

registerRoot(SocialRoot);
