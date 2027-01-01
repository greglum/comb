import * as Schema from "effect/Schema";
import { useEffect } from "react";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { KNOWN_CUTS } from "./cuts";
import {
  COMB_DIMENSIONS,
  COMB_SORTS,
  type CombCut,
  type CombDimension,
  type CombFilter,
} from "./types";

/** Which groups the user opened or closed, in one cut grouped by one dimension. */
export interface GroupExpansion {
  /** Set by opening or closing all groups; without it, each group follows its own default. */
  readonly default?: boolean;
  /** Oldest choice first, as `[group key, open]`. */
  readonly overrides: ReadonlyArray<readonly [string, boolean]>;
}
/** By cut id, then by the dimension the cut groups by. */
export type ExpansionByCut = Readonly<Record<string, Readonly<Record<string, GroupExpansion>>>>;

export interface CombSettings {
  /** The open cut with the user's edits, which survive a restart. */
  readonly cut: CombCut;
  /** A name in the patch is ignored. */
  readonly editCut: (patch: Partial<Omit<CombCut, "id">>) => void;
  /** The outline's width in pixels. */
  readonly width: number;
  readonly setWidth: (width: number) => void;
  /** Explicit choices for the open cut's grouping. */
  readonly groupExpansion: GroupExpansion | undefined;
  readonly setGroupOpen: (key: string, open: boolean) => void;
  readonly setAllGroupsOpen: (open: boolean) => void;
  readonly resetExpansion: () => void;
}

export const COMB_SETTINGS_STORAGE_KEY = "t3comb:settings:v1";
export const COMB_SETTINGS_REJECTED_STORAGE_KEY = `${COMB_SETTINGS_STORAGE_KEY}:rejected`;
export const HOME_CUT_ID = "now";
/** Groups come and go, so the oldest choices are dropped past this. */
const FLIPPED_MAX = 100;

const Dimension = Schema.Literals(COMB_DIMENSIONS);
const StoredCut = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  groupBy: Schema.Union([
    Schema.Tuple([Dimension]),
    Schema.Tuple([Dimension, Dimension]).check(
      Schema.makeFilter(
        ([first, second]) => first !== second || "A cut groups by two different dimensions.",
      ),
    ),
  ]),
  filters: Schema.Array(Schema.Struct({ dimension: Dimension, keys: Schema.Array(Schema.String) })),
  sort: Schema.Literals(COMB_SORTS),
  includeSubagents: Schema.Boolean,
  includeSettled: Schema.Boolean,
});
const StoredWidth = Schema.Finite.check(Schema.isGreaterThan(0));

const isStoredCut: (value: unknown) => value is CombCut = Schema.is(StoredCut);
const isWidths = Schema.is(Schema.Struct({ threads: StoredWidth }));
const isDimension = Schema.is(Dimension);
const isOverride = Schema.is(Schema.Tuple([Schema.String, Schema.Boolean]));
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export interface CombStore {
  /** Cuts with edits, by cut id. */
  readonly edits: Readonly<Record<string, CombCut>>;
  readonly lastCutId: string | null;
  /** Named as the first version of Comb stored it; `threads` is the outline. */
  readonly widths: { readonly threads: number };
  readonly expansion: ExpansionByCut;
}

export const OUTLINE_WIDTH = { min: 288, max: 520, initial: 348 } as const;

export const EMPTY_COMB_STORE: CombStore = {
  edits: {},
  lastCutId: null,
  widths: { threads: OUTLINE_WIDTH.initial },
  expansion: {},
};

function decodeExpansion(raw: unknown): {
  readonly expansion: ExpansionByCut;
  readonly complete: boolean;
} {
  if (raw === undefined) return { expansion: {}, complete: true };
  if (!isRecord(raw)) return { expansion: {}, complete: false };
  let complete = true;
  const cuts: Array<readonly [string, Readonly<Record<string, GroupExpansion>>]> = [];
  for (const [cutId, dimensions] of Object.entries(raw)) {
    if (!isRecord(dimensions)) {
      complete = false;
      continue;
    }
    const entries: Array<readonly [string, GroupExpansion]> = [];
    for (const [dimension, entry] of Object.entries(dimensions)) {
      if (
        !isDimension(dimension) ||
        !isRecord(entry) ||
        !Array.isArray(entry.overrides) ||
        (entry.default !== undefined && typeof entry.default !== "boolean")
      ) {
        complete = false;
        continue;
      }
      const overrides = (entry.overrides as ReadonlyArray<unknown>).filter(isOverride);
      if (overrides.length !== entry.overrides.length || overrides.length > FLIPPED_MAX) {
        complete = false;
      }
      entries.push([
        dimension,
        {
          ...(entry.default === undefined ? {} : { default: entry.default }),
          overrides: overrides.slice(-FLIPPED_MAX),
        },
      ]);
    }
    if (entries.length > 0) cuts.push([cutId, Object.fromEntries(entries)]);
  }
  return { expansion: Object.fromEntries(cuts), complete };
}

