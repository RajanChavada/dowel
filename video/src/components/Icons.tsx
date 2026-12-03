import React from 'react';

// Drawn, not typed, so they look the same whichever font subset is loaded.

export const Arrow: React.FC<{readonly color?: string}> = ({color = 'currentColor'}) => (
  <svg viewBox="0 0 28 20" style={{width: '0.9em', height: '0.64em', display: 'inline-block', verticalAlign: '0.02em', margin: '0 0.3em'}}>
    <path d="M2 10 H24 M16 3 L24 10 L16 17" fill="none" stroke={color} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const Check: React.FC<{readonly color?: string}> = ({color = 'currentColor'}) => (
  <svg viewBox="0 0 24 24" style={{width: '0.82em', height: '0.82em', display: 'inline-block', verticalAlign: '-0.08em'}}>
    <path d="M4 12.5 L9.5 18 L20 6.5" fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
