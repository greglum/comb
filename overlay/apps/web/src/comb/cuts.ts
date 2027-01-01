/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { NO_PROJECT_LABEL, STATE_LABELS } from "./labels";
import { parseQuery, QUERY_PREFIXES, searchable, STATE_ALIASES, type ParsedQuery } from "./query";
import { applyLockedOrder, rankFirst, type CombGlobalSearchInput } from "./search/rank";
import {
  PINNED_GROUP_KEY,
  COMB_STATES,
  type CombAccount,
  type CombAttentionReason,
  type CombCounts,
  type CombCut,
  type CombDimension,
  type CombFacet,
  type CombFilter,
  type CombGroup,
  type CombPrSummary,
  type CombSlice,
  type CombSort,
  type CombState,
  type CombThread,
  type FleetPulseAccount,
  type FleetPulseData,
  type FleetPulseProject,
} from "./types";

export { parseQuery, QUERY_PREFIXES, searchable, STATE_ALIASES, type ParsedQuery };

export const QUEUE_GROUPS = [
  "state",
  "project",
  "account",
  "agent",
] as const satisfies ReadonlyArray<CombDimension>;

/** The grouping the quick view key goes to: between urgency and project, and to urgency from others. */
export const nextQuickGroupBy = (current: CombDimension): "state" | "project" =>
  current === "state" ? "project" : "state";

/** The synthetic section on top. Its key names no project, account or other facet. */
export const isPinnedGroup = (group: CombGroup): boolean =>
  group.kind === "pinned" || group.key === PINNED_GROUP_KEY;

export function effectiveCut(cut: CombCut): CombCut {
  if (cut.groupBy[0] === "agent" && !cut.includeSubagents) {
    return { ...cut, includeSubagents: true };
  }
  return cut;
}

const BASE_CUT = {
  filters: [],
  sort: "attention",
  includeSubagents: false,
  includeSettled: false,
} as const;

export const BUILT_IN_CUTS: ReadonlyArray<CombCut> = [
  { ...BASE_CUT, id: "now", name: "Inbox", groupBy: ["state", "project"] },
];

/** Retired presets, kept only so saved state and old addresses still open the view they named. */
const LEGACY_CUTS: ReadonlyArray<CombCut> = [
  { ...BASE_CUT, id: "projects", name: "Projects", groupBy: ["project", "state"] },
  {
    ...BASE_CUT,
    id: "timeline",
    name: "Timeline",
    groupBy: ["recency", "project"],
    sort: "recent",
    includeSettled: true,
  },
  { ...BASE_CUT, id: "models", name: "Models", groupBy: ["model", "project"] },
  { ...BASE_CUT, id: "accounts", name: "Accounts", groupBy: ["account", "model"] },
  {
    ...BASE_CUT,
    id: "agents",
    name: "Agents",
    groupBy: ["agent", "state"],
    includeSubagents: true,
  },
  { ...BASE_CUT, id: "groups", name: "Groups", groupBy: ["group", "state"] },
];

/** Every cut id an address or stored setting can name. */
export const KNOWN_CUTS: ReadonlyArray<CombCut> = [...BUILT_IN_CUTS, ...LEGACY_CUTS];

const HOUR_MS = 3_600_000;

// Not empty, because the address drops empty values. Git forbids "~" in branch names.
const NONE_KEY = "~none";
/** Saved views hold `NONE_KEY` for no tag. T3 trims tags, so none has the key a tag of that name gets. */
const tagKey = (tag: string) => (tag === NONE_KEY ? " " + tag : tag);

const RECENCY_FACETS = {
  hour: { key: "hour", label: "Last hour" },
  today: { key: "today", label: "Today" },
  yesterday: { key: "yesterday", label: "Yesterday" },
  week: { key: "week", label: "Past 7 days" },
  month: { key: "month", label: "Past 30 days" },
  older: { key: "older", label: "Older" },
} as const;
const RECENCY_ORDER: ReadonlyArray<string> = Object.keys(RECENCY_FACETS);

export const STATE_ORDER = Object.fromEntries(
  COMB_STATES.map((state, index) => [state, index]),
) as Record<CombState, number>;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export const compareKeys = (a: { readonly key: string }, b: { readonly key: string }) =>
  a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

