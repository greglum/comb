import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { movedThreads } from "./history";

type Shells = Parameters<typeof movedThreads>[0];
type Shell = Shells extends ReadonlyMap<string, infer Value> ? Value : never;

type Copies = ReadonlyArray<readonly [string, Shell]>;

const ref = (name: string) => ({
  environmentId: EnvironmentId.make(name),
  threadId: ThreadId.make(`thread-${name}`),
});
const key = (name: string) => `${name}:thread-${name}`;
const to = (name: string): Shell => ({
  handoff: { state: "departed", handoffId: `to-${name}`, label: name, ...ref(name) },
});
const from = (name: string): Shell => ({ handoff: null, movedFrom: ref(name) });

/** The machines whose copy stays in the list, and where a parent on the first one is now. */
function merge(copies: Copies) {
  const moved = movedThreads(new Map(copies.map(([name, shell]) => [key(name), shell])));
  const listed = copies.map(([name]) => name).filter((name) => !moved.has(key(name)));
  let end = key("a");
  for (let i = 0; i < moved.size && moved.has(end); i++) end = moved.get(end)!;
  return { listed, end };
}

describe.each([
  ["as sent", (copies: Copies) => copies],
  ["reversed", (copies: Copies) => copies.toReversed()],
] as const)("movedThreads, copies %s", (_, order) => {
  const cases: ReadonlyArray<readonly [string, Copies, string]> = [
    [
      "one move",
      [
        ["a", to("b")],
        ["b", from("a")],
      ],
      "b",
    ],
    [
      "one move the first machine has not heard of",
      [
        ["a", { handoff: null }],
        ["b", from("a")],
      ],
      "b",
    ],
    [
      "two moves",
      [
        ["a", to("b")],
        ["b", { ...from("a"), ...to("c") }],
        ["c", from("b")],
      ],
      "c",
    ],
    [
      "two moves with the machine in between offline",
      [
        ["a", to("b")],
        ["c", from("b")],
      ],
      "c",
    ],
    ["a move to a machine that is offline", [["a", to("b")]], "a"],
    [
      "a move back and then on, with the machine it came back from offline",
      [
        ["a", { ...from("b"), ...to("b") }],
        ["c", from("a")],
      ],
      "c",
    ],
    ["a move back from a machine that is offline", [["a", { ...from("b"), ...to("b") }]], "a"],
  ];
  it.each(cases)("lists a thread once after %s", (_name, copies, last) => {
    expect(merge(order(copies))).toEqual({ listed: [last], end: key(last) });
  });

  it("lists one copy when two name each other as the source", () => {
    expect(
      merge(
        order([
          ["a", from("b")],
          ["b", from("a")],
        ]),
      ).listed,
    ).toHaveLength(1);
  });

  it("keeps both ends when nothing connects them", () => {
    expect(
      merge(
        order([
          ["a", to("b")],
          ["d", from("c")],
        ]),
      ).listed.toSorted(),
    ).toEqual(["a", "d"]);
  });
});
