/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { machineLabeler } from "./fleetMapLayout";
import { prBadgeState, stateLabelOf } from "../cuts";
import { STATE_LABELS } from "../labels";
import type { CombAccount, CombAttentionReason, CombThread } from "../types";
import { dayOf, type DateRange } from "./FleetDates";

export const dimensions = [
  "provider",
  "account",
  "project",
  "model",
  "state",
  "agent",
  "reason",
  "branch",
  "tag",
  "environment",
  "pr",
] as const;
export type Dimension = (typeof dimensions)[number];
/** A thread passes with any of `any` and none of `none`. Every dimension must pass. */
export interface FilterRule {
  readonly any?: readonly string[];
  readonly none?: readonly string[];
}
export type HistoryFilters = { readonly [D in Dimension]?: FilterRule };
export type FilterMode = keyof FilterRule;

export const withFilter = (filters: HistoryFilters, d: Dimension, key: string): HistoryFilters => ({
  ...filters,
  [d]: { any: [key] },
});
export const singleFilter = (d: Dimension, key: string): HistoryFilters => withFilter({}, d, key);

/** Adds or removes one value. A value is never both included and excluded. */
export function toggleFilter(
  filters: HistoryFilters,
  d: Dimension,
  key: string,
  mode: FilterMode,
): HistoryFilters {
  const { [d]: rule, ...rest } = filters;
  const had = rule?.[mode]?.includes(key);
  const any = (rule?.any ?? []).filter((each) => each !== key);
  const none = (rule?.none ?? []).filter((each) => each !== key);
  if (!had) (mode === "any" ? any : none).push(key);
  if (!any.length && !none.length) return rest;
  return { ...rest, [d]: { ...(any.length ? { any } : {}), ...(none.length ? { none } : {}) } };
}

const NONE = "~none";
const REASON_LABELS: Readonly<Record<CombAttentionReason, string>> = {
  approval: "Approval",
  question: "Question",
  action: "Action",
  request: "Request",
  limit: "Usage limit",
  error: "Error",
};
const PR_LABELS = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };
const NO_TAGS = [NONE];
/** Stands for a tag named like `NONE`, which saved views hold for no tag. T3 trims tags, so none has this key. */
const NONE_TAG = " " + NONE;
const tagKey = (tag: string) => (tag === NONE ? NONE_TAG : tag);

function valuesOf(t: CombThread, d: Dimension): string | readonly string[] {
  switch (d) {
    case "state":
      return t.archived ? "archived" : t.state;
    case "agent":
      return t.isSubagent ? "subagent" : "agent";
    case "reason":
      return t.attentionReason ?? NONE;
    case "branch":
      return t.branch === null ? NONE : "branch:" + t.branch;
    case "tag":
      return t.tags.length ? t.tags.map(tagKey) : NO_TAGS;
    case "pr":
      return t.prSummary?.total ? prBadgeState(t.prSummary) : t.pullRequests > 0 ? "open" : NONE;
    default:
      return t[d].key;
  }
}

function labelOf(
  index: ReturnType<typeof historyIndex>,
  t: CombThread,
  d: Dimension,
  key: string,
): string {
  switch (d) {
    case "account":
      return index.accountLabel(t.account, t.environment);
    case "project":
      return index.projectLabel(t.project, t.environment);
    case "state":
      return t.archived ? "Archived" : STATE_LABELS[t.state];
    case "agent":
      return t.isSubagent ? "Subagent" : "Agent";
    case "reason":
      return t.attentionReason ? REASON_LABELS[t.attentionReason] : "No reason";
    case "branch":
      return t.branch ?? "No branch";
    case "tag":
      return key === NONE ? "No tag" : key === NONE_TAG ? NONE : key;
    case "pr":
      return key === NONE ? "No pull request" : PR_LABELS[key as keyof typeof PR_LABELS];
    default:
      return t[d].label;
  }
}

export const PAGE_SIZE = 96;

export function historyIndex(
  rows: readonly CombThread[],
  today: number,
  available: readonly CombAccount[] = [],
) {
  const byKey = new Map(rows.map((t) => [t.key, t]));
  const accounts = new Map(rows.map((t) => [t.account.key, t.account.label]));
  for (const a of available) accounts.set(a.key, a.label);
  const accountLabel = machineLabeler(rows.map((t) => [t.account, t.environment] as const));
  const projectLabel = machineLabeler(rows.map((t) => [t.project, t.environment] as const));
  const family = new Map<string, string>();
  const sorted: { thread: CombThread; day: number; search: string }[] = [];
  let min = dayOf(today),
    max = min;
  for (const t of rows) {
    const day = dayOf(t.activityAt);
    min = Math.min(min, day);
    max = Math.max(max, day);
    const search = [
      t.title,
      t.environment.label,
      t.provider.label,
      t.account.label,
      t.project.label,
      t.model.label,
      // Every name a state shows, and the stored one.
      t.archived ? "archived" : `${t.state} ${STATE_LABELS[t.state]} ${stateLabelOf(t)}`,
      t.isSubagent ? "subagent" : "",
    ]
      .join(" ")
      .toLowerCase();
    sorted.push({ thread: t, day, search });
    const path = new Set<string>();
    let root = t;
    while (root.parentKey && !path.has(root.key) && !family.has(root.key)) {
      path.add(root.key);
      const parent = byKey.get(root.parentKey);
      if (!parent) break;
      root = parent;
    }
    const key = family.get(root.key) ?? root.key;
    family.set(t.key, key);
    for (const k of path) family.set(k, key);
  }
  return {
    byKey,
    accounts,
    accountLabel,
    projectLabel,
    family,
    min,
    max,
    sorted: sorted.sort(
      ({ thread: a }, { thread: b }) => b.activityAt - a.activityAt || a.key.localeCompare(b.key),
    ),
  };
}