export interface CombFacetContext {
  /** Epoch ms. */
  readonly now: number;
  /** Titles by thread key, including threads the cut leaves out. */
  readonly titles: ReadonlyMap<string, string>;
  /** Root keys of the families with more than one thread that the cut can show. */
  readonly families: ReadonlySet<string>;
}

const isChild = (thread: CombThread) => thread.parentKey !== null || thread.rootKey !== thread.key;

export const isIncluded = (thread: CombThread, cut: CombCut) =>
  (cut.includeSettled || thread.state !== "settled") && (cut.includeSubagents || !isChild(thread));

/**
 * What `facetsOf` needs for a cut. Families ignore the filters and the search, so searching for
 * a root's title does not break up its family.
 */
export function combFacetContext(input: {
  readonly threads: ReadonlyArray<CombThread>;
  readonly cut: CombCut;
  readonly now: number;
}): CombFacetContext {
  const cut = effectiveCut(input.cut);
  const titles = new Map<string, string>();
  const sizes = new Map<string, number>();
  for (const thread of input.threads) {
    titles.set(thread.key, thread.title);
    if (isIncluded(thread, cut)) {
      sizes.set(thread.rootKey, (sizes.get(thread.rootKey) ?? 0) + 1);
    }
  }
  const families = new Set([...sizes].filter(([, size]) => size > 1).map(([key]) => key));
  return { now: input.now, titles, families };
}

function startOfDay(now: number, daysAgo: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo).getTime();
}

function recencyFacet(activityAt: number, now: number): CombFacet {
  const todayStart = startOfDay(now, 0);
  if (now - activityAt < HOUR_MS && activityAt >= todayStart) return RECENCY_FACETS.hour;
  if (activityAt >= todayStart) return RECENCY_FACETS.today;
  if (activityAt >= startOfDay(now, 1)) return RECENCY_FACETS.yesterday;
  // Today is one of the 7 and of the 30 days.
  if (activityAt >= startOfDay(now, 6)) return RECENCY_FACETS.week;
  if (activityAt >= startOfDay(now, 29)) return RECENCY_FACETS.month;
  return RECENCY_FACETS.older;
}

/** The groups a thread belongs to in one dimension, at least one. */
export function facetsOf(
  thread: CombThread,
  dimension: CombDimension,
  context: CombFacetContext,
): ReadonlyArray<CombFacet> {
  switch (dimension) {
    case "state":
      return [{ key: thread.state, label: STATE_LABELS[thread.state] }];
    case "project":
    case "provider":
    case "account":
    case "model":
    case "environment":
      return [thread[dimension]];
    case "agent":
      if (!context.families.has(thread.rootKey)) return [{ key: NONE_KEY, label: "On their own" }];
      return [
        { key: thread.rootKey, label: context.titles.get(thread.rootKey) ?? "Earlier thread" },
      ];
    case "group":
      return [thread.group ?? { key: NONE_KEY, label: "Not in a group" }];
    case "tag":
      if (thread.tags.length === 0) return [{ key: NONE_KEY, label: "No tag" }];
      return [...new Set(thread.tags)].map((tag) => ({ key: tagKey(tag), label: tag }));
    case "branch":
      return [
        thread.branch === null
          ? { key: NONE_KEY, label: "No branch" }
          : { key: thread.branch, label: thread.branch },
      ];
    case "pr":
      return [
        thread.pullRequests > 0 ? { key: "yes", label: "Has PR" } : { key: "no", label: "No PR" },
      ];
    case "recency":
      return [recencyFacet(thread.activityAt, context.now)];
  }
}

function countStates(threads: ReadonlyArray<CombThread>): CombCounts {
  const counts = {
    needsYou: 0,
    failed: 0,
    unread: 0,
    working: 0,
    quiet: 0,
    snoozed: 0,
    settled: 0,
  };
  // A read thread that is held in place no longer counts as one to read.
  for (const thread of threads) counts[shownState(thread)] += 1;
  return counts;
}

/** What a thread's mark says. One held by `holdRead` no longer looks unread. */
export const shownState = (thread: CombThread): CombState =>
  thread.state === "unread" && !thread.unread ? "quiet" : thread.state;

