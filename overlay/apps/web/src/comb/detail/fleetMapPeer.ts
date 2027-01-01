import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";

import { shownState } from "../cuts";
import type { FleetServerConfig } from "../fleetProviders";
import type { CombData } from "../host";
import { resolveAccountModelSelection } from "../newThreadTarget";
import { LIVE_STATES, type CombAccount, type CombFacet, type CombThread } from "../types";
import type { CapacityOf } from "./fleetMapTypes";

export interface MixEntry {
  readonly label: string;
  readonly count: number;
}

export interface PeerCandidate {
  readonly account: CombAccount;
  readonly remainingPct: number;
  /** Live threads on the account, in any project. */
  readonly activeCount: number;
}

export interface ProjectPeerRecommendation {
  readonly activeTotal: number;
  readonly providerMix: readonly MixEntry[];
  readonly modelMix: readonly MixEntry[];
  readonly candidate: PeerCandidate | null;
}

const LIVE: ReadonlySet<string> = new Set(LIVE_STATES);
const isLive = (thread: CombThread) => LIVE.has(shownState(thread));

/** By code unit and not locale, so every machine ranks the same way. */
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function mixOf(
  threads: ReadonlyArray<CombThread>,
  facetOf: (thread: CombThread) => CombFacet,
): ReadonlyArray<MixEntry> {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    const { label } = facetOf(thread);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .toSorted((a, b) => b.count - a.count || compareText(a.label, b.label));
}

/** The provider with the most live threads. With none live, the one used last. */
function dominantProvider(
  active: ReadonlyArray<CombThread>,
  unsettled: ReadonlyArray<CombThread>,
): string | null {
  const byProvider = new Map<string, { count: number; activityAt: number }>();
  for (const { provider, activityAt } of active.length > 0 ? active : unsettled) {
    const seen = byProvider.get(provider.key) ?? { count: 0, activityAt: -Infinity };
    byProvider.set(provider.key, {
      count: active.length > 0 ? seen.count + 1 : 0,
      activityAt: Math.max(seen.activityAt, activityAt),
    });
  }
  const [first] = [...byProvider].toSorted(
    ([aKey, a], [bKey, b]) =>
      b.count - a.count || b.activityAt - a.activityAt || compareText(aKey, bKey),
  );
  return first?.[0] ?? null;
}

/**
 * What a project runs on now, and the account of another provider on its machine with the most
 * left for a second opinion. Null for a project that is gone or archived.
 */
export function computeProjectPeerRecommendation({
  projectKey,
  data,
  capacityOf,
  config = { serverConfig: null, unifiedSettings: DEFAULT_UNIFIED_SETTINGS },
}: {
  readonly projectKey: string;
  readonly data: Pick<CombData, "threads" | "projectsByKey" | "availableAccounts" | "providers"> & {
    readonly now?: number;
  };
  readonly capacityOf: CapacityOf;
  readonly config?: {
    readonly serverConfig: FleetServerConfig | null;
    readonly unifiedSettings: UnifiedSettings;
  };
}): ProjectPeerRecommendation | null {
  const project = data.projectsByKey.get(projectKey);
  if (project === undefined || project.archivedAt != null) return null;

  const unsettled = data.threads.filter(
    (thread) => thread.project.key === projectKey && shownState(thread) !== "settled",
  );
  const active = unsettled.filter(isLive);
  const dominantProviderKey = dominantProvider(active, unsettled);

  const candidates = (data.availableAccounts ?? []).flatMap((account): PeerCandidate[] => {
    // With no provider to differ from, no account is an alternative.
    if (dominantProviderKey === null || account.provider.key === dominantProviderKey) return [];
    if (account.environment.key !== project.environmentId) return [];
    // Without any provider data there is nothing to check, so the capacity alone decides.
    if (
      data.providers.size > 0 &&
      !(
        "selection" in
        resolveAccountModelSelection(
          account,
          project.id,
          { providers: data.providers, now: data.now ?? 0 },
          config,
        )
      )
    ) {
      return [];
    }
    const remainingPct = capacityOf(account)?.remainingPct ?? null;
    if (remainingPct === null || !Number.isFinite(remainingPct) || remainingPct <= 0) return [];
    const activeCount = data.threads.filter(
      (thread) => thread.account.key === account.key && isLive(thread),
    ).length;
    return [{ account, remainingPct, activeCount }];
  });
  const [winner] = candidates.toSorted(
    (a, b) =>
      b.remainingPct - a.remainingPct ||
      a.activeCount - b.activeCount ||
      compareText(a.account.key, b.account.key),
  );

  return {
    activeTotal: active.length,
    providerMix: mixOf(active, (thread) => thread.provider),
    modelMix: mixOf(active, (thread) => thread.model),
    candidate: winner ?? null,
  };
}
