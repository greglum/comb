import type { FleetPulseAccount } from "../types";
import type { AccountCapacity } from "./accountCapacity";

export const ACCOUNT_SORTS = ["default", "remaining", "reset", "working"] as const;
export type AccountSort = (typeof ACCOUNT_SORTS)[number];

export const ACCOUNT_SORT_LABELS: Readonly<Record<AccountSort, string>> = {
  default: "Default order",
  remaining: "Most capacity left",
  reset: "Next reset",
  working: "Most working threads",
};

export interface AccountSortRow {
  readonly account: Pick<FleetPulseAccount, "working" | "nextLimitResetAt">;
  readonly capacity: Pick<AccountCapacity, "remainingPct" | "resetAt"> | null;
}

function nextReset({ account, capacity }: AccountSortRow, now: number) {
  const stopped = Date.parse(account.nextLimitResetAt ?? "");
  const limit = capacity?.resetAt ?? 0;
  return Math.min(stopped > now ? stopped : Infinity, limit > now ? limit : Infinity);
}

/** Unknown values go last, and equal rows keep the order they came in. */
export function sortAccountRows<Row extends AccountSortRow>(
  rows: ReadonlyArray<Row>,
  sort: AccountSort,
  nowMs: number,
): ReadonlyArray<Row> {
  if (sort === "default") return rows;
  const rank = (row: Row) => {
    if (sort === "reset") return nextReset(row, nowMs);
    if (sort === "working") return -row.account.working;
    return -(row.capacity?.remainingPct ?? -1);
  };
  return rows.toSorted((a, b) => rank(a) - rank(b));
}
