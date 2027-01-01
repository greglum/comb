/** What Comb asks the native thread search, and how its answer is ranked and keyed for Comb. */
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { canLeadThreadList, searchThreadList } from "@t3tools/client-runtime/state/thread-list";
import {
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  leadFor,
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type EnvironmentThreadSearchMatch,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { normalizeThreadSearchQuery } from "@t3tools/shared/String";

import { parseQuery, searchable } from "../query";
import type {
  CombCut,
  CombDimension,
  CombFacet,
  CombSearchResult,
  CombSearchSnippet,
  CombState,
  CombThread,
} from "../types";

/** The most message matches a server returns; `limit` in `OrchestrationSearchThreadsInput`. */
const SERVER_MATCH_LIMIT = 50;

/** What `sliceComb` needs to list search results instead of groups. Keys are `CombThread.key`. */
export interface CombGlobalSearchInput extends CombSearchResult {
  /** Native title and message hits, best first. */
  readonly rankedKeys: ReadonlyArray<string>;
  readonly matchedKeys: ReadonlySet<string>;
  /** The rows as they were last shown, once the list is locked. They keep their places. */
  readonly lockedOrder?: ReadonlyArray<string> | null;
}

const comparableQuery = (query: string) =>
  normalizeThreadSearchQuery(query).replace(/\s+/g, " ").toLowerCase();

/** False while the message matches on screen still answer an earlier text than the one typed. */
export const answersFreeText = (matchedQuery: string, freeText: string): boolean =>
  comparableQuery(matchedQuery) === comparableQuery(freeText);

export interface CombSearchScope {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  /** Left out when no project is asked for, so the search covers them all. */
  readonly projectIdsByEnvironment?: Readonly<Record<string, ReadonlyArray<ProjectId>>>;
  /** Whether a filter that the server cannot apply is on, which hides some of its matches. */
  readonly hasClientOnlyFacets: boolean;
}

/** Whether the view's filters and the typed tokens let a facet through, as `sliceComb` does. */
function facetTest(
  dimension: CombDimension,
  cut: CombCut,
  tokens: ReadonlyMap<CombDimension, ReadonlyArray<string>>,
): ((facet: CombFacet) => boolean) | null {
  const filters = cut.filters.filter(
    (filter) => filter.dimension === dimension && filter.keys.length > 0,
  );
  const needles = (tokens.get(dimension) ?? []).map(searchable).filter(Boolean);
  if (filters.length === 0 && needles.length === 0) return null;
  return ({ key, label }) =>
    filters.every((filter) => filter.keys.includes(key)) &&
    (needles.length === 0 ||
      needles.some(
        (needle) => searchable(label).includes(needle) || searchable(key).includes(needle),
      ));
}

const isScoped = (dimension: CombDimension) =>
  dimension === "project" || dimension === "environment";

export function resolveSearchScope(input: {
  readonly query: string;
  readonly cut: CombCut;
  readonly state: CombState | null;
  readonly connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly environmentLabels: ReadonlyMap<string, CombFacet>;
  /** The whole catalog, since a project can have older threads only. */
  readonly projects: ReadonlyArray<Pick<EnvironmentProject, "environmentId" | "id" | "title">>;
}): CombSearchScope {
  const { cut } = input;
  const { tokens } = parseQuery(input.query);
  const hasClientOnlyFacets =
    input.state !== null ||
    [...tokens.keys()].some((dimension) => !isScoped(dimension)) ||
    cut.filters.some(({ dimension, keys }) => keys.length > 0 && !isScoped(dimension));
  const inEnvironment = facetTest("environment", cut, tokens);
  const environmentIds = input.connectedEnvironmentIds.filter(
    (id) =>
      inEnvironment === null ||
      inEnvironment({ key: id, label: input.environmentLabels.get(id)?.label ?? id }),
  );
  const inProject = facetTest("project", cut, tokens);
  if (inProject === null) return { environmentIds, hasClientOnlyFacets };
  const asked = new Set<string>(environmentIds);
  const projectIdsByEnvironment = groupProjectIdsByEnvironment(
    input.projects
      .filter(
        ({ environmentId, id, title }) =>
          asked.has(environmentId) && inProject({ key: `${environmentId}:${id}`, label: title }),
      )
      .map(({ environmentId, id }) => ({ environmentId, projectId: id })),
  );
  return {
    environmentIds: environmentIds.filter((id) => projectIdsByEnvironment[id] !== undefined),
    projectIdsByEnvironment,
    hasClientOnlyFacets,
  };
}

/**
 * Ranks as the app sidebar's search does, without its cap on titles, since Comb's list is
 * virtualized. Keep `order` and pass it back as `previousOrder`, so a late machine moves no row
 * once `locked` is set.
 */
export function rankGlobalSearch(input: {
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly freeText: string;
  /** The query `matches` answer, which trails `freeText` while the user types. */
  readonly matchedQuery: string;
  readonly matches: ReadonlyArray<EnvironmentThreadSearchMatch>;
  readonly projectTitleOf: (thread: EnvironmentThreadShell) => string | null;
  /** Null with one machine, whose name would match every thread. */
  readonly environmentLabelOf: ((thread: EnvironmentThreadShell) => string | null) | null;
  /** Visible keys after client filters; only these may take the message lead slot. */
  readonly eligibleKeys?: ReadonlySet<string>;
  readonly hasClientOnlyFacets: boolean;
  readonly previousOrder: ShownOrder | null;
  readonly locked: boolean;
  readonly now: number;
}) {
  const { freeText, matchedQuery, matches, now, projectTitleOf, environmentLabelOf } = input;
  const candidates = filterSearchableThreads(input.shells);
  // The native match key is JSON, so Comb's key is built from the ids and never from that text.
  const combKeyOf = (thread: EnvironmentThreadShell) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const threadByMatchKey = new Map(
    candidates.map((thread) => [
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
      thread,
    ]),
  );
  const subjectOf = (matchKey: string) => {
    const thread = threadByMatchKey.get(matchKey);
    return (
      thread && threadSearchSubject(thread, projectTitleOf(thread), environmentLabelOf?.(thread))
    );
  };
  const matchByKey = new Map(
    rankMessageMatches(
      matches,
      (match) => subjectOf(threadSearchMatchKey(match)),
      foldSearchQuery(freeText),
      now,
      { picks: false },
    ).map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const order = nextShownOrder(
    input.previousOrder,
    matchedQuery,
    [...matchByKey.keys()],
    Number.POSITIVE_INFINITY,
    {
      locked: input.locked,
      canLead: (key) => {
        const thread = threadByMatchKey.get(key);
        if (
          thread !== undefined &&
          input.eligibleKeys !== undefined &&
          !input.eligibleKeys.has(combKeyOf(thread))
        ) {
          return false;
        }
        return canLeadThreadList({
          match: matchByKey.get(key),
          subject: subjectOf(key),
          // The list must not change with the thread that is open.
          openThreadKey: null,
          query: matchedQuery,
          now,
        });
      },
    },
  );
  const leadKey = leadFor(order, freeText);
  const { results, contentMatches } = searchThreadList(
    candidates,
    freeText,
    new Map(order.keys.map((key) => [key, { leads: key === leadKey }])),
    now,
    { projectTitleOf, ...(environmentLabelOf === null ? {} : { environmentLabelOf }) },
  );
  const rankedKeys = results.map(combKeyOf);
  const snippets = new Map<string, CombSearchSnippet>();
  for (const thread of contentMatches) {
    const match = matchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    if (match === undefined) continue;
    snippets.set(combKeyOf(thread), {
      source: match.source,
      snippet: match.snippet,
      query: matchedQuery,
      ...(match.messageId === undefined ? {} : { messageId: match.messageId }),
      ...(match.quality === undefined ? {} : { quality: match.quality }),
    });
  }
  const matchCounts = new Map<string, number>();
  for (const { environmentId } of matches) {
    matchCounts.set(environmentId, (matchCounts.get(environmentId) ?? 0) + 1);
  }
  return {
    order,
    rankedKeys,
    matchedKeys: new Set(rankedKeys),
    snippets,
    possiblyTruncated:
      input.hasClientOnlyFacets &&
      [...matchCounts.values()].some((count) => count >= SERVER_MATCH_LIMIT),
  };
}

/** The ranked threads in rank order, then the rest in the order they came in. */
export function rankFirst(
  threads: ReadonlyArray<CombThread>,
  rankedKeys: ReadonlyArray<string>,
): ReadonlyArray<CombThread> {
  const ranks = new Map(rankedKeys.map((key, rank) => [key, rank] as const));
  const rankOf = ({ key }: CombThread) => ranks.get(key) ?? ranks.size;
  return threads.toSorted((a, b) => rankOf(a) - rankOf(b));
}

/**
 * `shown` with the rows that are gone left out and the new ones at the end, whatever kind of hit
 * they are. Returns `shown` itself when nothing changes.
 */
export function applyLockedOrder(
  current: ReadonlyArray<string>,
  shown: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const listed = new Set(current);
  const held = new Set(shown);
  const next = [
    ...shown.filter((key) => listed.has(key)),
    ...current.filter((key) => !held.has(key)),
  ];
  return next.length === shown.length && next.every((key, index) => key === shown[index])
    ? shown
    : next;
}
