import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import type { DateRange } from "./FleetDates";
import { dimensions, type HistoryFilters } from "./fleetHistoryModel";

const STORAGE_KEY = "t3comb:history-views:v1";
export const MAX_VIEWS = 30;
export const MAX_VIEW_NAME = 60;

/** Filter keys and dates only. Search text, titles and messages are never stored. */
export interface HistoryView {
  readonly name: string;
  readonly filters: HistoryFilters;
  readonly range: DateRange | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each) => typeof each === "string") : [];

const isDay = (value: unknown): value is number => Number.isInteger(value);

// An open end is an infinity, which JSON stores as null.
function decodeRange(raw: unknown): DateRange | null {
  const [from, to] = Array.isArray(raw) ? (raw as unknown[]) : [];
  if (isDay(from) && isDay(to)) return from <= to ? [from, to] : null;
  if (from === null && isDay(to)) return [-Infinity, to];
  if (isDay(from) && to === null) return [from, Infinity];
  return null;
}

function decodeView(raw: unknown): HistoryView | null {
  if (!isRecord(raw) || typeof raw.name !== "string" || !isRecord(raw.filters)) return null;
  const stored = raw.filters;
  const filters = Object.fromEntries(
    dimensions.flatMap((d) => {
      const rule = stored[d];
      if (!isRecord(rule)) return [];
      const any = strings(rule.any);
      const none = strings(rule.none);
      return any.length || none.length ? [[d, { any, none }]] : [];
    }),
  );
  return { name: raw.name, filters, range: decodeRange(raw.range) };
}

export const decodeHistoryViews = (raw: unknown): HistoryView[] =>
  Array.isArray(raw) ? raw.flatMap((each) => decodeView(each) ?? []).slice(0, MAX_VIEWS) : [];

function update(change: (views: readonly HistoryView[]) => readonly HistoryView[]) {
  const raw = readLocalStorageValue<unknown, unknown>(STORAGE_KEY, null, Schema.Unknown);
  writeLocalStorageValue<unknown, unknown>(
    STORAGE_KEY,
    change(decodeHistoryViews(raw)),
    null,
    Schema.Unknown,
    { keepRejected: true },
  );
}

/** Saving under a name in use replaces that view. */
export const saveHistoryView = (view: HistoryView) =>
  update((views) => [view, ...views.filter((each) => each.name !== view.name)].slice(0, MAX_VIEWS));
export const deleteHistoryView = (name: string) =>
  update((views) => views.filter((each) => each.name !== name));

export function useHistoryViews(): readonly HistoryView[] {
  const [raw] = useLocalStorage<unknown, unknown>(STORAGE_KEY, null, Schema.Unknown);
  return decodeHistoryViews(raw);
}
