import type { ShownOrder } from "@t3tools/client-runtime/state/thread-search";
import { useState } from "react";

import { useQuietThreadShells } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useThreadSearch } from "../../state/queries";
import { sliceComb, visibleSearchCandidateKeys } from "../cuts";
import type { CombData } from "../host";
import { NO_PROJECT_LABEL } from "../labels";
import { freeTextOf, parseQuery } from "../query";
import type { CombCut, CombMachine, CombSlice, CombState } from "../types";
import { answersFreeText, rankGlobalSearch, resolveSearchScope } from "./rank";

const NO_MACHINES: ReadonlyMap<string, CombMachine> = new Map();

interface Shown {
  readonly scopeKey: string;
  readonly order: ShownOrder;
  readonly lockKey: string;
  /** Every row in the order it was drawn, whatever kind of hit it is. */
  readonly keys: ReadonlyArray<string>;
}

/**
 * What the view lists. While free text is typed, that is what a search of the titles and messages
 * on every machine in scope finds, and else its groups. Raw thread shells stay in here.
 */
export function useCombSearch(input: {
  readonly query: string;
  readonly cut: CombCut;
  readonly state: CombState | null;
  readonly data: CombData;
}): CombSlice {
  const { query, cut, state, data } = input;
  const shells = useQuietThreadShells();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const freeText = freeTextOf(query);
  const active = freeText.length > 0;
  const machines = data.machines ?? NO_MACHINES;
  const { environmentIds, projectIdsByEnvironment, hasClientOnlyFacets } = resolveSearchScope({
    query,
    cut,
    state,
    connectedEnvironmentIds,
    environmentLabels: machines,
    projects: [
      ...data.projects,
      // A thread can outlast its project, and the list still offers the group it is in.
      ...shells
        .filter((shell) => !data.projectsByKey.has(`${shell.environmentId}:${shell.projectId}`))
        .map((shell) => ({
          environmentId: shell.environmentId,
          id: shell.projectId,
          title: NO_PROJECT_LABEL,
        })),
    ],
  });
  const search = useThreadSearch(
    active ? environmentIds : [],
    freeText,
    projectIdsByEnvironment === undefined ? undefined : { projectIdsByEnvironment },
  );

  const scopeKey = JSON.stringify([
    environmentIds,
    projectIdsByEnvironment ?? null,
    [cut.id, cut.filters, cut.sort, state],
    [...parseQuery(query).tokens],
  ]);
  const lockKey = active ? JSON.stringify([freeText, scopeKey]) : null;
  const [shown, setShown] = useState<Shown | null>(null);
  const [lockedFor, setLockedFor] = useState<string | null>(null);
  // New text or another scope ends the lock, also when the old text is typed again later.
  if (lockedFor !== null && lockedFor !== lockKey) setLockedFor(null);
  const view = { threads: data.threads, cut, state, query, now: data.now };
  if (lockKey === null) {
    if (shown !== null) setShown(null);
    return sliceComb(view);
  }

  const previousOrder = shown?.scopeKey === scopeKey ? shown.order : null;
  // Rank the first render of a new scope unlocked so a qualifying message hit can lead, even when
  // `search.isSettled` is still true from an earlier client-only filter.
  const locked = previousOrder !== null && (lockedFor === lockKey || search.isSettled);
  // `isSettled` stays true for an earlier text's results, which must not hold back the new ones.
  const holdsRows =
    lockedFor === lockKey || (search.isSettled && answersFreeText(search.query, freeText));
  const eligibleKeys = visibleSearchCandidateKeys(view);
  const { order, ...ranked } = rankGlobalSearch({
    shells,
    freeText,
    matchedQuery: search.query,
    matches: search.matches,
    projectTitleOf: (thread) => {
      const project = data.projectsByKey.get(`${thread.environmentId}:${thread.projectId}`);
      return project && !project.isScratch ? project.title : null;
    },
    environmentLabelOf:
      data.multiMachine === true
        ? (thread) => machines.get(thread.environmentId)?.label ?? null
        : null,
    eligibleKeys,
    hasClientOnlyFacets,
    previousOrder,
    locked,
    now: data.now,
  });
  const lastKeys = shown?.lockKey === lockKey ? shown.keys : null;
  const slice = sliceComb({
    ...view,
    globalSearch: {
      ...ranked,
      lockedOrder: holdsRows ? lastKeys : null,
      freeText,
      matchedQuery: search.query,
      isPending: search.isPending,
      failed: search.failed,
      lockOrder: () => setLockedFor(lockKey),
    },
  });
  // Kept while unlocked too, so a lock holds what was on screen when it came.
  const drawn = slice.threads.map(({ key }) => key);
  const isSame =
    drawn.length === lastKeys?.length && drawn.every((key, index) => key === lastKeys[index]);
  const keys = isSame ? lastKeys : drawn;
  if (
    shown === null ||
    shown.scopeKey !== scopeKey ||
    shown.order !== order ||
    shown.lockKey !== lockKey ||
    shown.keys !== keys
  ) {
    setShown({ scopeKey, order, lockKey, keys });
  }
  return slice;
}
