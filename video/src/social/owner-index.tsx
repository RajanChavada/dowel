import React from 'react';
import {registerRoot, Still} from 'remotion';
import {OwnerClientError, OwnerCleanMerge, OwnerHyphen, OwnerPeerExport, OwnerRepairedMerge} from './Owner';
import {CANVAS} from './rules';

/**
 * The five v0.1.3 retrospective cards, as stills, in the order they read. Their own entry point,
 * so neither film bundle carries them. They are rendered by scripts/owner-preview.mjs into
 * out/v0.1.3-owner and are not published from there.
 *
 *   npx remotion still src/social/owner-index.tsx dowel-v013-client-error out/v0.1.3-owner/dowel-v013-client-error.png
 */
const OwnerCards: React.FC = () => (
  <>
    <Still id="dowel-v013-clean-merge" component={OwnerCleanMerge} width={CANVAS.width} height={CANVAS.height} />
    <Still id="dowel-v013-hyphen" component={OwnerHyphen} width={CANVAS.width} height={CANVAS.height} />
    <Still id="dowel-v013-client-error" component={OwnerClientError} width={CANVAS.width} height={CANVAS.height} />
    <Still id="dowel-v013-peer-export" component={OwnerPeerExport} width={CANVAS.width} height={CANVAS.height} />
    <Still id="dowel-v013-repaired-merge" component={OwnerRepairedMerge} width={CANVAS.width} height={CANVAS.height} />
  </>
);

registerRoot(OwnerCards);
