/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { CheckIcon, ClockIcon, HistoryIcon, ListFilterIcon, SearchIcon, XIcon } from "lucide-react";
import { Fragment, useId, useRef, useState, type RefObject } from "react";

import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { Button } from "../../components/ui/button";
import { Kbd } from "../../components/ui/kbd";
import { Popover, PopoverPopup } from "../../components/ui/popover";
import { cn } from "../../lib/utils";
import { useSearchQueryHistoryStore } from "../../searchQueryHistoryStore";
import { textDirection } from "../../textDirection";
import { spanOf, withSpan } from "../cuts";
import { toggleFilterKey, type CombSettings } from "../combSettings";
import type { CombData } from "../host";
import { CombProjectIcon, CombProviderIcon, StateMark } from "../marks";
import { freeTextOf } from "../query";
import type { CombFilter, CombSearchResult, LiveState } from "../types";
import { ActiveFilterStrip } from "./ActiveFilterStrip";
import { DisplayMenu } from "./DisplayMenu";
import {
  buildFacetIndex,
  buildSuggestions,
  trailingFilterToken,
  withSingleFilterKey,
  type SuggestionItem,
} from "./queueSuggestions";

/** Leaves room for the quick filters below them. */
const MAX_RECENT = 5;

export interface QueueToolbarProps {
  readonly settings: CombSettings;
  readonly data: CombData;
  readonly query: string;
  readonly state: LiveState | null;
  readonly unreadCount: number;
  /** The results on screen, which can be behind what is typed. */
  readonly search?: CombSearchResult | undefined;
  /** Opens the best result. */
  readonly onOpenFirstResult?: (() => void) | undefined;
  readonly searchRef: RefObject<HTMLInputElement | null>;
  readonly onQuery: (query: string) => void;
  readonly onPickState: (state: LiveState | null) => void;
  /** Changes the search and the status in one step, so neither update drops the other. */
  readonly onApplyQueryAndState?: (query: string, state: LiveState | null) => void;
  readonly onMarkAllRead: () => void;
  readonly onResetLayout: () => void;
  readonly onClearAll: () => void;
  /** Leaves the search for the results. */
  readonly onMoveToOutline: () => void;
  /** These go to the display menu as they are; see `DisplayMenuProps`. */
  readonly onReviewSettle?: (() => void) | undefined;
  readonly eligibleSettleCount?: number | undefined;
  readonly displayMenuOpen?: boolean | undefined;
  readonly onDisplayMenuOpenChange?: ((open: boolean) => void) | undefined;
  readonly hasCollapsibleGroups?: boolean | undefined;
  readonly hasCustomExpansion?: boolean | undefined;
  readonly onExpandAll?: (() => void) | undefined;
  readonly onCollapseAll?: (() => void) | undefined;
  readonly onResetExpansion?: (() => void) | undefined;
}

function setSingleFilter(
  filters: ReadonlyArray<CombFilter>,
  nextFilter: CombFilter,
): ReadonlyArray<CombFilter> {
  const others = filters.filter((filter) => filter.dimension !== nextFilter.dimension);
  return nextFilter.keys.length === 0 ? others : [...others, nextFilter];
}

