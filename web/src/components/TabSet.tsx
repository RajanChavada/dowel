import { useRef, type ComponentChildren } from 'preact/compat';
import { Tabs } from '@base-ui/react/tabs';
import { fadeInActivePanel } from '../lib/motion';

type Props = {
  label: string;
  items: { value: string; label: string }[];
  class?: string;
  listClass?: string;
  // Each panel's content is the Astro slot with the item's value as its name.
  [slot: string]: unknown;
};

export default function TabSet({ label, items, class: className = '', listClass = '', ...slots }: Props) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <Tabs.Root ref={root} defaultValue={items[0].value} onValueChange={() => fadeInActivePanel(root.current)} className={className}>
      <Tabs.List aria-label={label} className={`flex overflow-x-auto [scrollbar-width:none] ${listClass}`}>
        {items.map((item) => (
          <Tabs.Tab key={item.value} value={item.value} className="tab">
            {item.label}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      {items.map((item) => (
        <Tabs.Panel key={item.value} value={item.value} keepMounted>
          {slots[item.value] as ComponentChildren}
        </Tabs.Panel>
      ))}
    </Tabs.Root>
  );
}