function compareThreads(sort: CombSort) {
  return (a: CombThread, b: CombThread): number => {
    switch (sort) {
      case "attention":
        return (
          STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
          Number(b.pinned) - Number(a.pinned) ||
          // A run that starts again by itself must not move rows under the pointer.
          (a.state === "working" ? b.askedAt - a.askedAt : b.activityAt - a.activityAt) ||
          compareKeys(a, b)
        );
      case "recent":
        return b.activityAt - a.activityAt || compareKeys(a, b);
      case "oldest":
        return a.activityAt - b.activityAt || compareKeys(a, b);
      case "title":
        return collator.compare(a.title, b.title) || compareKeys(a, b);
    }
  };
}

/** The order the user gave the pins, then urgency. An explicit sort outranks that order. */
function comparePinned(sort: CombSort) {
  const compare = compareThreads(sort);
  if (sort !== "attention") return compare;
  return (a: CombThread, b: CombThread): number => {
    const aRank = a.pinRank ?? Infinity;
    const bRank = b.pinRank ?? Infinity;
    return aRank === bRank ? compare(a, b) : aRank < bRank ? -1 : 1;
  };
}

const isCatchAll = (group: CombGroup) =>
  group.key === NONE_KEY ||
  (group.dimension === "project" && group.sample.project.label === NO_PROJECT_LABEL);

/**
 * Reads the first thread, which is the most urgent one when threads are sorted by attention. Work
 * that starts or stops changes nothing for the user, so it does not move the group.
 */
const urgency = ({ sample }: CombGroup) => Math.min(STATE_ORDER[sample.state], STATE_ORDER.working);

function compareGroups(dimension: CombDimension, sort: CombSort) {
  return (a: CombGroup, b: CombGroup): number => {
    if (dimension === "state") {
      return STATE_ORDER[a.sample.state] - STATE_ORDER[b.sample.state];
    }
    if (dimension === "recency") {
      return RECENCY_ORDER.indexOf(a.key) - RECENCY_ORDER.indexOf(b.key);
    }
    const catchAll = Number(isCatchAll(a)) - Number(isCatchAll(b));
    if (catchAll !== 0) return catchAll;
    switch (sort) {
      case "attention":
        return urgency(a) - urgency(b) || b.askedAt - a.askedAt || compareKeys(a, b);
      case "recent":
        return b.activityAt - a.activityAt || compareKeys(a, b);
      case "oldest":
        return a.activityAt - b.activityAt || compareKeys(a, b);
      case "title":
        return collator.compare(a.label, b.label) || compareKeys(a, b);
    }
  };
}

const newest = (threads: ReadonlyArray<CombThread>, time: "activityAt" | "askedAt") =>
  threads.reduce((latest, thread) => Math.max(latest, thread[time]), 0);

/** Names the machine on every label that two items share. */
function bucketByKey<T extends { readonly label: string }>(
  items: ReadonlyArray<readonly [string, T]>,
  environmentOf: (item: T) => CombFacet,
): ReadonlyArray<readonly [string, T]> {
  const labelUses = new Map<string, number>();
  for (const [, item] of items) labelUses.set(item.label, (labelUses.get(item.label) ?? 0) + 1);
  return items.map(([key, item]) => {
    const shared = (labelUses.get(item.label) ?? 0) > 1;
    const label = shared ? `${item.label} · ${environmentOf(item).label}` : item.label;
    return [key, { ...item, label }] as const;
  });
}

/** `threads` must be sorted already; each group keeps their order. */
function groupThreads(
  threads: ReadonlyArray<CombThread>,
  dimension: CombDimension,
  sort: CombSort,
  context: CombFacetContext,
): ReadonlyArray<CombGroup> {
  const members = new Map<string, { label: string; sample: CombThread; threads: CombThread[] }>();
  for (const thread of threads) {
    for (const facet of facetsOf(thread, dimension, context)) {
      const group = members.get(facet.key);
      if (group) group.threads.push(thread);
      else members.set(facet.key, { label: facet.label, sample: thread, threads: [thread] });
    }
  }
  return bucketByKey([...members], (group) => group.sample.environment)
    .map(([key, group]): CombGroup => {
      return {
        key,
        label: group.label,
        dimension,
        threads: group.threads,
        counts: countStates(group.threads),
        activityAt: newest(group.threads, "activityAt"),
        askedAt: newest(group.threads, "askedAt"),
        sample: group.sample,
      };
    })
    .sort(compareGroups(dimension, sort));
}

/** A snoozed or settled pin was put away, so it stays with the others of its kind. */
const standsPinned = (thread: CombThread) =>
  thread.pinned && thread.state !== "snoozed" && thread.state !== "settled";

