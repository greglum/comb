/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { XIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { DIMENSION_LABELS, STATE_LABELS } from "../labels";
import { facetProvider, type CombData } from "../host";
import { CombFacetIcon, StateMark } from "../marks";
import { outlineFocusTarget } from "../outline/outlineFocusTarget";
import type { CombFilter, LiveState } from "../types";
import { formatFilterChip, type FacetIndex } from "./queueSuggestions";

export interface ActiveFilterStripProps {
  readonly state: LiveState | null;
  readonly activeFilters: ReadonlyArray<CombFilter>;
  readonly facetIndex: FacetIndex | null;
  readonly providers: CombData["providers"];
  readonly armedChip: boolean;
  readonly onRemoveState: () => void;
  readonly onRemoveFilter: (filter: CombFilter) => void;
  readonly onClearAll: () => void;
}

const dimensionPrefix = (filter: CombFilter) =>
  filter.dimension === "pr" ? "PR" : DIMENSION_LABELS[filter.dimension];

export function ActiveFilterStrip({
  state,
  activeFilters,
  facetIndex,
  providers,
  armedChip,
  onRemoveState,
  onRemoveFilter,
  onClearAll,
}: ActiveFilterStripProps) {
  if (state === null && activeFilters.length === 0) return null;

  const stateArmed = armedChip && activeFilters.length === 0 && state !== null;

  return (
    <div
      role="group"
      aria-label="Active filters"
      // The pressed button leaves with its filter, and would take the keyboard focus with it.
      onClick={({ currentTarget }) => {
        if (currentTarget.contains(document.activeElement)) {
          outlineFocusTarget()?.focus({ preventScroll: true });
        }
      }}
      className="flex flex-wrap items-center gap-1 px-3 pb-1.5"
    >
      {state !== null ? (
        <SharedTooltipTrigger
          label={`Status: ${STATE_LABELS[state]}`}
          side="bottom"
          render={
            <button
              type="button"
              aria-label={`Remove filter Status: ${STATE_LABELS[state]}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={onRemoveState}
              className={cn(
                "group inline-flex h-5 max-w-44 cursor-pointer items-center gap-1 rounded-md border border-border/50 bg-accent/65 px-1.5 text-2xs font-medium text-accent-foreground outline-none transition-colors hover:border-border hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                stateArmed && "border-ring/70 bg-accent ring-1 ring-ring/70",
              )}
            />
          }
        >
          <StateMark state={state} />
          <span className="truncate">{STATE_LABELS[state]}</span>
          <XIcon
            aria-hidden
            className="size-2.5 shrink-0 opacity-55 transition-opacity group-hover:opacity-100"
          />
        </SharedTooltipTrigger>
      ) : null}

      {activeFilters.map((filter, index) => {
        const prefix = dimensionPrefix(filter);
        const text = formatFilterChip(filter, facetIndex);
        const [only = "", ...others] = filter.keys;
        // Like the state's mark, the icon takes the place of the prefix. The tooltip still has both.
        const hasIcon =
          others.length === 0 && facetProvider(providers, filter.dimension, only) !== undefined;
        const isLast = index === activeFilters.length - 1;
        return (
          <SharedTooltipTrigger
            key={`${filter.dimension}:${filter.keys.join(",")}`}
            label={`${prefix}: ${text}`}
            side="bottom"
            render={
              <button
                type="button"
                aria-label={`Remove filter ${prefix}: ${text}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onRemoveFilter(filter)}
                className={cn(
                  "group inline-flex h-5 max-w-44 cursor-pointer items-center gap-1 rounded-md border border-border/50 bg-accent/65 px-1.5 text-2xs font-medium text-accent-foreground outline-none transition-colors hover:border-border hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  armedChip && isLast && "border-ring/70 bg-accent ring-1 ring-ring/70",
                )}
              />
            }
          >
            {hasIcon ? (
              <CombFacetIcon dimension={filter.dimension} value={only} providers={providers} />
            ) : null}
            <span className="min-w-0 truncate">
              {hasIcon ? null : <span className="text-muted-foreground">{prefix} · </span>}
              <bdi dir={textDirection(text)}>{text}</bdi>
            </span>
            <XIcon
              aria-hidden
              className="size-2.5 shrink-0 opacity-55 transition-opacity group-hover:opacity-100"
            />
          </SharedTooltipTrigger>
        );
      })}

      <div className="ms-auto">
        <Button
          variant="ghost-muted"
          size="micro"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClearAll}
        >
          Clear
        </Button>
      </div>
    </div>
  );
}
