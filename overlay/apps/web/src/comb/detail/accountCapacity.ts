import type {
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  collectLimitPools,
  displayLimitWindows,
  exhaustedUsageWindow,
  planUsageWindows,
  remainingPercent,
  sortUsageWindows,
  usageLimitDisplayPercent,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";

import {
  nextPoolReset,
  resolveThreadDetailsLimits,
  type ThreadDetailsLimits,
} from "../../components/chat/ThreadDetailsUsage.logic";

export type CapacityTone = "normal" | "warning" | "error";

/** Text color for each capacity tone. */
export const CAPACITY_TONE: Readonly<Record<CapacityTone, string>> = {
  normal: "text-(--comb-capacity-ink)",
  warning: "text-(--comb-attention-ink)",
  error: "text-foreground font-semibold",
};

/** Fill of a capacity bar for each tone. `success` itself is too faint on the track in light themes. */
export const CAPACITY_FILL: Readonly<Record<CapacityTone, string>> = {
  normal: "bg-success-foreground",
  warning: "bg-(--comb-attention-ink)",
  error: "bg-foreground",
};

/** The one window that limits an account or model now, already worded for a compact row. */
export interface AccountCapacity {
  /** "18% left" or "82% used". */
  readonly label: string;
  /** "3h 5m" until the tightest window resets; null when unknown. */
  readonly resetsIn: string | null;
  readonly resetAt?: number | null;
  readonly tone: CapacityTone;
  /** What is left, 0 to 100, even when `label` words what is used. Null when not a number. */
  readonly remainingPct: number | null;
  /** Every live window of the account, one per line, for a tooltip. */
  readonly detail: string;
}

/** Live capacity of one model, or of the whole account for a null model. Null without a reading. */
export type ModelCapacityOf = (
  instanceId: string,
  modelSlug: string | null,
) => AccountCapacity | null;

interface Reading {
  readonly id: string;
  readonly label: string;
  readonly remaining: number;
  readonly resetAt: number | null;
}

const percentLabel = (remaining: number, showUsed: boolean) =>
  `${usageLimitDisplayPercent(remaining, showUsed)}% ${showUsed ? "used" : "left"}`;

const clampPercent = (value: number) =>
  Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;

function toneOf(remaining: number): CapacityTone {
  if (remaining <= 10) return "error";
  if (remaining <= 20) return "warning";
  return "normal";
}

const isExpired = (window: { readonly resetsAt?: string | undefined }, now: number) =>
  window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now;

/**
 * Pools the accounts again with every expired window refilled, so the shared pooling keeps its plan
 * weights and a spent week that has since reset no longer blocks its session.
 */
function refilledPools(windows: ReadonlyArray<LimitPoolWindow>, now: number) {
  const accounts = new Set(
    windows.flatMap((window) => window.columns.map((column) => column.account)),
  );
  const refilled = [...accounts].map((account) => ({
    ...account,
    limits: {
      ...account.limits,
      windows: account.limits.windows.map((window) =>
        isExpired(window, now) ? { ...window, usedPercent: 0 } : window,
      ),
    },
  }));
  return collectLimitPools(refilled, now).flatMap(displayLimitWindows);
}

interface Limits {
  readonly driver: ServerProvider["driver"];
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  readonly live: ReadonlyArray<Reading>;
}

function readLimits(
  limits: ThreadDetailsLimits,
  driver: ServerProvider["driver"],
  now: number,
): Limits {
  if (limits.kind === "pool") {
    const pools = refilledPools(limits.windows, now).flatMap((pool) => {
      const first = pool.members[0];
      return first === undefined ? [] : [{ pool, first }];
    });
    return {
      // A hub can serve a model from another provider's accounts, whose own window rules apply.
      driver: pools[0]?.first.account.driver ?? driver,
      windows: pools.map(({ first }) => first.window),
      live: pools.flatMap(({ pool, first }) => {
        // With no live reading in it, a pool says nothing now, as with one account below.
        if (pool.members.every((member) => isExpired(member.window, now))) return [];
        return [
          {
            id: first.window.id,
            label: pool.label,
            remaining: pool.remainingPercent,
            resetAt: nextPoolReset(pool, now)?.at ?? null,
          },
        ];
      }),
    };
  }
  if (limitsNotice(limits.limits) !== null) return { driver, windows: [], live: [] };
  const windows = sortUsageWindows(driver, planUsageWindows(driver, limits.limits.windows));
  return {
    driver,
    windows,
    live: windows.flatMap((window) => {
      // A window whose reset has passed has refilled, so its reading says nothing now.
      if (isExpired(window, now)) return [];
      const at = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
      return [
        {
          id: window.id,
          label: window.label,
          remaining: remainingPercent(window),
          resetAt: Number.isFinite(at) ? at : null,
        },
      ];
    }),
  };
}

/**
 * Tightest first. Between equals the earliest reset leads, except that spent windows block until
 * the last of them resets. An unknown reset always goes last.
 */
function compareReadings(a: Reading, b: Reading): number {
  if (a.remaining !== b.remaining) return a.remaining - b.remaining;
  if (a.resetAt === b.resetAt) return 0;
  if (a.resetAt === null) return 1;
  if (b.resetAt === null) return -1;
  return a.remaining === 0 ? b.resetAt - a.resetAt : a.resetAt - b.resetAt;
}

/**
 * Finds the window that would stop the model first, or the whole account for a null model. It
 * spends the windows from the tightest up until the shared limit rules call the target blocked, so
 * one model's own weekly limit never counts against its siblings.
 */
function limitingReading(
  { driver, windows, live }: Limits,
  provider: ServerProvider,
  model: string | null,
): Reading | undefined {
  const spent = new Set<string>();
  return live.toSorted(compareReadings).find((reading) => {
    spent.add(reading.id);
    const trial = {
      ...provider,
      driver,
      usageLimits: {
        checkedAt: provider.checkedAt,
        windows: windows.map((window) => ({
          ...window,
          overageAllowed: false,
          usedPercent: spent.has(window.id) ? 100 : 0,
        })),
      },
    };
    // Time zero keeps every reset in the future; expired windows are already out of `live`.
    return exhaustedUsageWindow(trial, 0, model) !== undefined;
  });
}

/**
 * Words the window that limits one model, or the whole account for a null model. Null when no live
 * reading applies.
 */
export function capacityFromLimits(
  limits: ThreadDetailsLimits | null,
  provider: ServerProvider,
  now: number,
  showUsed: boolean,
  model: string | null = null,
): AccountCapacity | null {
  if (limits === null) return null;
  const read = readLimits(limits, provider.driver, now);
  const { live } = read;
  const tightest = limitingReading(read, provider, model);
  if (tightest === undefined) return null;
  const resetsIn =
    tightest.resetAt !== null && tightest.resetAt > now
      ? formatDuration(tightest.resetAt - now)
      : null;
  return {
    label: percentLabel(tightest.remaining, showUsed),
    resetsIn,
    resetAt: tightest.resetAt,
    tone: toneOf(tightest.remaining),
    remainingPct: clampPercent(tightest.remaining),
    detail: live
      .map((each) => {
        const reset =
          each.resetAt !== null && each.resetAt > now
            ? ` · resets in ${formatDuration(each.resetAt - now)}`
            : "";
        return `${each.label}: ${percentLabel(each.remaining, showUsed)}${reset}`;
      })
      .join("\n"),
  };
}

/**
 * Live subscription capacity for one provider instance on one environment. Without a `modelSlug` it
 * covers the whole account and leaves out limits that hold back only some of its models.
 */
export function accountCapacity(input: {
  readonly instanceId: string;
  readonly modelSlug?: string | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
  readonly showUsed: boolean;
}): AccountCapacity | null {
  const provider = input.providers.find((each) => each.instanceId === input.instanceId);
  if (provider === undefined) return null;
  const modelSlug = input.modelSlug ?? null;
  const limits = resolveThreadDetailsLimits(
    provider.instanceId,
    modelSlug,
    input.providers,
    input.sources,
    input.now,
  );
  return capacityFromLimits(limits, provider, input.now, input.showUsed, modelSlug);
}