/** Null without a pinned thread. */
function pinnedGroup(
  threads: ReadonlyArray<CombThread>,
  dimension: CombDimension,
  sort: CombSort,
): CombGroup | null {
  const pinned = threads.filter(standsPinned).sort(comparePinned(sort));
  const sample = pinned[0];
  if (sample === undefined) return null;
  return {
    kind: "pinned",
    key: PINNED_GROUP_KEY,
    label: "Pinned",
    dimension,
    threads: pinned,
    counts: countStates(pinned),
    activityAt: newest(pinned, "activityAt"),
    askedAt: newest(pinned, "askedAt"),
    sample,
  };
}

function matchesQueryTokens(
  thread: CombThread,
  tokens: ReadonlyMap<CombDimension, ReadonlyArray<string>>,
  context: CombFacetContext,
): boolean {
  for (const [dimension, values] of tokens) {
    if (dimension === "state") continue;
    if (dimension === "pr") {
      const wanted = values
        .map((v) => v.toLowerCase())
        .filter((v): v is "yes" | "no" => v === "yes" || v === "no");
      if (wanted.length === 0) continue;
      if (
        !wanted.some((v) => (v === "yes" ? thread.pullRequests > 0 : thread.pullRequests === 0))
      ) {
        return false;
      }
      continue;
    }
    if (dimension === "recency") {
      const needles = values.map(searchable).filter(Boolean);
      if (needles.length === 0 || needles.some(asksForAnyAge)) continue;
      const matchedKeys = new Set<string>();
      for (const needle of needles) {
        for (const span of COMB_SPANS) {
          if (span.keys.length === 0) continue;
          if (searchable(span.label).includes(needle) || searchable(span.key).includes(needle)) {
            for (const key of span.keys) matchedKeys.add(key);
          }
        }
      }
      if (!facetsOf(thread, "recency", context).some((facet) => matchedKeys.has(facet.key))) {
        return false;
      }
      continue;
    }
    const needles = values.map(searchable).filter(Boolean);
    if (needles.length === 0) continue;
    const facets = facetsOf(thread, dimension, context);
    const matched = needles.some((needle) =>
      facets.some(
        (facet) =>
          searchable(facet.label).includes(needle) || searchable(facet.key).includes(needle),
      ),
    );
    if (!matched) return false;
  }
  return true;
}

function matchesWords(thread: CombThread, words: ReadonlyArray<string>): boolean {
  if (words.length === 0) return true;
  const text = searchable(
    [
      thread.title,
      thread.project.label,
      thread.provider.label,
      thread.account.label,
      thread.model.label,
      thread.group?.label ?? "",
      thread.branch ?? "",
      ...thread.tags,
    ].join("\n"),
  );
  return words.every((word) => text.includes(word));
}

const normalizeState = (value: string) => searchable(value).replace(/[\s_-]+/gu, "");

/**
 * The states `state:` tokens ask for, matching a whole name first and then the start of one.
 * Null when there are none. A value that names no state asks for none, so it matches nothing.
 */
export function queriedStates(values: ReadonlyArray<string>): ReadonlySet<CombState> | null {
  const needles = values.map(normalizeState).filter(Boolean);
  if (needles.length === 0) return null;
  const wanted = new Set<CombState>();
  for (const needle of needles) {
    const exact = STATE_ALIASES.get(needle);
    if (exact !== undefined) {
      wanted.add(exact);
      continue;
    }
    for (const [alias, state] of STATE_ALIASES) {
      if (alias.startsWith(needle)) wanted.add(state);
    }
  }
  return wanted;
}

interface SliceViewInput {
  readonly threads: ReadonlyArray<CombThread>;
  readonly cut: CombCut;
  readonly state: CombState | null;
  readonly query: string;
  readonly now: number;
}

