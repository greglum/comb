import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  decodeGithubInboxDismissals,
  dismissInboxItem,
  type GithubInboxDismissals,
  isDismissedInboxItem,
  restoreInboxItem,
  updateGithubInboxDismissals,
} from "./githubInboxDismissals";

const KEY = "t3comb:github-inbox-dismissed:v1";
const REJECTED_KEY = `${KEY}:rejected`;
const AT = "2026-12-30T11:59:00Z";
const LATER = "2026-12-30T12:00:00Z";
const NONE = decodeGithubInboxDismissals(null).dismissals;

const item = (id: string, updatedAt = AT) => ({ id, updatedAt });
const hiding = (...items: ReadonlyArray<ReturnType<typeof item>>): GithubInboxDismissals =>
  items.reduce(dismissInboxItem, NONE);
const idsOf = ({ items }: GithubInboxDismissals) => Object.keys(items).toSorted();
const numbered = (count: number, updatedAt = AT) =>
  Array.from({ length: count }, (_, index) =>
    item(`n${String(index).padStart(3, "0")}`, updatedAt),
  );

describe("decodeGithubInboxDismissals", () => {
  it.each<[string, unknown, Record<string, string>, boolean]>([
    ["nothing stored", null, {}, true],
    ["a dismissal", { version: 1, items: { "1": AT } }, { "1": AT }, true],
    ["a value that is not text", { version: 1, items: { "1": 5, "2": AT } }, { "2": AT }, false],
    ["a time that is not ISO", { version: 1, items: { "1": "Dec 30, 2026" } }, {}, false],
    ["a time that cannot be", { version: 1, items: { "1": "2026-99-99T99:99:00Z" } }, {}, false],
    ["an empty ID", { version: 1, items: { "": AT, "2": AT } }, { "2": AT }, false],
    ["a field it does not know", { version: 1, items: { "1": AT }, x: 1 }, { "1": AT }, false],
    ["items that are not a record", { version: 1, items: [AT] }, {}, false],
    ["no version", { items: { "1": AT } }, {}, false],
    ["a later version", { version: 2, items: { "1": AT } }, {}, false],
    ["text", "nope", {}, false],
  ])("reads %s", (_name, raw, items, complete) => {
    expect(decodeGithubInboxDismissals(raw)).toEqual({
      dismissals: { version: 1, items },
      complete,
    });
  });

  it("cuts an oversized store to the newest 200, and says so", () => {
    const entries = [item("old"), ...numbered(200, LATER)].map(
      ({ id, updatedAt }) => [id, updatedAt] as const,
    );
    const { dismissals, complete } = decodeGithubInboxDismissals({
      version: 1,
      items: Object.fromEntries(entries),
    });
    expect(idsOf(dismissals)).toEqual(numbered(200).map(({ id }) => id));
    expect(complete).toBe(false);
  });
});

describe("dismissals", () => {
  it("hide an item only at the exact time it was dismissed", () => {
    const dismissals = hiding(item("1"));
    expect(isDismissedInboxItem(dismissals, item("1"))).toBe(true);
    expect(isDismissedInboxItem(dismissals, item("2"))).toBe(false);
    expect(isDismissedInboxItem(dismissals, item("1", LATER))).toBe(false);
    // The same moment in other words is still a changed value.
    expect(isDismissedInboxItem(dismissals, item("1", "2026-12-30T11:59:00.000Z"))).toBe(false);
    expect(dismissInboxItem(dismissals, item("1", LATER)).items).toEqual({ "1": LATER });
  });

  it("restore one item and leave the others", () => {
    expect(restoreInboxItem(hiding(item("1"), item("2")), "1").items).toEqual({ "2": AT });
  });

  it("stay the same object when nothing changes", () => {
    const dismissals = hiding(item("1"));
    expect(dismissInboxItem(dismissals, item("1"))).toBe(dismissals);
    expect(dismissInboxItem(dismissals, item(""))).toBe(dismissals);
    expect(dismissInboxItem(dismissals, item("2", "soon"))).toBe(dismissals);
    expect(restoreInboxItem(dismissals, "2")).toBe(dismissals);
    expect(restoreInboxItem(dismissals, "toString")).toBe(dismissals);
  });

  it("drop the oldest other entry past 200, always keeping the item just hidden", () => {
    const full = hiding(...numbered(199, LATER), item("oldest", "2026-12-30T13:00:00+02:00"));
    expect(idsOf(full)).toHaveLength(200);
    const next = dismissInboxItem(full, item("new", LATER));
    expect(idsOf(next)).toEqual(["new", ...numbered(199).map(({ id }) => id)].toSorted());
    // An older notification explicitly hidden by the user is still kept, evicting the oldest other.
    const withAncient = dismissInboxItem(next, item("ancient"));
    expect(idsOf(withAncient)).toHaveLength(200);
    expect(isDismissedInboxItem(withAncient, item("ancient"))).toBe(true);
    expect(isDismissedInboxItem(withAncient, item("n000", LATER))).toBe(false);
  });

  it("drop the lowest ID when times are equal on decode, in any order", () => {
    const items = numbered(201);
    const kept = items.slice(1).map(({ id }) => id);
    for (const order of [items, items.toReversed()]) {
      const entries = order.map(({ id, updatedAt }) => [id, updatedAt] as const);
      const raw = { version: 1, items: Object.fromEntries(entries) };
      expect(idsOf(decodeGithubInboxDismissals(raw).dismissals)).toEqual(kept);
    }
    expect(idsOf(hiding(...items))).toEqual(kept);
  });

  it.each(["__proto__", "constructor", "toString", "hasOwnProperty"])(
    "treat the ID %s as any other",
    (id) => {
      expect(isDismissedInboxItem(NONE, item(id))).toBe(false);
      const stored = JSON.parse(JSON.stringify(hiding(item(id), item("1"))));
      const { dismissals, complete } = decodeGithubInboxDismissals(stored);
      expect(complete).toBe(true);
      expect(idsOf(dismissals)).toEqual(["1", id].toSorted());
      expect(isDismissedInboxItem(dismissals, item(id))).toBe(true);
      expect(Object.getPrototypeOf(dismissals.items)).toBe(Object.prototype);
      expect(idsOf(restoreInboxItem(dismissals, id))).toEqual(["1"]);
    },
  );
});

