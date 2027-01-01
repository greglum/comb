import { useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { type FleetSuggestion, MAX_SUGGESTIONS } from "../fleetSuggestions";

export interface SuggestionItem extends FleetSuggestion {
  /** Its signal is gone, but the chip keeps its place until the user leaves the strip. */
  readonly disabled: boolean;
}

/** The dismissed revision of each suggestion, by `scope` and then by id. */
export type DismissedSuggestions = Readonly<Record<string, Readonly<Record<string, string>>>>;

const NONE_DISMISSED: DismissedSuggestions = {};

export function dismissSuggestion(
  dismissed: DismissedSuggestions,
  scope: string,
  suggestion: FleetSuggestion,
): DismissedSuggestions {
  return {
    ...dismissed,
    [scope]: { ...dismissed[scope], [suggestion.id]: suggestion.revision },
  };
}

export const undismissed = (
  candidates: ReadonlyArray<FleetSuggestion>,
  dismissed: DismissedSuggestions,
  scope: string,
): ReadonlyArray<FleetSuggestion> =>
  candidates.filter(({ id, revision }) => dismissed[scope]?.[id] !== revision);

/**
 * Forgets a dismissal once its signal clears, so the same signal can come back later. Returns
 * `dismissed` itself when nothing changed.
 */
export function pruneDismissed(
  dismissed: DismissedSuggestions,
  scope: string,
  candidates: ReadonlyArray<FleetSuggestion>,
): DismissedSuggestions {
  const entries = Object.entries(dismissed[scope] ?? {});
  // With every slot taken, a missing signal may only be outranked and not cleared.
  if (entries.length === 0 || candidates.length >= MAX_SUGGESTIONS) return dismissed;
  const kept = entries.filter(([id]) => candidates.some((candidate) => candidate.id === id));
  return kept.length === entries.length
    ? dismissed
    : { ...dismissed, [scope]: Object.fromEntries(kept) };
}

/** Keeps the frozen order. Each chip carries its current text, or is disabled once it is gone. */
export const reconcileFrozen = (
  frozen: ReadonlyArray<FleetSuggestion>,
  candidates: ReadonlyArray<FleetSuggestion>,
): ReadonlyArray<SuggestionItem> =>
  frozen.map((item) => {
    const current = candidates.find((candidate) => candidate.id === item.id);
    return current === undefined ? { ...item, disabled: true } : { ...current, disabled: false };
  });

export type InteractionSource = "composer" | "hover" | "strip";

interface FrozenStrip {
  readonly scope: string;
  readonly items: ReadonlyArray<FleetSuggestion>;
}

export interface SuggestionStrip {
  readonly items: ReadonlyArray<SuggestionItem>;
  readonly dismiss: (id: string) => void;
  /** The strip stays frozen while any source is active, since focus and hover overlap. */
  readonly setInteracting: (active: boolean, source?: InteractionSource) => void;
  /** The suggestion as it stands now, or null when it is no longer valid. Use only what this returns. */
  readonly revalidate: (id: string) => FleetSuggestion | null;
}

export function useSuggestionStrip({
  candidates,
  scope,
  paused = false,
}: {
  readonly candidates: ReadonlyArray<FleetSuggestion>;
  /** What the candidates are for, such as the project. Another one thaws the strip. */
  readonly scope: string;
  /** Hides the strip but keeps dismissals, as while threads load. */
  readonly paused?: boolean;
}): SuggestionStrip {
  const [dismissed, setDismissed] = useState(NONE_DISMISSED);
  const [sources, setSources] = useState<ReadonlyArray<InteractionSource>>([]);
  const [frozen, setFrozen] = useState<FrozenStrip | null>(null);

  const pruned = paused ? dismissed : pruneDismissed(dismissed, scope, candidates);
  if (pruned !== dismissed) setDismissed(pruned);

  if (sources.length === 0 && frozen !== null) setFrozen(null);
  const visible = undismissed(candidates, pruned, scope);
  const held = sources.length > 0 && frozen?.scope === scope ? frozen.items : [];
  // Freezes what is on screen; an empty strip waits for its first chips.
  if (sources.length > 0 && !paused && held.length === 0 && visible.length > 0) {
    setFrozen({ scope, items: visible });
  }
  const items = paused ? [] : reconcileFrozen(held.length > 0 ? held : visible, candidates);

  const dismiss = useStableCallback((id: string) => {
    const item = items.find((each) => each.id === id);
    if (item === undefined) return;
    setDismissed((current) => dismissSuggestion(current, scope, item));
    setFrozen(
      (current) => current && { ...current, items: current.items.filter((each) => each.id !== id) },
    );
  });
  const setInteracting = useStableCallback(
    (active: boolean, source: InteractionSource = "composer") => {
      setSources((current) => {
        if (current.includes(source) === active) return current;
        return active ? [...current, source] : current.filter((each) => each !== source);
      });
    },
  );
  const revalidate = useStableCallback((id: string): FleetSuggestion | null =>
    items.some((item) => item.id === id && !item.disabled)
      ? (candidates.find((candidate) => candidate.id === id) ?? null)
      : null,
  );

  return { items, dismiss, setInteracting, revalidate };
}
