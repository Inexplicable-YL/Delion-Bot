import { flushSync } from 'react-dom';

export function withViewTransition(apply: () => void) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    apply();
    return;
  }
  const transition = document.startViewTransition?.(() => flushSync(apply));
  if (!transition) {
    apply();
    return;
  }
  void Promise.all([transition.ready, transition.finished]).catch(() => {});
}
