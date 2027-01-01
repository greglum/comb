/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import {
  insertRankedSearchResult,
  normalizeSearchText,
  scoreQueryMatch,
  type RankedSearchResult,
} from "@t3tools/shared/searchRanking";

import {
  COMB_SPANS,
  combFacetContext,
  effectiveCut,
  facetsOf,
  isIncluded,
  shownState,
  spanOf,
  spanOfKeys,
} from "../cuts";
import { DIMENSION_LABELS, STATE_LABELS } from "../labels";
import {
  detectNaturalFilters,
  lookupQueryPrefix,
  STATE_ALIASES,
  tokenizeQuery,
  type NaturalFacetIndex,
  type NaturalFilterSuggestion,
} from "../query";
import {
  LIVE_STATES,
  type CombAccount,
  type CombCut,
  type CombDimension,
  type CombFilter,
  type CombState,
  type CombThread,
  type LiveState,
} from "../types";

const MAX_FACET_TOTAL = 10;
const MAX_PER_CATEGORY = 3;
const MAX_PREFIX_SUGGESTIONS = 10;

const EMPTY_TITLES: ReadonlyMap<string, string> = new Map();
const EMPTY_FAMILIES: ReadonlySet<string> = new Set();

const BASE_INDEXED_DIMENSIONS = [
  "project",
  "account",
  "model",
  "provider",
  "environment",
  "group",
  "tag",
  "branch",
] as const satisfies ReadonlyArray<CombDimension>;

export interface FacetIndexEntry {
  readonly key: string;
  readonly label: string;
  readonly searchValue: string;
  readonly count: number;
  readonly sample: CombThread;
}

export interface FacetIndex extends NaturalFacetIndex {
  readonly stateCounts: Readonly<Record<LiveState, number>>;
  readonly prCounts: { readonly yes: number; readonly no: number };
  readonly recencyCounts: ReadonlyMap<string, number>;
  readonly projects: ReadonlyArray<FacetIndexEntry>;
  readonly accounts: ReadonlyArray<FacetIndexEntry>;
  readonly models: ReadonlyArray<FacetIndexEntry>;
  readonly providers: ReadonlyArray<FacetIndexEntry>;
  readonly byDimension: ReadonlyMap<CombDimension, ReadonlyArray<FacetIndexEntry>>;
  readonly labelsByDimension: ReadonlyMap<CombDimension, ReadonlyMap<string, string>>;
}

export type SuggestionItem =
  | {
      readonly kind: "natural";
      readonly id: string;
      readonly category: string;
      readonly suggestion: NaturalFilterSuggestion;
    }
  | {
      readonly kind: "state";
      readonly id: string;
      readonly category: string;
      readonly state: LiveState;
      readonly label: string;
      readonly count: number;
      readonly active: boolean;
    }
  | {
      readonly kind: "facet";
      readonly id: string;
      readonly category: string;
      readonly dimension: CombDimension;
      readonly key: string;
      readonly label: string;
      readonly count: number;
      readonly active: boolean;
      readonly sample?: CombThread;
    }
  | {
      readonly kind: "recent";
      readonly id: string;
      readonly category: string;
      readonly query: string;
    };

export function trailingFilterToken(query: string): {
  readonly dimension: CombDimension;
  readonly needle: string;
  readonly tokenStart: number;
} | null {
  if (query.length === 0) return null;
  const parts = tokenizeQuery(query);
  const last = parts[parts.length - 1];
  if (last === undefined || last.end !== query.length || last.raw.startsWith('"')) return null;
  const colon = last.value.indexOf(":");
  if (colon <= 0) return null;
  const dimension = lookupQueryPrefix(last.value.slice(0, colon));
  if (dimension === undefined) return null;
  return { dimension, needle: last.value.slice(colon + 1), tokenStart: last.start };
}

/**
 * Builds one shared facet index in a single pass over `threads` so suggestions, NL detection, and
 * active filter pills never repeat per-dimension or per-chip thread scans. `accounts` lists ones
 * that may have no thread; they only get a label, so a filter on an idle account can name it.
 */
