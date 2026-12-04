import { animate } from 'motion/mini';

export const ease = [0.22, 1, 0.36, 1] as const;
export const motionAllowed = () => matchMedia('(prefers-reduced-motion: no-preference)').matches;
// animate() from motion/mini is not tied to a scopeMotion() scope, so a scope's cleanup calls this to stop
// what is still running when the reader turns on reduced motion.
export const cancelAnimations = (elements: Iterable<Element>) => {
  for (const el of elements) el.getAnimations().forEach((animation) => animation.cancel());
};

// Tab panels: a 150ms opacity fade on the panel that just became visible.
export function fadeInActivePanel(root: Element | null) {
  if (!root || !motionAllowed()) return;
  requestAnimationFrame(() => {
    const panel = root.querySelector('[role="tabpanel"]:not([hidden])');
    if (panel) animate(panel, { opacity: [0, 1] }, { duration: 0.15, ease });
  });
}
