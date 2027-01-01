import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";

/** What a thread wants from the user, most urgent first. Every thread is in exactly one. */
export const COMB_STATES = [
  "needsYou",
  "failed",
  "unread",
  "working",
  "quiet",
  "snoozed",
  "settled",
] as const;
export type CombState = (typeof COMB_STATES)[number];
/** The states that call for the user or are going on now, which the title bar counts. */
export const LIVE_STATES = ["needsYou", "failed", "unread", "working"] as const;
export type LiveState = (typeof LIVE_STATES)[number];
/** The live states and the idle rest, which the home charts break the queue down into. */
export const PULSE_STATES = [...LIVE_STATES, "quiet"] as const;
export type PulseState = (typeof PULSE_STATES)[number];

export const COMB_DIMENSIONS = [
  "state",
  "project",
  "provider",
  "account",
  "model",
  "agent",
  "group",
  "tag",
  "branch",
  "pr",
  "environment",
  "recency",
] as const;
export type CombDimension = (typeof COMB_DIMENSIONS)[number];

export const COMB_SORTS = ["attention", "recent", "oldest", "title"] as const;
export type CombSort = (typeof COMB_SORTS)[number];

/** One dimension's value on a thread. `key` is stable across renames, `label` is what people read. */
export interface CombFacet {
  readonly key: string;
  readonly label: string;
}

/** One signed-in provider instance on one machine. `key` matches `CombThread.account`. */
export interface CombAccount extends CombFacet {
  /** Matches `CombThread.provider`. */
  readonly provider: CombFacet;
  readonly environment: CombFacet;
  /** The provider instance on that machine; ids repeat across machines. */
  readonly instanceId?: string;
}

/** Visible linked pull requests by state. A link not synced yet counts as open. */
export type CombPrChecksState = "passing" | "failing" | "pending";

export interface CombPrSummary {
  /** Drafts included. */
  readonly open: number;
  readonly draft: number;
  readonly merged: number;
  readonly closed: number;
  readonly total: number;
  /** Aggregated CI checks over visible open PRs: failing > pending > passing; null when unknown. */
  readonly checks?: CombPrChecksState | null;
}

/** Typed reason behind a `needsYou` or `failed` thread, so row glyphs never parse text. */
export type CombAttentionReason =
  | "approval"
  | "question"
  | "action"
  | "request"
  | "limit"
  | "error";

/** Calm, theme-adaptive cool hue slots for multi-machine icons. Slot 0 is local (neutral). */
export type CombMachineColorSlot = 0 | 1 | 2 | 3 | 4 | 5;

/** One machine in the environment catalog, with stable identity and icon metadata. */
export interface CombMachine extends CombFacet {
  readonly kind: EnvironmentMachineKind;
  readonly isLocal: boolean;
  readonly colorSlot: CombMachineColorSlot;
}

/** Reserved group key for the synthetic top Pinned section. */
export const PINNED_GROUP_KEY = "~pinned";

/** One thread, flattened to what Comb groups, sorts and draws. Times are epoch ms. */
export interface CombThread {
  /** `scopedThreadKey(ref)`. */
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly state: CombState;
  /** Has news since the last visit. A failed or blocked thread can have it too, unlike `state`. */
  readonly unread: boolean;
  readonly project: CombFacet;
  /** GitHub `owner/name` from the project's verified repository identity; never guessed. */
  readonly repo: string | null;
  readonly environment: CombFacet;
  /** The provider product, such as Codex. `key` is the driver kind. */
  readonly provider: CombFacet;
  /** One signed-in instance of a provider, which is what usage limits belong to. */
  readonly account: CombFacet;
  readonly model: CombFacet;
  readonly group: CombFacet | null;
  readonly branch: string | null;
  readonly tags: ReadonlyArray<string>;
  /** Set on a subagent, side chat or workflow step: the thread it works for. */
  readonly parentKey: string | null;
  /** The thread at the top of this family; its own key when it has no parent. */
  readonly rootKey: string;
  /** A subagent or a task from another machine, and not a side chat or workflow step. */
  readonly isSubagent?: boolean;
  readonly runningSubagents: number;
  readonly pullRequests: number;
  readonly openPullRequests?: number;
  readonly prSummary?: CombPrSummary;
  /** Lowercase `owner/repo#number` of every visible github.com pull request link. */
  readonly githubPrKeys: readonly string[];
  /** Lowercase `owner/repo#number` of every linked github.com issue. */
  readonly githubIssueKeys: readonly string[];
  readonly pinned: boolean;
  /** Native pin order rank derived from `sortPinnedThreadsByOrderKey`; lower appears first. */
  readonly pinRank?: number | null;
  readonly createdAt?: number;
  readonly waitingSince?: number;
  /** The last message or run, whichever is later. */
  readonly activityAt: number;
  readonly archived?: boolean;
  /** The user's own last message, or the start. Agents do not move it. */
  readonly askedAt: number;
  /** When the open run started; null while nothing runs. */
  readonly workingSince: number | null;
  readonly snoozedUntil: number | null;
  /** ISO timestamp when a usage/rate limit resets; null unless limit-stopped with a known reset time. */
  readonly limitResetAt: string | null;
  /**
   * Its last run ended on a usage limit, even while it is snoozed or the reset time is unknown.
   * Settling it would cancel an armed auto-resume.
   */
  readonly limitStopped?: boolean;
  /** Typed reason behind `note`, when known. */
  readonly attentionReason?: CombAttentionReason | null;
  /** Why it stopped, in a few words. Null unless it needs the user or failed. */
  readonly note: string | null;
}

