import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";

/** The `updatedAt` each hidden notification had, by notification ID. */
export interface GithubInboxDismissals {
  readonly version: 1;
  readonly items: Readonly<Record<string, string>>;
}

interface DismissibleItem {
  readonly id: string;
  readonly updatedAt: string;
}

const SCHEMA_VERSION = 1;
const MAX_DISMISSALS = 200;
const NO_DISMISSALS: GithubInboxDismissals = { version: SCHEMA_VERSION, items: {} };

const STORAGE_KEY = "t3comb:github-inbox-dismissed:v1";
const REJECTED_STORAGE_KEY = `${STORAGE_KEY}:rejected`;

/** As loose as the inbox parser, so every item it lets through can be hidden. */
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isValidEntry = (entry: [string, unknown]): entry is [string, string] => {
  const [id, updatedAt] = entry;
  return (
    id !== "" &&
    typeof updatedAt === "string" &&
    ISO_TIMESTAMP_PATTERN.test(updatedAt) &&
    !Number.isNaN(Date.parse(updatedAt))
  );
};

/** Written by a later build of Comb, whose dismissals this one would lose by saving over them. */
const isNewerSchema = (raw: unknown): boolean =>
  isRecord(raw) && typeof raw.version === "number" && raw.version > SCHEMA_VERSION;

/** Newest first; at the same time the higher ID counts as newer, so the result is always the same. */
function compareNewestFirst(
  [leftId, leftAt]: readonly [string, string],
  [rightId, rightAt]: readonly [string, string],
): number {
  const byTime = Date.parse(rightAt) - Date.parse(leftAt);
  if (byTime !== 0) return byTime;
  return leftId < rightId ? 1 : leftId > rightId ? -1 : 0;
}

/** `Object.fromEntries` defines own properties, so an ID such as `__proto__` is only a key. */
const fromEntries = (entries: ReadonlyArray<readonly [string, string]>): GithubInboxDismissals => ({
  version: SCHEMA_VERSION,
  items: Object.fromEntries(
    entries.length > MAX_DISMISSALS
      ? entries.toSorted(compareNewestFirst).slice(0, MAX_DISMISSALS)
      : entries,
  ),
});

/** Never fails: what cannot be used is left out, and `complete` says so. */
export function decodeGithubInboxDismissals(raw: unknown): {
  readonly dismissals: GithubInboxDismissals;
  readonly complete: boolean;
} {
  if (raw === null) return { dismissals: NO_DISMISSALS, complete: true };
  if (!isRecord(raw) || raw.version !== SCHEMA_VERSION || !isRecord(raw.items)) {
    return { dismissals: NO_DISMISSALS, complete: false };
  }
  const stored = Object.entries(raw.items);
  const valid = stored.filter(isValidEntry);
  return {
    dismissals: fromEntries(valid),
    complete:
      valid.length === stored.length &&
      valid.length <= MAX_DISMISSALS &&
      Object.keys(raw).length === 2,
  };
}

/** Hidden only at the exact time it was dismissed, so any later update shows it again. */
export const isDismissedInboxItem = (
  { items }: GithubInboxDismissals,
  { id, updatedAt }: DismissibleItem,
): boolean => Object.hasOwn(items, id) && items[id] === updatedAt;

/** Always keeps the entry just dismissed, evicting the oldest other entry past 200. */
export function dismissInboxItem(
  dismissals: GithubInboxDismissals,
  item: DismissibleItem,
): GithubInboxDismissals {
  const entry: [string, string] = [item.id, item.updatedAt];
  if (!isValidEntry(entry) || isDismissedInboxItem(dismissals, item)) return dismissals;
  const others = Object.entries(dismissals.items).filter(([id]) => id !== item.id);
  const kept =
    others.length >= MAX_DISMISSALS
      ? others.toSorted(compareNewestFirst).slice(0, MAX_DISMISSALS - 1)
      : others;
  return { version: SCHEMA_VERSION, items: Object.fromEntries([...kept, entry]) };
}

export function restoreInboxItem(
  dismissals: GithubInboxDismissals,
  id: string,
): GithubInboxDismissals {
  if (!Object.hasOwn(dismissals.items, id)) return dismissals;
  return fromEntries(Object.entries(dismissals.items).filter(([each]) => each !== id));
}

/** Copies a stored value that is about to lose something. False when no copy could be made. */
function keepRejected(): boolean {
  try {
    const text = window.localStorage.getItem(STORAGE_KEY);
    if (text !== null) window.localStorage.setItem(REJECTED_STORAGE_KEY, text);
    return true;
  } catch (error) {
    console.error("[COMB] Could not keep the unreadable inbox dismissals.", error);
    return false;
  }
}

/** The only way dismissals are written, always from the latest stored ones. */
export function updateGithubInboxDismissals(
  change: (dismissals: GithubInboxDismissals) => GithubInboxDismissals,
): void {
  const raw = readLocalStorageValue<unknown, unknown>(STORAGE_KEY, null, Schema.Unknown);
  if (isNewerSchema(raw)) return;
  const { dismissals, complete } = decodeGithubInboxDismissals(raw);
  const next = change(dismissals);
  if (next === dismissals) return;
  // Null is an empty key, or text that is not even JSON.
  if ((!complete || raw === null) && !keepRejected()) return;
  writeLocalStorageValue<unknown, unknown>(STORAGE_KEY, next, null, Schema.Unknown, {
    keepRejected: true,
  });
}

const dismissStoredItem = (item: DismissibleItem): void =>
  updateGithubInboxDismissals((dismissals) => dismissInboxItem(dismissals, item));

const restoreStoredItem = (id: string): void =>
  updateGithubInboxDismissals((dismissals) => restoreInboxItem(dismissals, id));

export interface GithubInboxDismissalsState {
  /** The stored dismissals belong to a later build, so nothing here can change them. */
  readonly locked: boolean;
  readonly isHidden: (item: DismissibleItem) => boolean;
  readonly dismiss: (item: DismissibleItem) => void;
  readonly restore: (id: string) => void;
}

export function useGithubInboxDismissals(): GithubInboxDismissalsState {
  const [raw] = useLocalStorage<unknown, unknown>(STORAGE_KEY, null, Schema.Unknown);
  const { dismissals } = decodeGithubInboxDismissals(raw);
  return {
    locked: isNewerSchema(raw),
    isHidden: (item) => isDismissedInboxItem(dismissals, item),
    dismiss: dismissStoredItem,
    restore: restoreStoredItem,
  };
}