/** Never fails: what cannot be used is left out, and `complete` says so. */
export function decodeCombStore(raw: unknown): {
  readonly store: CombStore;
  readonly complete: boolean;
} {
  if (raw === null) return { store: EMPTY_COMB_STORE, complete: true };
  if (!isRecord(raw)) return { store: EMPTY_COMB_STORE, complete: false };
  const rawEdits = Object.entries(isRecord(raw.edits) ? raw.edits : {});
  const edits = rawEdits.flatMap(([id, cut]) =>
    isStoredCut(cut) && cut.id === id ? [[id, cut] as const] : [],
  );
  const expansion = decodeExpansion(raw.expansion);
  return {
    complete:
      (raw.edits === undefined || isRecord(raw.edits)) &&
      edits.length === rawEdits.length &&
      expansion.complete &&
      (raw.widths === undefined || isWidths(raw.widths)) &&
      (raw.lastCutId === undefined || raw.lastCutId === null || typeof raw.lastCutId === "string"),
    store: {
      edits: Object.fromEntries(edits),
      lastCutId: typeof raw.lastCutId === "string" ? raw.lastCutId : null,
      widths: isWidths(raw.widths) ? { threads: raw.widths.threads } : EMPTY_COMB_STORE.widths,
      expansion: expansion.expansion,
    },
  };
}

/** What a cut shows, without its name and the order things were picked in. */
function cutShape(cut: CombCut): string {
  const filters = cut.filters
    .filter((filter) => filter.keys.length > 0)
    .map((filter) => JSON.stringify([filter.dimension, [...new Set(filter.keys)].sort()]))
    .sort();
  return JSON.stringify([cut.groupBy, filters, cut.sort, cut.includeSubagents, cut.includeSettled]);
}

function omitEdit(edits: CombStore["edits"], id: string): CombStore["edits"] {
  return Object.fromEntries(Object.entries(edits).filter(([key]) => key !== id));
}

function withEdit(store: CombStore, cut: CombCut): CombCut {
  const edit = store.edits[cut.id];
  if (edit === undefined) return cut;
  return { ...edit, id: cut.id, name: cut.name };
}

/** The cut an address opens: the one it names, else the one used last, else "now". */
export function openCut(store: CombStore, wanted: string | null): CombCut {
  const saved =
    KNOWN_CUTS.find((cut) => cut.id === wanted) ??
    KNOWN_CUTS.find((cut) => cut.id === store.lastCutId) ??
    KNOWN_CUTS.find((cut) => cut.id === HOME_CUT_ID) ??
    KNOWN_CUTS[0]!;
  return withEdit(store, saved);
}

export function editCut(
  store: CombStore,
  id: string,
  patch: Partial<Omit<CombCut, "id">>,
): CombStore {
  const saved = KNOWN_CUTS.find((cut) => cut.id === id);
  if (saved === undefined) return store;
  const next = { ...withEdit(store, saved), ...patch, id, name: saved.name };
  if (!isStoredCut(next)) return store;
  const edits = omitEdit(store.edits, id);
  return {
    ...store,
    edits: cutShape(next) === cutShape(saved) ? edits : { ...edits, [id]: next },
  };
}

function withExpansion(
  store: CombStore,
  cutId: string,
  dimension: CombDimension,
  entry: GroupExpansion,
): CombStore {
  return {
    ...store,
    expansion: {
      ...store.expansion,
      [cutId]: { ...store.expansion[cutId], [dimension]: entry },
    },
  };
}

