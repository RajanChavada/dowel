import React from 'react';
import {C} from '../theme';
import {at, Frame} from './Frame';
import {T} from './rules';

const SIZE = 44;
const LINE = 58;

/** One numbered step. A second line hangs under the first. */
const Step: React.FC<{readonly n: string; readonly top: number; readonly lines: readonly string[]}> = ({n, top, lines}) => (
  <>
    <div style={at(top)}>
      <T size={SIZE} color={C.inkSoft}>
        {n}
      </T>
    </div>
    {lines.map((line, i) => (
      <div key={line} style={at(top + i * LINE, {left: 184})}>
        <T size={SIZE} weight={i === 0 ? 600 : 500}>
          {line}
        </T>
      </div>
    ))}
  </>
);

/** Card 2, what dowel does, in the order it happens. */
export const HowItWorks: React.FC = () => (
  <Frame>
    <div style={at(140)}>
      <T size={66} weight={700}>
        dowel test-merges the work
      </T>
    </div>
    <div style={at(218)}>
      <T size={66} weight={700}>
        before any agent can say done.
      </T>
    </div>

    <Step n="01" top={352} lines={['Each agent owns a folder.']} />
    <Step n="02" top={440} lines={['When one tries to finish, dowel merges everyone’s work', 'in a scratch copy and runs your typecheck.']} />
    <Step n="03" top={586} lines={['Errors go to the agent that owns the file, with the other', 'agent’s new code attached. It fixes its own file.']} />

    <div style={at(776)}>
      <T size={40} color={C.inkSoft}>
        Hooks into Claude Code. Codex and Cursor connect through MCP.
      </T>
    </div>
  </Frame>
);
