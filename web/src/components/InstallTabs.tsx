import { useRef } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { fadeInActivePanel } from '../lib/motion';

type Item = { value: string; label: string; code: string; prompt?: boolean };

export default function InstallTabs({ items }: { items: Item[] }) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <Tabs.Root
      ref={root}
      defaultValue={items[0].value}
      onValueChange={() => fadeInActivePanel(root.current)}
      className="rounded-surface border border-ink-800 bg-ink-900"
      data-install
    >
      <Tabs.List aria-label="Ways to install dowel" className="flex border-b border-ink-800 px-1">
        {items.map((item) => (
          <Tabs.Tab key={item.value} value={item.value} className="tab">
            {item.label}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      {/* All panels share one grid cell, so the box keeps the tallest panel's height when tabs switch. */}
      <div className="grid">
      {items.map((item) => (
        <Tabs.Panel key={item.value} value={item.value} keepMounted data-copy-root className="stack-panel flex items-start gap-3 py-3 pr-3 pl-4 [grid-area:1/1]">
          <pre className="term min-w-0 flex-1 py-1 whitespace-pre-wrap">
            <code>
              {item.prompt && <span className="text-ink-400 select-none" aria-hidden="true" data-no-copy>$ </span>}
              {/* Line breaks may fall after a slash, never inside a word. Copying uses the text, not the <wbr>s. */}
              {item.code.split(/(?<=\/)/).map((part, i) => (i ? [<wbr key={i} />, part] : part))}
            </code>
          </pre>
          <button type="button" className="copy-btn" data-copy aria-label={`Copy ${item.label}`}>
            <span className="idle">Copy</span>
            <span className="copied" aria-hidden="true">Copied</span>
          </button>
        </Tabs.Panel>
      ))}
      </div>
    </Tabs.Root>
  );
}