/** The dates on show, the period before them, and the two ends `Compare` starts from, as days. */
export function historyPeriods(
  { min, max }: { readonly min: number; readonly max: number },
  range: DateRange | null,
  now: number,
) {
  const [from, to] = range ?? [-Infinity, Infinity];
  // Days outside all history stay as picked. Cut to what is there, they would end before they start.
  const inside = from <= max && to >= min;
  const until = inside || to === Infinity ? Math.min(max, to) : to;
  const since = inside ? Math.max(min, from) : from === -Infinity ? until : from;
  const end = Math.max(since, until);
  const previous: DateRange = [since - (end - since + 1), since - 1];
  // Another machine's clock can run ahead, and its newest thread must not move the week.
  const today = dayOf(now);
  const compared: DateRange = range ? [since, end] : [Math.max(min, today - 6), today];
  return { dates: [since, end] as DateRange, previous, compared };
}

export function historyResults(
  index: ReturnType<typeof historyIndex>,
  range: DateRange | null,
  filters: HistoryFilters,
  query: string,
  familyKey: string | null,
) {
  const words = query.toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const facets = new Map(
    dimensions.map((d) => [d, new Map<string, { label: string; count: number }>()]),
  );
  const rules = dimensions.flatMap((d) => {
    const rule = filters[d];
    return rule?.any?.length || rule?.none?.length
      ? [{ d, any: rule.any?.length ? new Set(rule.any) : null, none: new Set(rule.none) }]
      : [];
  });
  const histogram = Array<number>(Math.min(index.max - index.min + 1, 100)).fill(0);
  const matches: CombThread[] = [];
  threads: for (const { thread: t, day, search } of index.sorted) {
    if (familyKey !== null && index.family.get(t.key) !== familyKey) continue;
    for (const word of words) if (!search.includes(word)) continue threads;
    let mismatch: Dimension | null = null;
    for (const { d, any, none } of rules) {
      const value = valuesOf(t, d);
      const passes =
        typeof value === "string"
          ? (!any || any.has(value)) && !none.has(value)
          : (!any || value.some((key) => any.has(key))) && !value.some((key) => none.has(key));
      if (passes) continue;
      if (mismatch) continue threads;
      mismatch = d;
    }
    if (!mismatch) {
      const bucket = Math.floor(
        ((day - index.min) * histogram.length) / (index.max - index.min + 1),
      );
      histogram[bucket] = (histogram[bucket] ?? 0) + 1;
    }
    if (range && (day < range[0] || day > range[1])) continue;
    for (const d of dimensions) {
      if (mismatch && mismatch !== d) continue;
      const options = facets.get(d)!;
      const value = valuesOf(t, d);
      if (typeof value === "string") {
        const option = options.get(value);
        if (option) option.count++;
        else options.set(value, { label: labelOf(index, t, d, value), count: 1 });
      } else
        for (const key of new Set(value)) {
          const option = options.get(key);
          if (option) option.count++;
          else options.set(key, { label: labelOf(index, t, d, key), count: 1 });
        }
    }
    if (!mismatch) matches.push(t);
  }
  // Keep chosen values listed at zero, so they still have a name and can be turned off.
  for (const { d, any, none } of rules) {
    const options = facets.get(d)!;
    const missing = new Set([...(any ?? []), ...none].filter((key) => !options.has(key)));
    for (const { thread: t } of missing.size ? index.sorted : []) {
      const value = valuesOf(t, d);
      for (const key of typeof value === "string" ? [value] : value)
        if (missing.delete(key)) options.set(key, { label: labelOf(index, t, d, key), count: 0 });
      if (!missing.size) break;
    }
    for (const key of missing) options.set(key, { label: "Unavailable", count: 0 });
  }
  return { matches, facets, histogram };
}

// Include missing ancestors for the lines between accounts, without counting them as matches.
export function historyPage(
  index: ReturnType<typeof historyIndex>,
  matches: readonly CombThread[],
  offset: number,
) {
  const page = matches.slice(offset, offset + PAGE_SIZE);
  const contextKeys = new Set<string>();
  const threads = new Map(page.map((t) => [t.key, t]));
  for (const row of page) {
    let key = row.parentKey;
    while (key && !threads.has(key)) {
      const parent = index.byKey.get(key);
      if (!parent) break;
      contextKeys.add(key);
      threads.set(key, parent);
      key = parent.parentKey;
    }
  }
  return { page, contextKeys, threads: [...threads.values()] };
}
