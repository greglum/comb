/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ArrowRightIcon } from "lucide-react";

import { Kbd } from "../../components/ui/kbd";
import { useStableCallback } from "../../hooks/useStableCallback";
import { type GhostState, visibleGhostText } from "./composerKeys";
import type { InteractionSource } from "./useSuggestionStrip";

/**
 * A suggested prompt, drawn over an empty textarea. The parent must be `relative` and wrap
 * only the textarea, whose own placeholder must be blank while this shows.
 */
export function ComposerGhost({
  prompt,
  state,
  onAccept,
  tabbable = false,
  onInteractChange,
}: {
  readonly prompt: string | null;
  readonly state: GhostState;
  /** Fills the draft and keeps the focus in the textarea. */
  readonly onAccept: () => void;
  /** Keeps the inline action reachable by keyboard when it stands in for the chip strip. */
  readonly tabbable?: boolean;
  readonly onInteractChange?: ((active: boolean, source: InteractionSource) => void) | undefined;
}) {
  const release = useStableCallback(() => {
    onInteractChange?.(false, "hover");
    onInteractChange?.(false, "strip");
  });
  const releaseOnUnmount = useStableCallback((_node: HTMLButtonElement | null) => release);
  const text = visibleGhostText(prompt, state);
  if (text === null) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 flex min-w-0 select-none items-center px-1 text-sm leading-relaxed text-(--comb-capacity-ink)">
      <span aria-hidden="true" dir="auto" className="min-w-0 truncate">
        {text}
      </span>
      <button
        ref={onInteractChange === undefined ? undefined : releaseOnUnmount}
        type="button"
        tabIndex={tabbable ? 0 : -1}
        aria-label={`Use suggested prompt: ${text}`}
        className="pointer-events-auto relative ms-2 inline-flex shrink-0 cursor-pointer rounded outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:after:absolute pointer-coarse:after:left-1/2 pointer-coarse:after:top-1/2 pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 [&:hover_kbd]:text-foreground"
        // Canceling the mouse press is what keeps the focus in the textarea.
        onMouseDown={(event) => event.preventDefault()}
        onPointerEnter={() => onInteractChange?.(true, "hover")}
        onPointerLeave={() => onInteractChange?.(false, "hover")}
        onFocus={() => onInteractChange?.(true, "strip")}
        onBlur={() => onInteractChange?.(false, "strip")}
        onClick={onAccept}
      >
        <span className="pointer-coarse:hidden">
          <Kbd dir="ltr" variant="outline">
            ⇥ Tab
          </Kbd>
        </span>
        <span
          aria-hidden="true"
          className="hidden h-5 items-center justify-center rounded-full border border-foreground/15 px-1.5 text-muted-foreground pointer-coarse:inline-flex"
        >
          <ArrowRightIcon className="size-3.5" />
        </span>
      </button>
    </div>
  );
}