export function setGroupOpen(
  store: CombStore,
  cutId: string,
  dimension: CombDimension,
  key: string,
  open: boolean,
): CombStore {
  const current = store.expansion[cutId]?.[dimension] ?? { overrides: [] };
  const others = current.overrides.filter(([each]) => each !== key);
  return withExpansion(store, cutId, dimension, {
    ...current,
    overrides: [...others, [key, open] as const].slice(-FLIPPED_MAX),
  });
}

/** Stored as one default, so it holds for any number of groups and for ones yet to come. */
export function setAllGroupsOpen(
  store: CombStore,
  cutId: string,
  dimension: CombDimension,
  open: boolean,
): CombStore {
  return withExpansion(store, cutId, dimension, { default: open, overrides: [] });
}

export function resetExpansion(
  store: CombStore,
  cutId: string,
  dimension: CombDimension,
): CombStore {
  return withExpansion(store, cutId, dimension, { overrides: [] });
}

/** Adds the key to the dimension's filter, or removes it; a filter with no keys goes away. */
export function toggleFilterKey(
  filters: ReadonlyArray<CombFilter>,
  dimension: CombDimension,
  key: string,
): ReadonlyArray<CombFilter> {
  const current = filters.find((filter) => filter.dimension === dimension);
  if (current === undefined) return [...filters, { dimension, keys: [key] }];
  const keys = current.keys.includes(key)
    ? current.keys.filter((candidate) => candidate !== key)
    : [...current.keys, key];
  return filters.flatMap((filter) => {
    if (filter !== current) return [filter];
    return keys.length === 0 ? [] : [{ dimension, keys }];
  });
}

/** Copies a stored value that is about to lose something. False when no copy could be made. */
function keepRejected(): boolean {
  try {
    const text = window.localStorage.getItem(COMB_SETTINGS_STORAGE_KEY);
    if (text !== null) window.localStorage.setItem(COMB_SETTINGS_REJECTED_STORAGE_KEY, text);
    return true;
  } catch (error) {
    console.error("[COMB] Could not keep the unreadable settings.", error);
    return false;
  }
}

/** The only way settings are written. Without a copy of what it would drop, it writes nothing. */
export function updateCombStore(change: (store: CombStore) => CombStore): void {
  const raw = readLocalStorageValue<unknown, unknown>(
    COMB_SETTINGS_STORAGE_KEY,
    null,
    Schema.Unknown,
  );
  const { store, complete } = decodeCombStore(raw);
  const next = change(store);
  if (next === store) return;
  // Null is an empty key, or text that is not even JSON.
  if ((!complete || raw === null) && !keepRejected()) return;
  writeLocalStorageValue<unknown, unknown>(COMB_SETTINGS_STORAGE_KEY, next, null, Schema.Unknown, {
    keepRejected: true,
  });
}

export function useCombStore(): CombStore {
  const [raw] = useLocalStorage<unknown, unknown>(COMB_SETTINGS_STORAGE_KEY, null, Schema.Unknown);
  return decodeCombStore(raw).store;
}

/** `cutId` comes from the address; null opens the cut used last. */
export function useCombSettings(cutId: string | null): CombSettings {
  const store = useCombStore();
  const cut = openCut(store, cutId);
  const { id } = cut;
  const dimension = cut.groupBy[0];
  const opened = id === cutId ? id : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a cut also opens from a link or Back, which no handler sees; following the stored value too would make two windows overwrite each other forever
  useEffect(() => {
    if (opened === null) return;
    updateCombStore((current) =>
      current.lastCutId === opened ? current : { ...current, lastCutId: opened },
    );
  }, [opened]);

  return {
    cut,
    editCut: (patch) => updateCombStore((current) => editCut(current, id, patch)),
    width: Math.max(OUTLINE_WIDTH.min, Math.min(OUTLINE_WIDTH.max, store.widths.threads)),
    setWidth: (threads) =>
      updateCombStore((current) => ({ ...current, widths: { ...current.widths, threads } })),
    groupExpansion: store.expansion[id]?.[dimension],
    setGroupOpen: (key, open) =>
      updateCombStore((current) => setGroupOpen(current, id, dimension, key, open)),
    setAllGroupsOpen: (open) =>
      updateCombStore((current) => setAllGroupsOpen(current, id, dimension, open)),
    resetExpansion: () => updateCombStore((current) => resetExpansion(current, id, dimension)),
  };
}
