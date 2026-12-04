import { animate } from 'motion/mini';

export const ease = [0.22, 1, 0.36, 1] as const;
export const motionAllowed = () => matchMedia('(prefers-reduced-motion: no-preference)').matches;

// Tab panels: a 150ms opacity fade on the panel that just became visible.
export function fadeInActivePanel(root: Element | null) {
  if (!root || !motionAllowed()) return;
  requestAnimationFrame(() => {
    const panel = root.querySelector('[role="tabpanel"]:not([hidden])');
    if (panel) animate(panel, { opacity: [0, 1] }, { duration: 0.15, ease });
  });
}