function prepareSlice(input: SliceViewInput, forceSettled: boolean) {
  const cut = effectiveCut(input.cut);
  const parsed = parseQuery(input.query);
  // A picked state outranks `state:` tokens.
  const wantedStates =
    input.state === null ? queriedStates(parsed.tokens.get("state") ?? []) : null;
  const asksForSettled = input.state === "settled" || wantedStates?.has("settled") === true;
  const included =
    (asksForSettled || forceSettled) && !cut.includeSettled
      ? { ...cut, includeSettled: true }
      : cut;
  const context = combFacetContext({ ...input, cut: included });
  const filters = cut.filters
    .filter((filter) => filter.keys.length > 0)
    .map((filter) => ({ dimension: filter.dimension, keys: new Set(filter.keys) }));
  const matchesNonWord = (thread: CombThread) =>
    isIncluded(thread, included) &&
    filters.every(({ dimension, keys }) =>
      facetsOf(thread, dimension, context).some((facet) => keys.has(facet.key)),
    ) &&
    matchesQueryTokens(thread, parsed.tokens, context);
  const matchesState = (thread: CombThread) =>
    input.state !== null
      ? thread.state === input.state
      : wantedStates === null || wantedStates.has(thread.state);
  return { cut, parsed, context, matchesNonWord, matchesState };
}

/** Keys that pass the view's non-word filters during global search, so lead ranking skips hidden hits. */
export function visibleSearchCandidateKeys(input: SliceViewInput): ReadonlySet<string> {
  const { matchesNonWord, matchesState } = prepareSlice(input, true);
  return new Set(
    input.threads
      .filter((thread) => matchesNonWord(thread) && matchesState(thread))
      .map(({ key }) => key),
  );
}

/** Does not depend on the open thread, so moving through rows reuses it. */
export function sliceComb(
  input: SliceViewInput & {
    /** Set while free text is searched: the list is then flat, by relevance, with settled threads. */
    readonly globalSearch?: CombGlobalSearchInput | undefined;
  },
): CombSlice {
  const { globalSearch } = input;
  const { cut, parsed, context, matchesNonWord, matchesState } = prepareSlice(
    input,
    globalSearch !== undefined,
  );
  const words = parsed.words.map(searchable).filter(Boolean);
  const passed = input.threads
    .filter(
      (thread) =>
        matchesNonWord(thread) &&
        (globalSearch?.matchedKeys.has(thread.key) === true || matchesWords(thread, words)),
    )
    .sort(compareThreads(cut.sort));
  const threads = passed.filter(matchesState);
  if (globalSearch !== undefined) {
    const { rankedKeys, matchedKeys: _, lockedOrder = null, ...search } = globalSearch;
    const free = rankFirst(threads, rankedKeys);
    const ranked =
      lockedOrder === null
        ? free
        : rankFirst(
            free,
            applyLockedOrder(
              free.map(({ key }) => key),
              lockedOrder,
            ),
          );
    return {
      cut,
      query: input.query,
      threads: ranked,
      counts: countStates(passed),
      groups: [],
      search,
    };
  }
  const dimension = cut.groupBy[0];
  const pinned = pinnedGroup(threads, dimension, cut.sort);
  const rest = pinned === null ? threads : threads.filter((thread) => !standsPinned(thread));
  const ordinary = groupThreads(rest, dimension, cut.sort, context);
  return {
    cut,
    query: input.query,
    threads,
    counts: countStates(passed),
    groups: pinned === null ? ordinary : [pinned, ...ordinary],
  };
}

/** Starts from `seeds`, so an account without a thread is listed too. */
function accountBuckets(
  threads: ReadonlyArray<CombThread>,
  seeds: ReadonlyArray<CombAccount>,
): ReadonlyArray<readonly [string, CombAccount & { readonly threads: CombThread[] }]> {
  const buckets = new Map<string, CombAccount & { readonly threads: CombThread[] }>(
    seeds.map((account) => [account.key, { ...account, threads: [] }]),
  );
  for (const thread of threads) {
    const bucket = buckets.get(thread.account.key);
    if (bucket) bucket.threads.push(thread);
    else {
      buckets.set(thread.account.key, {
        ...thread.account,
        provider: thread.provider,
        environment: thread.environment,
        threads: [thread],
      });
    }
  }
  return bucketByKey([...buckets], (account) => account.environment);
}

const ASK_LABELS: Partial<Record<CombAttentionReason, string>> = {
  approval: "Approval",
  question: "Question",
  action: "Action",
  request: "Request",
};

function projectSubtitle(urgent: CombThread | undefined): string | null {
  if (urgent === undefined) return null;
  const reason = urgent.attentionReason;
  const label =
    shownState(urgent) === "needsYou"
      ? ((reason && ASK_LABELS[reason]) ?? "Needs you")
      : stateLabelOf(urgent);
  return `${label} · ${urgent.title}`;
}