export function buildFacetIndex(
  threads: ReadonlyArray<CombThread>,
  now: number,
  cut: CombCut,
  accounts: ReadonlyArray<CombAccount> = [],
): FacetIndex {
  const effective = effectiveCut(cut);
  const needsAgent = effective.filters.some((filter) => filter.dimension === "agent");
  const context = needsAgent
    ? combFacetContext({ threads, cut: effective, now })
    : { now, titles: EMPTY_TITLES, families: EMPTY_FAMILIES };

  const dimensions: ReadonlyArray<CombDimension> = needsAgent
    ? [...BASE_INDEXED_DIMENSIONS, "agent"]
    : BASE_INDEXED_DIMENSIONS;

  const rawBuckets = new Map<
    CombDimension,
    Map<string, { key: string; label: string; count: number; sample: CombThread; machine: string }>
  >();
  for (const dimension of dimensions) {
    rawBuckets.set(dimension, new Map());
  }

  const stateCounts: Record<LiveState, number> = {
    needsYou: 0,
    failed: 0,
    unread: 0,
    working: 0,
  };
  let prYes = 0;
  let prNo = 0;
  const recencyBucketCounts = new Map<string, number>();

  for (const thread of threads) {
    const eligible = isIncluded(thread, effective);
    if (eligible) {
      const shown = shownState(thread);
      if (shown === "needsYou" || shown === "failed" || shown === "unread" || shown === "working") {
        stateCounts[shown] += 1;
      }
      if (thread.pullRequests > 0) prYes += 1;
      else prNo += 1;
      for (const { key } of facetsOf(thread, "recency", context)) {
        recencyBucketCounts.set(key, (recencyBucketCounts.get(key) ?? 0) + 1);
      }
    }

    for (const dimension of dimensions) {
      const bucketMap = rawBuckets.get(dimension)!;
      for (const { key, label } of facetsOf(thread, dimension, context)) {
        const existing = bucketMap.get(key);
        if (existing) {
          if (eligible) existing.count += 1;
        } else {
          bucketMap.set(key, {
            key,
            label,
            count: eligible ? 1 : 0,
            sample: thread,
            machine: thread.environment.label,
          });
        }
      }
    }
  }

  const byDimension = new Map<CombDimension, ReadonlyArray<FacetIndexEntry>>();
  const labelsByDimension = new Map<CombDimension, ReadonlyMap<string, string>>();

  for (const dimension of dimensions) {
    const bucketMap = rawBuckets.get(dimension)!;
    const idle =
      dimension === "account" ? accounts.filter((account) => !bucketMap.has(account.key)) : [];
    const labelUses = new Map<string, number>();
    for (const { label } of [...bucketMap.values(), ...idle]) {
      labelUses.set(label, (labelUses.get(label) ?? 0) + 1);
    }

    const nameOf = (label: string, machine: string) =>
      (labelUses.get(label) ?? 0) > 1 ? `${label} · ${machine}` : label;

    const labels = new Map<string, string>(
      idle.map(({ key, label, environment }) => [key, nameOf(label, environment.label)]),
    );
    const entries: FacetIndexEntry[] = [];
    for (const bucket of bucketMap.values()) {
      const disambiguated = nameOf(bucket.label, bucket.machine);
      labels.set(bucket.key, disambiguated);
      if (bucket.count > 0) {
        entries.push({
          key: bucket.key,
          label: disambiguated,
          searchValue: normalizeSearchText(disambiguated),
          count: bucket.count,
          sample: bucket.sample,
        });
      }
    }

    entries.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    labelsByDimension.set(dimension, labels);
    byDimension.set(dimension, entries);
  }

  const recencyCounts = new Map<string, number>();
  for (const span of COMB_SPANS) {
    if (span.keys.length === 0) continue;
    let count = 0;
    for (const key of span.keys) count += recencyBucketCounts.get(key) ?? 0;
    recencyCounts.set(span.key, count);
  }

  return {
    stateCounts,
    prCounts: { yes: prYes, no: prNo },
    recencyCounts,
    projects: byDimension.get("project") ?? [],
    accounts: byDimension.get("account") ?? [],
    models: byDimension.get("model") ?? [],
    providers: byDimension.get("provider") ?? [],
    byDimension,
    labelsByDimension,
  };
}