export interface CombFilter {
  readonly dimension: CombDimension;
  /** A thread passes when it has any of these facet keys. */
  readonly keys: ReadonlyArray<string>;
}

/** A way to slice the threads: what they are grouped by, and what is left out. */
export interface CombCut {
  readonly id: string;
  readonly name: string;
  /** The first groups the outline. The second is kept for cuts saved by older versions. */
  readonly groupBy: readonly [CombDimension] | readonly [CombDimension, CombDimension];
  readonly filters: ReadonlyArray<CombFilter>;
  readonly sort: CombSort;
  /** Subagents, side chats and workflow steps, which thread lists leave out. */
  readonly includeSubagents: boolean;
  readonly includeSettled: boolean;
}

export type CombCounts = Readonly<Record<CombState, number>>;
export type PulseCounts = Readonly<Record<PulseState, number>>;

export type CombGroupKind = "ordinary" | "pinned";

export interface CombGroup {
  readonly key: string;
  readonly label: string;
  readonly dimension: CombDimension;
  /** Synthetic sections such as `pinned` reject facet filters, group `+`, and bulk settle. */
  readonly kind?: CombGroupKind;
  /** Sorted by the cut's sort. */
  readonly threads: ReadonlyArray<CombThread>;
  readonly counts: CombCounts;
  /** Newest `activityAt` in the group. */
  readonly activityAt: number;
  /** Newest `askedAt` in the group. */
  readonly askedAt: number;
  /** A thread that stands for the group, so a row can draw its project or provider icon. */
  readonly sample: CombThread;
}

/** Where the user is: the status picked in the title bar, and the open thread. */
export interface CombSpot {
  readonly state: LiveState | null;
  /** A key that is gone is not an error; the detail then shows the overview. */
  readonly thread: string | null;
}

/** A matched message excerpt attached to a message-only global search hit. */
export interface CombSearchSnippet {
  readonly source: "user" | "assistant";
  readonly snippet: string;
  readonly query: string;
  readonly messageId?: string;
  readonly quality?: number;
}

/** Active free-text global search metadata carried on `CombSlice`. */
export interface CombSearchResult {
  /** Free-text portion of the query (facets removed, raw quotes preserved). */
  readonly freeText: string;
  /** The query string that produced `snippets` (for highlighting and Find). */
  readonly matchedQuery: string;
  /** Message-only hits keyed by Comb thread key (`environmentId:threadId`). */
  readonly snippets: ReadonlyMap<string, CombSearchSnippet>;
  readonly isPending: boolean;
  readonly failed: boolean;
  /** True when a queried machine hit the 50-match cap while client-only facets apply. */
  readonly possiblyTruncated: boolean;
  /** Locks result order once the user moves the result cursor so late machines do not jump rows. */
  readonly lockOrder?: () => void;
}

/** What a cut, the search and the picked status let through. */
export interface CombSlice {
  readonly cut: CombCut;
  /** The search it was made for. The typed one can be ahead. */
  readonly query: string;
  readonly threads: ReadonlyArray<CombThread>;
  /** By state, before the picked status narrows them, so every count is what pressing it shows. */
  readonly counts: CombCounts;
  readonly groups: ReadonlyArray<CombGroup>;
  /** Present when free-text global search is active; `threads` is relevance-ranked and `groups` is empty. */
  readonly search?: CombSearchResult;
}

export interface FleetPulseAccount extends CombAccount {
  readonly counts: CombCounts;
  readonly working: number;
  readonly limitStopped: number;
  readonly nextLimitResetAt: string | null;
  readonly actionable: number;
}

export interface FleetPulseProject extends CombFacet, PulseCounts {
  /** The sum of its `PulseCounts`, so snoozed threads are left out. */
  readonly total: number;
  /** Names its most urgent thread. Null while none needs the user or is blocked. */
  readonly subtitle: string | null;
}

export interface FleetPulseData {
  /** Human decisions: approvals, questions, and actionable escalations (`state === "needsYou"`). */
  readonly needsYou: ReadonlyArray<CombThread>;
  /** Limit-stopped threads first, followed by other failed runs (`state === "failed"`). */
  readonly blocked: ReadonlyArray<CombThread>;
  readonly accounts: ReadonlyArray<FleetPulseAccount>;
  /** Most needs-you and blocked threads first, then the most threads. */
  readonly projects: ReadonlyArray<FleetPulseProject>;
  readonly scoped: boolean;
  readonly totalUnsettled: number;
}
