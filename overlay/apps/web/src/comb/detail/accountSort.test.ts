import { describe, expect, it } from "vite-plus/test";

import { type AccountSort, sortAccountRows } from "./accountSort";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const row = (
  id: string,
  remainingPct: number | null,
  resetAt: number | null,
  working = 0,
  nextLimitResetAt: string | null = null,
) => ({ id, account: { working, nextLimitResetAt }, capacity: { remainingPct, resetAt } });

const ROWS = [
  { ...row("no-data", null, null), capacity: null },
  row("days", 40, NOW + 49 * 3600000, 1),
  row("empty", 0, NOW + 185 * 60000, 3),
  row("reset-passed", null, null, 1, "2026-12-29T11:00:00Z"),
  row("minutes", 90, NOW + 45 * 60000),
  row("stopped", 40, null, 3, "2026-12-29T13:00:00Z"),
];

describe("sortAccountRows", () => {
  it.each<[AccountSort, string[]]>([
    ["default", ["no-data", "days", "empty", "reset-passed", "minutes", "stopped"]],
    ["remaining", ["minutes", "days", "stopped", "empty", "no-data", "reset-passed"]],
    ["reset", ["minutes", "stopped", "empty", "days", "no-data", "reset-passed"]],
    ["working", ["empty", "stopped", "days", "reset-passed", "no-data", "minutes"]],
  ])("orders by %s, with unknown values last and ties as they came", (sort, expected) => {
    expect(sortAccountRows(ROWS, sort, NOW).map(({ id }) => id)).toEqual(expected);
  });
});
