import { flushSync } from "react-dom";

let latest: ViewTransition | null = null;

/** Runs a change of layout as one move of the thread, or at once where motion is unwanted. */
export function withFocusTransition(update: () => void): void {
  const root = document.documentElement;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still || typeof document.startViewTransition !== "function") {
    flushSync(update);
    return;
  }
  root.dataset.combFocusTransition = "";
  const transition = document.startViewTransition(() => flushSync(update));
  latest = transition;
  const done = () => {
    // A quick second change skips this one, and still needs the attribute.
    if (latest === transition) delete root.dataset.combFocusTransition;
  };
  transition.finished.then(done, done);
}