/** `urgent` lists the needs-you and blocked threads, most urgent first. */
function projectLoads(
  threads: ReadonlyArray<CombThread>,
  urgent: ReadonlyArray<CombThread>,
): ReadonlyArray<FleetPulseProject> {
  const mostUrgent = new Map<string, CombThread>();
  for (const thread of urgent) {
    if (!mostUrgent.has(thread.project.key)) mostUrgent.set(thread.project.key, thread);
  }
  const buckets = new Map<string, { label: string; environment: CombFacet; own: CombThread[] }>();
  for (const thread of threads) {
    const { key, label } = thread.project;
    const bucket = buckets.get(key);
    if (bucket) bucket.own.push(thread);
    else buckets.set(key, { label, environment: thread.environment, own: [thread] });
  }
  return bucketByKey([...buckets], (bucket) => bucket.environment)
    .map(([key, { label, own }]) => {
      const counts = countStates(own);
      const { needsYou, failed, unread, working, quiet } = counts;
      const total = needsYou + failed + unread + working + quiet;
      const subtitle = projectSubtitle(mostUrgent.get(key));
      return { key, label, total, subtitle, needsYou, failed, unread, working, quiet };
    })
    .filter(({ total }) => total > 0)
    .sort(
      (a, b) =>
        b.needsYou + b.failed - (a.needsYou + a.failed) ||
        b.total - a.total ||
        collator.compare(a.label, b.label) ||
        compareKeys(a, b),
    );
}

export const isLimitStopped = (thread: CombThread) =>
  thread.limitStopped === true || thread.limitResetAt !== null;

/** One thread's state. A stopped one says why, where counts and filters only say "Blocked". */
export const stateLabelOf = (thread: CombThread, state: CombState = thread.state) => {
  if (state !== "failed") return STATE_LABELS[state];
  return isLimitStopped(thread) ? "Limit" : "Failed";
};

/** Settling turns off the server's auto-resume at reset, so a limit-stopped thread offers no Settle. */
export const canToggleSettled = (thread: CombThread) =>
  thread.state === "settled" || !isLimitStopped(thread);

/** The one state a badge can show, chosen like the app's own thread badge. */
export function prBadgeState({ open, draft, merged, total }: CombPrSummary) {
  if (draft === total) return "draft";
  if (open > 0) return "open";
  return merged === total ? "merged" : "closed";
}

/** "1 open pull request", or "2 pull requests (1 open, 1 merged)" for a mix. */
export function prSummaryLabel({ open, draft, merged, closed, total }: CombPrSummary): string {
  const parts = [
    [open - draft, "open"],
    [draft, "draft"],
    [merged, "merged"],
    [closed, "closed"],
  ] as const;
  const present = parts.filter(([count]) => count > 0);
  const noun = total === 1 ? "pull request" : "pull requests";
  return present.length === 1
    ? `${total} ${present[0]![1]} ${noun}`
    : `${total} ${noun} (${present.map(([count, state]) => `${count} ${state}`).join(", ")})`;
}

/**
 * `available` lists accounts that may have no thread. A scoped view adds only the ones its account
 * filter names, so an idle account that was just picked stays there to be unpicked.
 */