function SuggestionIcon({ item, data }: { item: SuggestionItem; data: CombData }) {
  if (item.kind === "natural") {
    return <ListFilterIcon aria-hidden className="size-3.5 shrink-0 text-primary" />;
  }
  if (item.kind === "recent") {
    return <HistoryIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (item.kind === "state") {
    return <StateMark state={item.state} />;
  }
  if (item.dimension === "pr") {
    const PrIcon = PullRequestGlyph.pullRequest;
    return <PrIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (item.dimension === "recency") {
    return <ClockIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (item.dimension === "project" && item.sample !== undefined) {
    return <CombProjectIcon thread={item.sample} data={data} />;
  }
  if (
    (item.dimension === "account" || item.dimension === "provider" || item.dimension === "model") &&
    item.sample !== undefined
  ) {
    return <CombProviderIcon thread={item.sample} data={data} />;
  }
  return null;
}

export function QueueToolbar({
  settings,
  data,
  query,
  state,
  unreadCount,
  search,
  onOpenFirstResult,
  searchRef,
  onQuery,
  onPickState,
  onApplyQueryAndState,
  onMarkAllRead,
  onResetLayout,
  onClearAll,
  onMoveToOutline,
  onReviewSettle,
  eligibleSettleCount,
  displayMenuOpen,
  onDisplayMenuOpenChange,
  hasCollapsibleGroups,
  hasCustomExpansion,
  onExpandAll,
  onCollapseAll,
  onResetExpansion,
}: QueueToolbarProps) {
  const { cut } = settings;
  const listId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);

  // Keeps the caret steady while router search params catch up, while honoring external clears.
  const [draft, setDraft] = useState<string | null>(null);
  const [lastPropQuery, setLastPropQuery] = useState(query);
  if (query !== lastPropQuery) {
    setLastPropQuery(query);
    if (draft === query || query === "") setDraft(null);
  }

  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [armedChip, setArmedChip] = useState(false);

  const shown = draft ?? query;
  const token = shown.trim() === "" ? null : trailingFilterToken(shown);

  const updateQuery = (text: string) => {
    const nextToken = text.trim() === "" ? null : trailingFilterToken(text);
    setDraft(text);
    setDismissed(false);
    setActiveIndex(nextToken !== null ? 0 : -1);
    setArmedChip(false);
    onQuery(text);
  };

  const scrollOptionIntoView = (index: number) => {
    if (index < 0) return;
    const view = listRef.current?.ownerDocument.defaultView ?? window;
    view.requestAnimationFrame(() => {
      const list = listRef.current;
      if (!list) return;
      if (index === 0) {
        list.scrollTop = 0;
        return;
      }
      list
        .querySelector<HTMLElement>(`[data-option-index="${index}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
  };

  const activeFilters = cut.filters.filter(({ keys }) => keys.length > 0);
  const facetIndex =
    (focused && !dismissed) || activeFilters.length > 0
      ? buildFacetIndex(data.threads, data.now, cut, data.availableAccounts)
      : null;
  const recent = useSearchQueryHistoryStore((history) => history.queries);
  const suggestions: ReadonlyArray<SuggestionItem> =
    focused && !dismissed && facetIndex !== null
      ? [
          ...(shown.trim() === "" ? recent.slice(0, MAX_RECENT) : []).map(
            (text) =>
              ({
                kind: "recent",
                id: `recent:${text}`,
                category: "Recent searches",
                query: text,
              }) as const,
          ),
          ...buildSuggestions({ facetIndex, cut, activeState: state, query: shown, token }),
        ]
      : [];
  const showSuggestions = focused && !dismissed && suggestions.length > 0;
  const safeIndex =
    suggestions.length === 0 || activeIndex < 0
      ? -1
      : Math.min(activeIndex, suggestions.length - 1);

  const removeFilter = (filter: CombFilter) => {
    setArmedChip(false);
    settings.editCut({
      filters:
        filter.dimension === "recency"
          ? withSpan(cut, null)
          : cut.filters.filter((other) => other.dimension !== filter.dimension),
    });
  };

  /** Shows `nextQuery` in the box and sends it, with the status when one changes too. */
  const applyQuery = (nextQuery: string, nextState?: LiveState | null) => {
    setDraft(nextQuery !== query ? nextQuery : null);
    if (nextState === undefined) {
      if (nextQuery !== query) onQuery(nextQuery);
      return;
    }
    if (nextQuery === query) {
      onPickState(nextState);
    } else if (onApplyQueryAndState !== undefined) {
      onApplyQueryAndState(nextQuery, nextState);
    } else {
      onQuery(nextQuery);
      onPickState(nextState);
    }
  };

  const applySuggestion = (item: SuggestionItem) => {
    if (item.kind === "recent") {
      setDismissed(true);
      setActiveIndex(-1);
      setArmedChip(false);
      applyQuery(item.query);
      searchRef.current?.focus();
      return;
    }

    if (item.kind === "natural") {
      const { suggestion } = item;
      setDismissed(true);
      setActiveIndex(-1);
      setArmedChip(false);
      applyQuery(suggestion.remainingQuery, suggestion.state ?? undefined);
      // The picked state replaces a status filter, which would otherwise hide what it shows.
      let nextFilters =
        suggestion.state === null
          ? cut.filters
          : cut.filters.filter((filter) => filter.dimension !== "state");
      for (const filter of suggestion.filters) {
        nextFilters = setSingleFilter(nextFilters, filter);
      }
      if (nextFilters !== cut.filters) {
        settings.editCut({ filters: nextFilters });
      }
      searchRef.current?.focus();
      return;
    }

    const nextQuery = token === null ? "" : shown.slice(0, token.tokenStart).trimEnd();
    setDismissed(true);
    setActiveIndex(-1);
    setArmedChip(false);
    if (item.kind === "state") {
      applyQuery(nextQuery, state === item.state ? null : item.state);
    } else if (item.dimension === "recency") {
      applyQuery(nextQuery);
      settings.editCut({
        filters: withSpan(cut, spanOf(cut) === item.label ? null : item.label),
      });
    } else {
      applyQuery(nextQuery);
      const nextFilters =
        item.dimension === "pr"
          ? withSingleFilterKey(cut.filters, item.dimension, item.key)
          : toggleFilterKey(cut.filters, item.dimension, item.key);
      settings.editCut({ filters: nextFilters });
    }
    searchRef.current?.focus();
  };

  const hasRemovablePill = activeFilters.length > 0 || state !== null;

  return (
    <div className="flex shrink-0 flex-col">
      <div className="flex min-w-0 items-center gap-1.5 px-3 pb-2">
        <Popover
          open={showSuggestions}
          onOpenChange={(open) => {
            if (!open) setDismissed(true);
          }}
        >
          <div
            ref={containerRef}
            onClick={() => {
              if (focused && dismissed) setDismissed(false);
              searchRef.current?.focus();
            }}
            className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-transparent bg-sidebar-control-surface/70 px-2.5 transition-colors hover:bg-sidebar-control-surface/90 focus-within:border-ring/60 focus-within:bg-sidebar-control-surface"
          >
            <SearchIcon aria-hidden className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            <input
              ref={searchRef}
              type="text"
              role="combobox"
              aria-label="Search or filter threads"
              aria-autocomplete="list"
              aria-expanded={showSuggestions}
              aria-controls={showSuggestions ? listId : undefined}
              aria-activedescendant={
                showSuggestions && safeIndex >= 0 ? `${listId}-${safeIndex}` : undefined
              }
              placeholder="Search or filter…"
              value={shown}
              // The address drops a longer search whole.
              maxLength={500}
              onFocus={() => {
                setFocused(true);
                setDismissed(false);
                setActiveIndex(token !== null ? 0 : -1);
              }}
              onBlur={() => {
                setFocused(false);
                setDismissed(false);
                setActiveIndex(-1);
                setArmedChip(false);
                setDraft(null);
              }}
              onChange={(event) => updateQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                // Safari ends the composition before the Enter that accepts it, which still says 229.
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                if (event.key === "ArrowDown") {
                  if (showSuggestions) {
                    event.preventDefault();
                    const next = safeIndex < 0 ? 0 : (safeIndex + 1) % suggestions.length;
                    setActiveIndex(next);
                    scrollOptionIntoView(next);
                  } else if (search !== undefined && shown.trim() !== "") {
                    event.preventDefault();
                    onMoveToOutline();
                  } else if (dismissed) {
                    event.preventDefault();
                    setDismissed(false);
                    setActiveIndex(0);
                    scrollOptionIntoView(0);
                  }
                  return;
                }
                if (event.key === "ArrowUp" && showSuggestions) {
                  event.preventDefault();
                  const next = safeIndex <= 0 ? suggestions.length - 1 : safeIndex - 1;
                  setActiveIndex(next);
                  scrollOptionIntoView(next);
                  return;
                }
                if (event.key === "Enter") {
                  const chosen = showSuggestions ? suggestions[safeIndex] : undefined;
                  if (chosen === undefined && showSuggestions && shown.trim() === "") return;
                  event.preventDefault();
                  if (chosen !== undefined) {
                    applySuggestion(chosen);
                    return;
                  }
                  const freeText = freeTextOf(shown);
                  if (search !== undefined && freeText !== "") {
                    setDismissed(true);
                    // While typing is ahead of the results, the first one answers an older search.
                    if (freeText === search.freeText) onOpenFirstResult?.();
                  } else if (showSuggestions) setDismissed(true);
                  else onMoveToOutline();
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  if (showSuggestions) {
                    setDismissed(true);
                    setActiveIndex(-1);
                  } else if (shown !== "") {
                    setDraft("");
                    setDismissed(true);
                    setActiveIndex(-1);
                    setArmedChip(false);
                    onQuery("");
                  } else {
                    setArmedChip(false);
                    onMoveToOutline();
                  }
                  return;
                }
                if (event.key === "Backspace" && shown === "" && hasRemovablePill) {
                  event.preventDefault();
                  if (showSuggestions) {
                    setDismissed(true);
                    setActiveIndex(-1);
                  }
                  if (armedChip) {
                    setArmedChip(false);
                    if (activeFilters.length > 0) {
                      removeFilter(activeFilters[activeFilters.length - 1]!);
                    } else if (state !== null) {
                      onPickState(null);
                    }
                  } else {
                    setArmedChip(true);
                  }
                  return;
                }
                if (armedChip) setArmedChip(false);
              }}
              className="h-full min-w-0 flex-1 bg-transparent text-xs text-sidebar-foreground outline-none placeholder:text-sidebar-foreground/65"
            />
            {shown !== "" ? (
              <Button
                variant="ghost-muted"
                size="icon-tiny"
                aria-label="Clear filter query"
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation();
                  updateQuery("");
                  searchRef.current?.focus();
                }}
              >
                <XIcon aria-hidden />
              </Button>
            ) : !focused ? (
              <Kbd>/</Kbd>
            ) : null}
          </div>
          <PopoverPopup
            anchor={containerRef}
            align="start"
            side="bottom"
            sideOffset={4}
            padding="none"
            initialFocus={false}
            finalFocus={false}
            className="w-[max(var(--anchor-width),17rem)] max-w-[calc(100vw-1.5rem)]"
          >
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label="Filter suggestions"
              onMouseDown={(event) => event.preventDefault()}
              className="max-h-72 overflow-y-auto p-1"
            >
              {suggestions.map((item, index) => {
                const selected = index === safeIndex;
                const previous = index > 0 ? suggestions[index - 1] : undefined;
                const showHeader =
                  item.kind !== "natural" &&
                  (previous === undefined || previous.category !== item.category);
                return (
                  <Fragment key={item.id}>
                    {showHeader ? (
                      <div
                        role="presentation"
                        aria-hidden="true"
                        className={cn(
                          "px-2 pb-0.5 font-medium text-2xs text-muted-foreground select-none",
                          index === 0 ? "pt-0.5" : "pt-1.5",
                        )}
                      >
                        {item.category}
                      </div>
                    ) : null}
                    <button
                      id={`${listId}-${index}`}
                      data-option-index={index}
                      type="button"
                      tabIndex={-1}
                      role="option"
                      aria-selected={selected}
                      onPointerMove={(event) => {
                        const prev = lastPointerRef.current;
                        if (prev !== null && prev.x === event.clientX && prev.y === event.clientY) {
                          return;
                        }
                        lastPointerRef.current = { x: event.clientX, y: event.clientY };
                        if (activeIndex !== index) setActiveIndex(index);
                      }}
                      onClick={() => applySuggestion(item)}
                      className={cn(
                        "flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-xs text-foreground outline-none transition-colors",
                        selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                      )}
                    >
                      <SuggestionIcon item={item} data={data} />
                      {item.kind === "natural" ? (
                        <>
                          <span className="min-w-0 flex-1 truncate">
                            <span className="text-muted-foreground">Filter: </span>
                            <span className="font-medium">{item.suggestion.label}</span>
                          </span>
                          {item.suggestion.remainingQuery !== "" ? (
                            <span
                              className="max-w-20 truncate text-muted-foreground text-2xs"
                              dir={textDirection(item.suggestion.remainingQuery)}
                            >
                              “{item.suggestion.remainingQuery}”
                            </span>
                          ) : null}
                        </>
                      ) : item.kind === "recent" ? (
                        <span className="min-w-0 flex-1 truncate" dir={textDirection(item.query)}>
                          {item.query}
                        </span>
                      ) : (
                        <>
                          <span
                            className="min-w-0 flex-1 truncate"
                            dir={item.kind === "facet" ? textDirection(item.label) : undefined}
                          >
                            {item.label}
                          </span>
                          {item.active ? (
                            <>
                              <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                              <span className="sr-only">Applied</span>
                            </>
                          ) : null}
                          <span className="text-muted-foreground tabular-nums">{item.count}</span>
                        </>
                      )}
                    </button>
                  </Fragment>
                );
              })}
            </div>
          </PopoverPopup>
        </Popover>

        <DisplayMenu
          settings={settings}
          unreadCount={unreadCount}
          onMarkAllRead={onMarkAllRead}
          onReviewSettle={onReviewSettle}
          eligibleSettleCount={eligibleSettleCount}
          onResetLayout={onResetLayout}
          open={displayMenuOpen}
          onOpenChange={onDisplayMenuOpenChange}
          hasCollapsibleGroups={hasCollapsibleGroups}
          hasCustomExpansion={hasCustomExpansion}
          onExpandAll={onExpandAll}
          onCollapseAll={onCollapseAll}
          onResetExpansion={onResetExpansion}
        />
      </div>

      <ActiveFilterStrip
        state={state}
        activeFilters={activeFilters}
        facetIndex={facetIndex}
        providers={data.providers}
        armedChip={armedChip}
        onRemoveState={() => {
          setArmedChip(false);
          onPickState(null);
        }}
        onRemoveFilter={removeFilter}
        onClearAll={() => {
          setArmedChip(false);
          onClearAll();
        }}
      />
    </div>
  );
}