function activeKeysByDimension(cut: CombCut): ReadonlyMap<CombDimension, ReadonlySet<string>> {
  const map = new Map<CombDimension, ReadonlySet<string>>();
  for (const filter of cut.filters) {
    if (filter.keys.length > 0) {
      map.set(filter.dimension, new Set(filter.keys));
    }
  }
  return map;
}

/** The names that start with the search. Looser matches would cover its results. */
function scoreFacetPrefix(value: string, query: string): number | null {
  return scoreQueryMatch({ value, query, exactBase: 0, prefixBase: 100 });
}

function scoreFacetLabel(value: string, query: string): number | null {
  return scoreQueryMatch({
    value,
    query,
    exactBase: 0,
    prefixBase: 100,
    boundaryBase: 200,
    ...(query.length >= 2 ? { includesBase: 350, fuzzyBase: 550 } : {}),
  });
}

/** Scores a state by its label and by the other names `state:` takes for it. */
function scoreState(
  state: LiveState,
  query: string,
  score: typeof scoreFacetLabel = scoreFacetLabel,
): number | null {
  const scores = [
    score(normalizeSearchText(STATE_LABELS[state]), query),
    score(normalizeSearchText(state), query),
  ];
  const needle = query.replace(/[\s_-]+/gu, "");
  for (const [alias, named] of STATE_ALIASES) {
    // From the start only, as `state:` itself matches, so no loose match hits an unseen name.
    if (named === state && alias.startsWith(needle)) scores.push(score(alias, needle));
  }
  const matched = scores.filter((each) => each !== null);
  return matched.length === 0 ? null : Math.min(...matched);
}

function buildEmptySuggestions(
  facetIndex: FacetIndex,
  cut: CombCut,
  activeState: LiveState | null,
): ReadonlyArray<SuggestionItem> {
  const activeKeys = activeKeysByDimension(cut);
  const items: SuggestionItem[] = [];

  for (const state of ["needsYou", "failed"] as const) {
    if (facetIndex.stateCounts[state] > 0) {
      items.push({
        kind: "state",
        id: `quick:${state}`,
        category: "Quick filters",
        state,
        label: STATE_LABELS[state],
        count: facetIndex.stateCounts[state],
        active: activeState === state,
      });
    }
  }
  if (facetIndex.prCounts.yes > 0) {
    items.push({
      kind: "facet",
      id: "quick:pr:yes",
      category: "Quick filters",
      dimension: "pr",
      key: "yes",
      label: "Has PR",
      count: facetIndex.prCounts.yes,
      active: activeKeys.get("pr")?.has("yes") ?? false,
    });
  }

  for (const [dimension, category, entries] of [
    ["project", "Projects", facetIndex.projects.slice(0, 3)],
    ["account", "Accounts", facetIndex.accounts],
  ] as const) {
    for (const entry of entries) {
      items.push({
        kind: "facet",
        id: `${dimension}:${entry.key}`,
        category,
        dimension,
        key: entry.key,
        label: entry.label,
        count: entry.count,
        active: activeKeys.get(dimension)?.has(entry.key) ?? false,
        sample: entry.sample,
      });
    }
  }

  return items;
}