export function buildFleetPulse(
  slice: CombSlice,
  scoped: boolean,
  available: ReadonlyArray<CombAccount> = [],
): FleetPulseData {
  const picked = slice.cut.filters
    .filter((filter) => filter.dimension === "account")
    .flatMap((filter) => filter.keys);
  const seeds = scoped ? available.filter((account) => picked.includes(account.key)) : available;
  const unsettled = slice.threads.filter((thread) => shownState(thread) !== "settled");
  const needsYou = unsettled
    .filter((thread) => shownState(thread) === "needsYou")
    .toSorted((a, b) => b.activityAt - a.activityAt || compareKeys(a, b));
  const blocked = unsettled
    .filter((thread) => shownState(thread) === "failed")
    .toSorted((a, b) => {
      const aLimited = isLimitStopped(a) ? 0 : 1;
      const bLimited = isLimitStopped(b) ? 0 : 1;
      return aLimited - bLimited || b.activityAt - a.activityAt || compareKeys(a, b);
    });

  const accounts: ReadonlyArray<FleetPulseAccount> = accountBuckets(unsettled, seeds)
    .map(([key, bucket]) => {
      const counts = countStates(bucket.threads);
      const stoppedThreads = bucket.threads.filter(
        (thread) => shownState(thread) === "failed" && isLimitStopped(thread),
      );
      let nextLimitResetAt: string | null = null;
      let earliestMs = Number.POSITIVE_INFINITY;
      for (const thread of stoppedThreads) {
        if (thread.limitResetAt === null) continue;
        const ms = Date.parse(thread.limitResetAt);
        if (!Number.isNaN(ms) && ms < earliestMs) {
          earliestMs = ms;
          nextLimitResetAt = thread.limitResetAt;
        }
      }
      return {
        key,
        label: bucket.label,
        provider: bucket.provider,
        environment: bucket.environment,
        counts,
        working: counts.working,
        limitStopped: stoppedThreads.length,
        nextLimitResetAt,
        actionable: counts.needsYou + counts.failed + counts.unread,
      };
    })
    .sort((a, b) => {
      const aLimited = a.limitStopped > 0 ? 1 : 0;
      const bLimited = b.limitStopped > 0 ? 1 : 0;
      const aActive = a.working > 0 || a.actionable > 0 ? 1 : 0;
      const bActive = b.working > 0 || b.actionable > 0 ? 1 : 0;
      return (
        bLimited - aLimited ||
        bActive - aActive ||
        b.working - a.working ||
        b.actionable - a.actionable ||
        a.label.localeCompare(b.label) ||
        compareKeys(a, b)
      );
    });

  return {
    needsYou,
    blocked,
    accounts,
    projects: projectLoads(unsettled, [...needsYou, ...blocked]),
    scoped,
    totalUnsettled: unsettled.length,
  };
}

/** How far back a list looks. Each one is a filter on the age groups it covers. */
export const COMB_SPANS = [
  { key: "any", label: "Any time", keys: [] },
  { key: "hour", label: "Last hour", keys: ["hour"] },
  { key: "today", label: "Today", keys: ["hour", "today"] },
  { key: "yesterday", label: "Yesterday", keys: ["yesterday"] },
  { key: "week", label: "Past 7 days", keys: ["hour", "today", "yesterday", "week"] },
  { key: "month", label: "Past 30 days", keys: ["hour", "today", "yesterday", "week", "month"] },
  { key: "older", label: "Older", keys: ["older"] },
] as const satisfies ReadonlyArray<{
  readonly key: string;
  readonly label: string;
  readonly keys: ReadonlyArray<string>;
}>;

/** Only the whole name, since "a" and "y" also start or end other spans while they are typed. */
const asksForAnyAge = (needle: string) =>
  COMB_SPANS.some(
    (span) =>
      span.keys.length === 0 &&
      (searchable(span.key) === needle || searchable(span.label) === needle),
  );

const isSpanFilter = ({ dimension }: CombFilter) => dimension === "recency";

/** Null for a mix of ages that no span has, which only an older saved cut can hold. */
export function spanOfKeys(keys: ReadonlyArray<string>): string | null {
  const keySet = new Set(keys);
  return (
    COMB_SPANS.find(
      (span) => span.keys.length === keySet.size && span.keys.every((key) => keySet.has(key)),
    )?.label ?? null
  );
}

/** Null for a mix of ages that no span has, which only an older saved cut can hold. */
export function spanOf(cut: CombCut): string | null {
  return spanOfKeys(cut.filters.filter(isSpanFilter).flatMap((filter) => filter.keys));
}

export function withSpan(cut: CombCut, label: string | null): ReadonlyArray<CombFilter> {
  const keys = COMB_SPANS.find((span) => span.label === label)?.keys ?? [];
  const others = cut.filters.filter((filter) => !isSpanFilter(filter));
  return keys.length === 0 ? others : [...others, { dimension: "recency", keys }];
}

/**
 * Reading a thread changes its state, which would pull it out of the list being worked through.
 * These stay where they were until the list changes; `unread` still says they were read.
 */
export function holdRead(
  threads: ReadonlyArray<CombThread>,
  held: ReadonlySet<string>,
): ReadonlyArray<CombThread> {
  if (held.size === 0) return threads;
  return threads.map((thread) =>
    thread.state === "quiet" && held.has(thread.key) ? { ...thread, state: "unread" } : thread,
  );
}
