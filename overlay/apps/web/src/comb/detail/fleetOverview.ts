import type { CombThread, CombAccount } from "../types";
import type { LayoutDraft } from "./fleetMapConstellation";
import { LIVE } from "./fleetMapConstellation";
import { layoutScene } from "./fleetMapLayout";
import type { ClusterMode, MapEdge } from "./fleetMapTypes";
import { dayOf, type DateRange } from "./FleetDates";
import type { historyIndex } from "./fleetHistoryModel";

type Index = ReturnType<typeof historyIndex>;

/** The most bars in a row's trend. Compared periods share them. */
export const TREND_BARS = 24;

/** `days` holds every row's last activity. `bars` is the most parts a trend may cut them into. */
export function summarize(
  rows: readonly CombThread[],
  mode: ClusterMode,
  index: Index,
  days: DateRange,
  bars: number,
) {
  const length = days[1] - days[0] + 1;
  // Whole days, the same number in each bar. Uneven bars would show peaks that are not there.
  const step = Math.ceil(length / bars);
  const groups = new Map<
    string,
    {
      key: string;
      label: string;
      count: number;
      active: number;
      agents: number;
      account: CombAccount | null;
      accountKeys: Set<string>;
      /** How many of its threads were last active in each part of the dates, oldest first. */
      trend: number[];
    }
  >();
  for (const t of rows) {
    const accountMode = mode === "accounts";
    const facet = accountMode ? t.account : t.project;
    let item = groups.get(facet.key);
    if (!item) {
      item = {
        key: facet.key,
        label: (accountMode ? index.accountLabel : index.projectLabel)(facet, t.environment),
        account: accountMode
          ? { ...t.account, environment: t.environment, provider: t.provider }
          : null,
        count: 0,
        active: 0,
        agents: 0,
        accountKeys: new Set(),
        trend: Array<number>(Math.ceil(length / step)).fill(0),
      };
      groups.set(facet.key, item);
    }
    item.count++;
    if (LIVE.has(t.state)) item.active++;
    if (t.isSubagent) item.agents++;
    item.accountKeys.add(t.account.key);
    item.trend[item.trend.length - 1 - Math.floor((days[1] - dayOf(t.activityAt)) / step)]!++;
  }
  return groups;
}
export type Groups = ReturnType<typeof summarize>;

export const GROUP_PAGE = 48;

/** Largest first, with groups only the prior period has at the end. The map and the list share it. */
export const rankGroups = (groups: Groups, prior: Groups | null) =>
  [...new Map([...(prior ?? []), ...groups]).values()].sort(
    (a, b) =>
      (groups.get(b.key)?.count ?? 0) - (groups.get(a.key)?.count ?? 0) ||
      a.label.localeCompare(b.label) ||
      a.key.localeCompare(b.key),
  );
export type RankedGroups = ReturnType<typeof rankGroups>;

/** Draws the `shown` groups. Provider totals still count every group. */
export function overviewScene(groups: Groups, shown: RankedGroups, mode: ClusterMode) {
  const drawn = new Set(shown.map(({ key }) => key));
  const drafts: LayoutDraft[] = [];
  const hubs: LayoutDraft[] = [];
  const edges: MapEdge[] = [];
  const providers = new Map<
    string,
    { label: string; count: number; active: number; accounts: number }
  >();
  let matching = 0;
  for (const { key, label, count, active, account, accountKeys: accounts } of groups.values()) {
    matching += count;
    const kind = account ? "account" : "project";
    const id = kind + ":" + key;
    const provider = account?.provider;
    const parentId = provider ? "provider:" + provider.key : null;
    const hub: LayoutDraft = {
      id,
      kind,
      key,
      label: label + " · " + count.toLocaleString(),
      clusterId: id,
      parentId,
      thread: null,
      account,
      providerKey: provider?.key ?? null,
      state: null,
      activeCount: active,
      totalCount: count,
      accountCount: accounts.size,
      context: false,
      satellite: false,
      crossAccountLabel: null,
      z: 18,
      radius: 10 + Math.min(19, Math.log2(count + 1) * 1.5),
      colorKey: key,
    };
    if (drawn.has(key)) hubs.push(hub);
    if (provider && parentId) {
      const p = providers.get(provider.key) ?? {
        label: provider.label,
        count: 0,
        active: 0,
        accounts: 0,
      };
      p.count += count;
      p.active += active;
      p.accounts++;
      providers.set(provider.key, p);
      if (!drawn.has(key)) continue;
      edges.push({
        id: parentId + ">" + id,
        from: parentId,
        to: id,
        kind: "membership",
        crossAccount: false,
        crossProject: false,
        working: false,
        colorKey: key,
      });
    }
  }
  const drawnProviders = new Set(hubs.map(({ providerKey }) => providerKey));
  for (const [key, p] of providers) {
    if (!drawnProviders.has(key)) continue;
    drafts.push({
      id: "provider:" + key,
      kind: "provider",
      key,
      label: p.label,
      clusterId: null,
      parentId: null,
      thread: null,
      account: null,
      providerKey: key,
      state: null,
      activeCount: p.active,
      totalCount: p.count,
      accountCount: p.accounts,
      context: false,
      satellite: false,
      crossAccountLabel: null,
      z: 32,
      radius: 18,
      colorKey: key,
    });
  }
  return layoutScene(
    { drafts: [...drafts, ...hubs], edges, hubs, membersOf: new Map(), matching },
    mode,
  );
}