function buildPrefixSuggestions(input: {
  readonly facetIndex: FacetIndex;
  readonly cut: CombCut;
  readonly activeState: LiveState | null;
  readonly query: string;
  readonly token: NonNullable<ReturnType<typeof trailingFilterToken>>;
}): ReadonlyArray<SuggestionItem> {
  const { facetIndex, cut, activeState, token } = input;
  const normalizedNeedle = normalizeSearchText(token.needle);
  const category = DIMENSION_LABELS[token.dimension];
  const activeKeys = activeKeysByDimension(cut);
  const items: SuggestionItem[] = [];

  if (token.dimension === "state") {
    for (const live of LIVE_STATES) {
      const label = STATE_LABELS[live];
      if (normalizedNeedle !== "" && scoreState(live, normalizedNeedle) === null) continue;
      items.push({
        kind: "state",
        id: `state:${live}`,
        category,
        state: live,
        label,
        count: facetIndex.stateCounts[live],
        active: activeState === live,
      });
    }
  } else if (token.dimension === "pr") {
    const prOptions = [
      { key: "yes", label: "Has PR", count: facetIndex.prCounts.yes },
      { key: "no", label: "No PR", count: facetIndex.prCounts.no },
    ] as const;
    for (const option of prOptions) {
      if (
        normalizedNeedle !== "" &&
        scoreFacetLabel(normalizeSearchText(option.label), normalizedNeedle) === null &&
        scoreFacetLabel(option.key, normalizedNeedle) === null
      ) {
        continue;
      }
      items.push({
        kind: "facet",
        id: `pr:${option.key}`,
        category,
        dimension: "pr",
        key: option.key,
        label: option.label,
        count: option.count,
        active: activeKeys.get("pr")?.has(option.key) ?? false,
      });
    }
  } else if (token.dimension === "recency") {
    const activeSpan = spanOf(cut);
    for (const span of COMB_SPANS) {
      if (span.keys.length === 0) continue;
      if (
        normalizedNeedle !== "" &&
        scoreFacetLabel(normalizeSearchText(span.label), normalizedNeedle) === null &&
        scoreFacetLabel(normalizeSearchText(span.key), normalizedNeedle) === null
      ) {
        continue;
      }
      items.push({
        kind: "facet",
        id: `recency:${span.key}`,
        category,
        dimension: "recency",
        key: span.key,
        label: span.label,
        count: facetIndex.recencyCounts.get(span.key) ?? 0,
        active: activeSpan === span.label,
      });
    }
  } else {
    const entries = facetIndex.byDimension.get(token.dimension) ?? [];
    const limit = token.dimension === "account" ? entries.length : MAX_PREFIX_SUGGESTIONS;
    let selected: ReadonlyArray<FacetIndexEntry>;
    if (normalizedNeedle === "") {
      selected = entries.slice(0, limit);
    } else {
      const ranked: RankedSearchResult<FacetIndexEntry>[] = [];
      for (const entry of entries) {
        const score =
          scoreFacetLabel(entry.searchValue, normalizedNeedle) ??
          scoreFacetLabel(normalizeSearchText(entry.key), normalizedNeedle);
        if (score !== null) {
          insertRankedSearchResult(ranked, { item: entry, score, tieBreaker: entry.label }, limit);
        }
      }
      selected = ranked.map((entry) => entry.item);
    }
    const dimensionActive = activeKeys.get(token.dimension);
    for (const entry of selected) {
      items.push({
        kind: "facet",
        id: `${token.dimension}:${entry.key}`,
        category,
        dimension: token.dimension,
        key: entry.key,
        label: entry.label,
        count: entry.count,
        active: dimensionActive?.has(entry.key) ?? false,
        sample: entry.sample,
      });
    }
  }

  return items;
}

const SEARCHABLE_DIMENSIONS: ReadonlyArray<{
  readonly dimension: "project" | "account" | "model" | "provider";
  readonly category: string;
}> = [
  { dimension: "project", category: "Projects" },
  { dimension: "account", category: "Accounts" },
  { dimension: "model", category: "Models" },
  { dimension: "provider", category: "Providers" },
];

