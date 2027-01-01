import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";

export const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One versioned record of the user's choices in `localStorage`. */
export function createVersionedStorage<T>({
  key,
  version,
  decode,
}: {
  readonly key: string;
  readonly version: number;
  /** Never fails: what cannot be used is left out, and `complete` says so. */
  readonly decode: (raw: unknown) => { readonly value: T; readonly complete: boolean };
}) {
  /** Written by a later build of Comb, whose choices this one would lose by saving over them. */
  const isNewer = (raw: unknown): boolean =>
    isRecord(raw) && typeof raw.version === "number" && raw.version > version;

  /** Copies a stored value that is about to lose something. False when no copy could be made. */
  const keepRejected = (): boolean => {
    try {
      const text = window.localStorage.getItem(key);
      if (text !== null) window.localStorage.setItem(`${key}:rejected`, text);
      return true;
    } catch (error) {
      console.error(`[COMB] Could not keep the unreadable value of ${key}.`, error);
      return false;
    }
  };

  return {
    /** The only way the record is written, always from the latest stored one. */
    update: (change: (value: T) => T): void => {
      const raw = readLocalStorageValue<unknown, unknown>(key, null, Schema.Unknown);
      if (isNewer(raw)) return;
      const { value, complete } = decode(raw);
      const next = change(value);
      if (next === value) return;
      // Null is an empty key, or text that is not even JSON.
      if ((!complete || raw === null) && !keepRejected()) return;
      writeLocalStorageValue<unknown, unknown>(key, next, null, Schema.Unknown, {
        keepRejected: true,
      });
    },
    useStored: () => {
      const [raw] = useLocalStorage<unknown, unknown>(key, null, Schema.Unknown);
      /** `locked` when the record belongs to a later build, so nothing here can change it. */
      return { value: decode(raw).value, locked: isNewer(raw) };
    },
  };
}
