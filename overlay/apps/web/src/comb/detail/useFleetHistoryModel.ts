import { useDeferredValue } from "react";

import type { CombAccount, CombThread } from "../types";
import type { DateRange } from "./FleetDates";
import {
  historyIndex,
  historyPage,
  historyPeriods,
  historyResults,
  PAGE_SIZE,
  type HistoryFilters,
} from "./fleetHistoryModel";
import { buildConstellationScene } from "./fleetMapLayout";
import type { ClusterMode } from "./fleetMapTypes";
import {
  GROUP_PAGE,
  overviewScene,
  rankGroups,
  summarize,
  TREND_BARS,
  type Groups,
  type RankedGroups,
} from "./fleetOverview";

// React Compiler caches these steps only as they are split here. It takes what goes into a hook, or
// comes out of one, as final. Any other call that gets the index may change it, as far as it knows,
// so both would share one cache entry. It drops an entry that has a hook between its steps.

type Index = ReturnType<typeof historyIndex>;

interface Level {
  readonly range: DateRange | null;
  readonly filters: HistoryFilters;
  readonly query: string;
  readonly family: string | null;
  readonly mode: ClusterMode;
  readonly compare: boolean;
  readonly detail: boolean;
}

const NO_GROUPS: RankedGroups = [];
const NO_PAGE: ReturnType<typeof historyPage> = { page: [], contextKeys: new Set(), threads: [] };

/** What matches, and its totals. They follow the typed search a render later. */
function useMatches(
  index: Index,
  periods: ReturnType<typeof historyPeriods>,
  { range, filters, query, family, mode, compare }: Level,
) {
  const text = useDeferredValue(query);
  const { matches, facets, histogram } = historyResults(index, range, filters, text, family);
  const bars = compare ? TREND_BARS / 2 : TREND_BARS;
  const groups = summarize(matches, mode, index, periods.dates, bars);
  const previous = compare ? periods.previous : null;
  const prior = previous
    ? summarize(
        historyResults(index, previous, filters, text, family).matches,
        mode,
        index,
        previous,
        bars,
      )
    : null;
  return { text, matches, facets, histogram, groups, prior, previous, compared: periods.compared };
}

function useResults(index: Index, now: number, level: Level) {
  const periods = historyPeriods(index, level.range, now);
  const results = useMatches(index, periods, level);
  const { matches, groups, prior } = results;
  const aggregate = !level.family && !level.detail && (matches.length > PAGE_SIZE || level.compare);
  const ranked = aggregate ? rankGroups(groups, prior) : NO_GROUPS;
  return { results, aggregate, ranked };
}

/** What is up in the list and on the map. */
function pageAt(
  index: Index,
  matches: readonly CombThread[],
  groups: Groups,
  ranked: RankedGroups,
  mode: ClusterMode,
  aggregate: boolean,
  offset: number,
) {
  // One offset pages whichever list is up: groups in the overview, threads otherwise.
  const pageSize = aggregate ? GROUP_PAGE : PAGE_SIZE;
  const total = aggregate ? ranked.length : matches.length;
  const start = offset >= total ? 0 : offset - (offset % pageSize);
  const groupRows = ranked.slice(start, start + GROUP_PAGE);
  const batch = aggregate ? NO_PAGE : historyPage(index, matches, start);
  const scene = aggregate
    ? overviewScene(groups, groupRows, mode)
    : buildConstellationScene(
        batch.threads,
        [],
        {
          scope: "history",
          contextKeys: batch.contextKeys,
          accountKey: null,
          providerKey: null,
          modelKey: null,
        },
        mode,
      );
  return { pageSize, total, start, groupRows, batch, scene };
}

export function useFleetHistoryModel(
  threads: readonly CombThread[],
  accounts: readonly CombAccount[] | undefined,
  now: number,
  level: Level & { readonly offset: number },
) {
  const { mode, offset } = level;
  const index = historyIndex(threads, now, accounts);
  const { results, aggregate, ranked } = useResults(index, now, level);
  const page = pageAt(index, results.matches, results.groups, ranked, mode, aggregate, offset);
  return { index, results, aggregate, page };
}