function buildFreeTextSuggestions(input: {
  readonly facetIndex: FacetIndex;
  readonly cut: CombCut;
  readonly activeState: LiveState | null;
  readonly query: string;
}): ReadonlyArray<SuggestionItem> {
  const trimmed = input.query.trim();
  const normalizedQuery = normalizeSearchText(trimmed);
  const activeKeys = activeKeysByDimension(input.cut);
  const items: SuggestionItem[] = [];

  const natural = detectNaturalFilters(trimmed, input.facetIndex);
  if (natural !== null) {
    items.push({
      kind: "natural",
      id: "natural-filter",
      category: "Quick filter",
      suggestion: natural,
    });
  }

  const categoryBuckets: Array<{
    readonly order: number;
    readonly bestScore: number;
    readonly items: ReadonlyArray<SuggestionItem>;
  }> = [];

  if (normalizedQuery !== "") {
    for (let index = 0; index < SEARCHABLE_DIMENSIONS.length; index += 1) {
      const { dimension, category } = SEARCHABLE_DIMENSIONS[index]!;
      const entries = input.facetIndex.byDimension.get(dimension) ?? [];
      const ranked: RankedSearchResult<FacetIndexEntry>[] = [];
      for (const entry of entries) {
        const score = scoreFacetPrefix(entry.searchValue, normalizedQuery);
        if (score !== null) {
          insertRankedSearchResult(
            ranked,
            { item: entry, score, tieBreaker: entry.label },
            MAX_PER_CATEGORY,
          );
        }
      }
      if (ranked.length > 0) {
        const dimensionActive = activeKeys.get(dimension);
        categoryBuckets.push({
          order: index,
          bestScore: ranked[0]!.score,
          items: ranked.map(({ item }) => ({
            kind: "facet",
            id: `${dimension}:${item.key}`,
            category,
            dimension,
            key: item.key,
            label: item.label,
            count: item.count,
            active: dimensionActive?.has(item.key) ?? false,
            sample: item.sample,
          })),
        });
      }
    }

    const rankedStates: RankedSearchResult<LiveState>[] = [];
    for (const live of LIVE_STATES) {
      const label = STATE_LABELS[live];
      const score = scoreState(live, normalizedQuery, scoreFacetPrefix);
      if (score !== null) {
        insertRankedSearchResult(
          rankedStates,
          { item: live, score, tieBreaker: label },
          MAX_PER_CATEGORY,
        );
      }
    }
    if (rankedStates.length > 0) {
      categoryBuckets.push({
        order: SEARCHABLE_DIMENSIONS.length,
        bestScore: rankedStates[0]!.score,
        items: rankedStates.map(({ item: live }) => ({
          kind: "state",
          id: `state:${live}`,
          category: "States",
          state: live,
          label: STATE_LABELS[live],
          count: input.facetIndex.stateCounts[live],
          active: input.activeState === live,
        })),
      });
    }
  }

  categoryBuckets.sort((a, b) => a.bestScore - b.bestScore || a.order - b.order);

  let remainingFacets = MAX_FACET_TOTAL;
  for (const bucket of categoryBuckets) {
    if (remainingFacets <= 0) break;
    const take = bucket.items.slice(0, remainingFacets);
    items.push(...take);
    remainingFacets -= take.length;
  }

  return items;
}

export function buildSuggestions(input: {
  readonly facetIndex: FacetIndex;
  readonly cut: CombCut;
  readonly activeState: LiveState | null;
  readonly query: string;
  readonly token: ReturnType<typeof trailingFilterToken>;
}): ReadonlyArray<SuggestionItem> {
  if (input.query.trim() === "") {
    return buildEmptySuggestions(input.facetIndex, input.cut, input.activeState);
  }
  if (input.token !== null) {
    return buildPrefixSuggestions({ ...input, token: input.token });
  }
  return buildFreeTextSuggestions(input);
}

export function formatFilterChip(filter: CombFilter, facetIndex: FacetIndex | null): string {
  const { dimension, keys } = filter;
  if (dimension === "recency") {
    return (
      spanOfKeys(keys) ??
      keys.map((key) => COMB_SPANS.find((span) => span.key === key)?.label ?? key).join(", ")
    );
  }
  if (dimension === "state") {
    return keys.map((key) => STATE_LABELS[key as CombState] ?? key).join(", ");
  }
  if (dimension === "pr") {
    return keys.map((key) => (key === "yes" ? "Has PR" : key === "no" ? "No PR" : key)).join(", ");
  }
  const labels = facetIndex?.labelsByDimension.get(dimension);
  const fallback = dimension === "tag" || dimension === "branch" ? null : "not loaded";
  return keys.map((key) => labels?.get(key) ?? fallback ?? key).join(", ");
}

export function withSingleFilterKey(
  filters: ReadonlyArray<CombFilter>,
  dimension: CombDimension,
  key: string,
): ReadonlyArray<CombFilter> {
  const current = filters.find((filter) => filter.dimension === dimension);
  const removing = current !== undefined && current.keys.length === 1 && current.keys[0] === key;
  const others = filters.filter((filter) => filter.dimension !== dimension);
  return removing ? others : [...others, { dimension, keys: [key] }];
}