describe("updateGithubInboxDismissals", () => {
  function stubStorage(text: string | null, refuses: string | null = null) {
    const items = new Map(text === null ? [] : [[KEY, text]]);
    const setItem = vi.fn((key: string, value: string) => {
      if (key === refuses) throw new Error("full");
      items.set(key, value);
    });
    vi.stubGlobal("window", {
      localStorage: { getItem: (key: string) => items.get(key) ?? null, setItem },
      dispatchEvent: () => true,
    });
    return { items, setItem };
  }
  const dismiss = (id: string) =>
    updateGithubInboxDismissals((dismissals) => dismissInboxItem(dismissals, item(id)));
  const restore = (id: string) =>
    updateGithubInboxDismissals((dismissals) => restoreInboxItem(dismissals, id));
  const stored = (items: ReadonlyMap<string, string>) => JSON.parse(items.get(KEY)!);

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("changes the latest stored dismissals", () => {
    const { items } = stubStorage(null);
    dismiss("1");
    items.set(KEY, JSON.stringify(hiding(item("1"), item("2"))));
    dismiss("3");
    expect(stored(items)).toEqual({ version: 1, items: { "1": AT, "2": AT, "3": AT } });
    restore("1");
    expect(stored(items)).toEqual({ version: 1, items: { "2": AT, "3": AT } });
    expect(items.has(REJECTED_KEY)).toBe(false);
  });

  it("stores an ID such as __proto__", () => {
    const { items } = stubStorage(null);
    dismiss("__proto__");
    expect(items.get(KEY)).toBe(`{"version":1,"items":{"__proto__":"${AT}"}}`);
  });

  it.each([
    ["text that is not JSON", "{oops", {}],
    [
      "a partly readable store",
      JSON.stringify({ version: 1, items: { "1": AT, "2": "soon" } }),
      { "1": AT },
    ],
  ])("keeps a copy of %s before overwriting it", (_name, text, kept) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { items, setItem } = stubStorage(text);
    dismiss("3");
    expect(setItem.mock.calls.map(([key]) => key)).toEqual([REJECTED_KEY, KEY]);
    expect(items.get(REJECTED_KEY)).toBe(text);
    expect(stored(items)).toEqual({ version: 1, items: { ...kept, "3": AT } });
  });

  it("changes nothing when that copy cannot be made", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { items } = stubStorage("{oops", REJECTED_KEY);
    dismiss("1");
    expect([...items]).toEqual([[KEY, "{oops"]]);
  });

  it("writes nothing when nothing changes, even over a partly readable store", () => {
    const { setItem } = stubStorage(JSON.stringify({ version: 1, items: { "1": AT, "2": 5 } }));
    dismiss("1");
    restore("2");
    expect(setItem).not.toHaveBeenCalled();
  });

  it.each([1.5, 2])("never writes over version %d", (version) => {
    const { setItem } = stubStorage(JSON.stringify({ version, items: { "1": AT } }));
    dismiss("2");
    restore("1");
    expect(setItem).not.toHaveBeenCalled();
  });
});
