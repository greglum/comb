/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { type FleetSuggestion, MAX_SUGGESTIONS } from "../fleetSuggestions";
import { type GhostState, visibleGhostText } from "./composerKeys";
import type { InteractionSource, SuggestionItem } from "./useSuggestionStrip";

export interface SuggestionStripProps {
  readonly items: ReadonlyArray<SuggestionItem>;
  readonly onClickChip: (id: string) => void;
  readonly onDismiss: (id: string) => void;
  readonly onInteractChange: (active: boolean, source: InteractionSource) => void;
  /** Takes the focus from a chip that is about to go away. */
  readonly focusComposer: () => void;
}

/** Suggested prompts as chips. Draws nothing without any. */
export function SuggestionStrip(props: SuggestionStripProps) {
  return props.items.length === 0 ? null : <Chips {...props} />;
}

function Chips({
  items,
  onClickChip,
  onDismiss,
  onInteractChange,
  focusComposer,
}: SuggestionStripProps) {
  // Chips that go away under the pointer or the focus fire no leave or blur, which would keep the
  // order frozen for good.
  const release = useStableCallback(() => {
    onInteractChange(false, "hover");
    onInteractChange(false, "strip");
  });
  const releaseOnUnmount = useStableCallback((_node: HTMLDivElement | null) => release);

  return (
    <div
      ref={releaseOnUnmount}
      role="group"
      aria-label="Suggested prompts"
      className="flex min-w-0 flex-wrap items-center gap-1"
      onPointerEnter={() => onInteractChange(true, "hover")}
      onPointerLeave={() => onInteractChange(false, "hover")}
      onFocus={() => onInteractChange(true, "strip")}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onInteractChange(false, "strip");
      }}
    >
      {items.slice(0, MAX_SUGGESTIONS).map((item) => (
        <div
          key={item.id}
          className={cn(
            "group/chip flex min-w-0 items-center rounded-md pe-1 transition-colors focus-within:bg-accent/50 hover:bg-accent/50",
            item.disabled && "opacity-60",
          )}
        >
          <SharedTooltipTrigger
            label={`${item.prompt}\n${item.disabled ? "(No longer current)" : "(Click to fill)"}`}
            className="whitespace-pre-line"
            side="top"
            render={
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                // Not `disabled`, which would drop the focus of a chip whose signal just cleared.
                aria-disabled={item.disabled || undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (!item.disabled) onClickChip(item.id);
                }}
              />
            }
          >
            <span dir="auto" className="max-w-48 truncate">
              {item.label}
            </span>
          </SharedTooltipTrigger>
          <span className="flex opacity-0 transition-opacity group-focus-within/chip:opacity-100 group-hover/chip:opacity-100 pointer-coarse:opacity-100">
            <Button
              type="button"
              size="icon-tiny"
              variant="ghost-muted"
              aria-label="Dismiss suggestion"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation();
                const button = event.currentTarget;
                if (button.ownerDocument.activeElement === button) focusComposer();
                onDismiss(item.id);
              }}
            >
              <XIcon aria-hidden />
            </Button>
          </span>
        </div>
      ))}
    </div>
  );
}

export interface ComposerSuggestions {
  readonly items: ReadonlyArray<SuggestionItem>;
  /** Drawn in the empty box. */
  readonly topGhost: FleetSuggestion | null;
  readonly onDismiss: (id: string) => void;
  readonly onInteractChange: (active: boolean, source: InteractionSource) => void;
  readonly onClickChip: (id: string) => void;
  readonly onAcceptGhost: (suggestion: FleetSuggestion) => void;
}

/** Dismisses the suggestion that shows only as the ghost, where Escape is out of reach by touch. */
export function GhostDismissButton({
  onDismiss,
  focusComposer,
}: {
  readonly onDismiss: () => void;
  readonly focusComposer: () => void;
}) {
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost-muted"
      aria-label="Dismiss suggestion"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        // The button goes away with the suggestion.
        focusComposer();
        onDismiss();
      }}
    >
      <XIcon aria-hidden />
    </Button>
  );
}

const NONE_SUPPRESSED: ReadonlySet<string> = new Set();
const suggestionKey = ({ id, revision }: FleetSuggestion) => `${id}\u0000${revision}`;

/** Whether the strip would only repeat the suggestion that the ghost can show. */
export const isOnlyGhost = ({
  items,
  topGhost,
}: Pick<ComposerSuggestions, "items" | "topGhost">): boolean => {
  const [only] = items;
  return (
    items.length === 1 &&
    only !== undefined &&
    topGhost !== null &&
    suggestionKey(only) === suggestionKey(topGhost)
  );
};

/** The top suggestion, drawn in the empty box. */
export function useComposerGhost({
  text,
  busy,
  suggestions,
  focusComposer,
}: {
  readonly text: string;
  readonly busy: boolean;
  readonly suggestions: ComposerSuggestions;
  readonly focusComposer: () => void;
}) {
  const { items, topGhost } = suggestions;
  const [suppressed, setSuppressed] = useState(NONE_SUPPRESSED);
  const [composing, setComposing] = useState(false);

  const shown = topGhost !== null && !suppressed.has(suggestionKey(topGhost)) ? topGhost : null;
  const prompt = shown?.prompt ?? null;
  const state: GhostState = {
    draft: text,
    busy,
    composing,
  };

  return {
    prompt,
    state,
    /** What is on screen now. */
    text: visibleGhostText(prompt, state),
    setComposing,
    onEdit: () => {
      if (suppressed.size > 0) setSuppressed(NONE_SUPPRESSED);
    },
    accept: () => {
      focusComposer();
      if (shown !== null) suggestions.onAcceptGhost(shown);
    },
    dismiss: () => {
      // Everything on offer now, or the next suggestion would take the place of this one at once.
      const offered = topGhost === null ? items : [...items, topGhost];
      setSuppressed(new Set(offered.map(suggestionKey)));
      if (shown !== null) suggestions.onDismiss(shown.id);
    },
  };
}
