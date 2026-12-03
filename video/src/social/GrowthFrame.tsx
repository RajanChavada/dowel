import React from 'react';
import {C} from '../theme';
import {at, Frame} from './Frame';
import {T} from './rules';

export const GrowthFrame: React.FC<{title: string; section: string; children: React.ReactNode}> = ({title, section, children}) => (
  <Frame>
    <div style={at(57, {right: 72, display: 'flex', justifyContent: 'end'})}>
      <T size={40} color={C.inkSoft}>{section}</T>
    </div>
    <div style={at(124)}>
      <T size={72} weight={700}>{title}</T>
    </div>
    {children}
  </Frame>
);
