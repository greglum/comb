import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { BUILT_IN_CUTS, buildFleetPulse, sliceComb } from "../cuts";
import type { CombAccount, CombState, CombThread } from "../types";
import {
  connectedLineage,
  connectedNeighbors,
  hashString,
  searchMapNodes,
  visibleBounds,
  visibleNodeIds,
} from "./fleetMapGraph";
import { buildConstellationScene } from "./fleetMapLayout";
import { nextUrgentNode, orderedUrgentNodes } from "./fleetMapTriage";
import type { ClusterMode, FleetMapFilters, MapNode, MapScene } from "./fleetMapTypes";

const LAPTOP = { key: "laptop", label: "Laptop" };
const DESKTOP = { key: "desktop", label: "Desktop" };
const CODEX = { key: "codex", label: "Codex" };
const CLAUDE = { key: "claudeAgent", label: "Claude" };
const GROK = { key: "grok", label: "Grok Build" };
const APP = { key: "laptop:app", label: "App" };
const SITE = { key: "laptop:site", label: "Site" };

const account = (
  key: string,
  label: string,
  provider: CombAccount["provider"],
  environment = LAPTOP,
): CombAccount => ({ key, label, provider, environment });

const WORK = account("laptop:work", "Codex Work", CODEX);
const PRO = account("laptop:pro", "Claude Pro", CLAUDE);
const MAX = account("laptop:max", "Claude Max", CLAUDE);
const BUILD = account("laptop:build", "Grok", GROK);

const on = ({ key, label, provider, environment }: CombAccount): Partial<CombThread> => ({
  account: { key, label },
  provider,
  environment,
});

function thread(key: string, patch: Partial<CombThread> = {}): CombThread {
  return {
    key,
    ref: { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make(key) },
    title: key,
    state: "working",
    unread: patch.state === "unread",
    project: APP,
    repo: null,
    environment: LAPTOP,
    provider: CODEX,
    account: { key: WORK.key, label: WORK.label },
    model: { key: "gpt", label: "GPT" },
    group: null,
    branch: null,
    tags: [],
    parentKey: null,
    rootKey: patch.parentKey ?? key,
    runningSubagents: 0,
    pullRequests: 0,
    githubPrKeys: [],
    githubIssueKeys: [],
    pinned: false,
    activityAt: 0,
    askedAt: 0,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
    ...patch,
  };
}

interface Options extends Partial<FleetMapFilters> {
  readonly accounts?: ReadonlyArray<CombAccount>;
  readonly mode?: ClusterMode;
}

const sceneOf = (
  threads: ReadonlyArray<CombThread>,
  { accounts = [], mode = "accounts", ...filters }: Options = {},
) =>
  buildConstellationScene(
    threads,
    accounts,
    { scope: "live", providerKey: null, accountKey: null, modelKey: null, ...filters },
    mode,
  );

function nodeOf(scene: MapScene, id: string): MapNode {
  const node = scene.byId.get(id);
  if (node === undefined) throw new Error(`${id} is not on the map`);
  return node;
}
const ids = (scene: MapScene) => scene.nodes.map(({ id }) => id).toSorted();
const edgeIds = (scene: MapScene) => scene.edges.map(({ id }) => id).toSorted();
const edgeTo = (scene: MapScene, id: string) => scene.edges.find(({ to }) => to === id);

/** Several accounts and projects, delegation three deep and across both, lost parents and every idle state. */
function fleet(size: number): ReadonlyArray<CombThread> {
  const accounts = [WORK, PRO, MAX, BUILD];
  const states: ReadonlyArray<CombState> = [
    "working",
    "quiet",
    "needsYou",
    "snoozed",
    "quiet",
    "failed",
    "unread",
  ];
  return Array.from({ length: size }, (_, index) => {
    const parent =
      index % 10 === 9 ? "gone" : index % 10 >= 6 ? `t${index - 1 - (index % 2)}` : null;
    return thread(`t${index}`, {
      state: states[index % states.length]!,
      parentKey: parent,
      isSubagent: index % 3 === 0,
      project: index % 4 === 0 ? SITE : APP,
      ...on(accounts[((index * index) % 7) % accounts.length]!),
    });
  });
}

function overlapping({ nodes }: MapScene): ReadonlyArray<string> {
  return nodes.flatMap((a, index) =>
    nodes
      .slice(index + 1)
      .flatMap((b) =>
        Math.hypot(a.x - b.x, a.y - b.y) < a.radius + b.radius ? [`${a.id} ${b.id}`] : [],
      ),
  );
}

describe("buildConstellationScene layout", () => {
  it.each(["accounts", "projects"] as const)(
    "draws the same %s map whatever order the data comes in",
    (mode) => {
      const threads = fleet(60);
      const accounts = [WORK, PRO, MAX, BUILD];
      const shuffled = threads.toSorted((a, b) => hashString(a.key) - hashString(b.key));
      expect(sceneOf(shuffled, { mode, scope: "all", accounts: accounts.toReversed() })).toEqual(
        sceneOf(threads, { mode, scope: "all", accounts }),
      );
    },
  );

  const oneAccount = fleet(300).map((each) => ({ ...each, ...on(WORK) }));
  const helpers = Array.from({ length: 80 }, (_, index) =>
    thread(`h${index}`, { parentKey: index < 60 ? "root" : `h${index - 1}` }),
  );
  const manyProjects = fleet(120).map((each, index) => ({
    ...each,
    project: { key: `p${index % 50}`, label: `P${index % 50}` },
  }));
  it.each([
    ["one thread", [thread("only")]],
    ["a mixed fleet of 300", fleet(300)],
    ["300 threads on one account", oneAccount],
    ["one parent with many helpers and a long chain", [thread("root"), ...helpers]],
    ["50 projects", manyProjects],
  ])("keeps every orb clear of the others with %s", (_name, threads) => {
    for (const mode of ["accounts", "projects"] as const) {
      const scene = sceneOf(threads, { mode, scope: "all" });
      expect(scene.nodes.filter(({ kind }) => kind === "thread")).toHaveLength(threads.length);
      expect(overlapping(scene)).toEqual([]);
      for (const { x, y, radius } of scene.nodes) {
        expect([x, y].every(Number.isFinite)).toBe(true);
        expect(x - radius).toBeGreaterThan(scene.bounds.x);
        expect(y - radius).toBeGreaterThan(scene.bounds.y);
        expect(x + radius).toBeLessThan(scene.bounds.x + scene.bounds.width);
        expect(y + radius).toBeLessThan(scene.bounds.y + scene.bounds.height);
      }
      for (const { memberIds, centerX, centerY, radius } of scene.clusters) {
        for (const id of memberIds) {
          const node = nodeOf(scene, id);
          const extent = Math.hypot(node.x - centerX, node.y - centerY) + node.radius;
          expect(extent).toBeLessThanOrEqual(radius + 0.001);
        }
      }
    }
  });

  it("is empty without threads or accounts", () => {
    for (const mode of ["accounts", "projects"] as const) {
      const scene = sceneOf([], { mode });
      expect(scene).toMatchObject({ mode, nodes: [], edges: [], clusters: [], matching: 0 });
      expect(scene.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    }
  });

  it("signs for the structure, and not for titles or states", () => {
    const threads = [thread("a"), thread("b", { parentKey: "a" }), thread("c")];
    const { signature } = sceneOf(threads);
    const changed = threads.map((each) => ({ ...each, title: "New", state: "needsYou" as const }));
    expect(sceneOf(changed).signature).toBe(signature);
    const differing = [
      sceneOf([...threads, thread("d")]),
      sceneOf(threads.map((each) => ({ ...each, parentKey: null }))),
      sceneOf(threads.map((each) => (each.key === "b" ? { ...each, ...on(PRO) } : each))),
      sceneOf(threads, { mode: "projects" }),
    ];
    for (const scene of differing) expect(scene.signature).not.toBe(signature);
  });
});

describe("buildConstellationScene data", () => {
  it("shows live threads by default, and idle threads and accounts but no settled ones in Open", () => {
    const threads = [
      thread("working"),
      thread("read", { state: "unread", unread: false }),
      thread("news", { state: "unread" }),
      thread("snoozed", { state: "snoozed" }),
      thread("settled", { state: "settled" }),
    ];
    const accounts = [WORK, PRO];
    const live = sceneOf(threads, { accounts });
    expect(ids(live)).toEqual(["account:laptop:work", "provider:codex", "thread:working"]);
    const all = sceneOf(threads, { scope: "all", accounts });
    expect(ids(all)).toEqual([
      "account:laptop:pro",
      "account:laptop:work",
      "provider:claudeAgent",
      "provider:codex",
      "thread:news",
      "thread:read",
      "thread:snoozed",
      "thread:working",
    ]);
    expect([live.matching, all.matching]).toEqual([1, 4]);
    expect(nodeOf(all, "thread:read").state).toBe("quiet");
    expect(nodeOf(all, "provider:codex")).toMatchObject({ activeCount: 1, totalCount: 4 });
    expect(nodeOf(all, "provider:claudeAgent")).toMatchObject({ activeCount: 0, state: null });
    for (const picked of [{ accountKey: PRO.key }, { providerKey: CLAUDE.key }]) {
      expect(ids(sceneOf(threads, { ...picked, accounts }))).toEqual([
        "account:laptop:pro",
        "provider:claudeAgent",
      ]);
    }
  });

  it("draws every quiet thread, however many there are", () => {
    const quiet = Array.from({ length: 40 }, (_, index) => thread(`q${index}`, { state: "quiet" }));
    const scene = sceneOf(quiet, { scope: "all" });
    expect(scene.nodes).toHaveLength(42);
    expect(scene.clusters).toMatchObject([{ count: 40 }]);
    expect(scene.clusters[0]!.memberIds).toHaveLength(41);
  });

  it("keeps the ancestors of a match as context, without counting them", () => {
    const scene = sceneOf(
      [
        thread("root"),
        thread("middle", { state: "settled", parentKey: "root" }),
        thread("child", { parentKey: "middle", rootKey: "root", ...on(PRO) }),
        thread("sibling", { parentKey: "root" }),
      ],
      { accountKey: PRO.key },
    );
    expect(ids(scene).filter((id) => id.startsWith("thread:"))).toEqual([
      "thread:child",
      "thread:middle",
      "thread:root",
    ]);
    expect(
      scene.nodes
        .filter(({ context }) => context)
        .map(({ id }) => id)
        .toSorted(),
    ).toEqual(["account:laptop:work", "provider:codex", "thread:middle", "thread:root"]);
    expect(scene.matching).toBe(1);
    expect(scene.clusterById.get(`account:${WORK.key}`)).toMatchObject({
      count: 0,
    });
  });

  it("keeps work on another account in the cluster it runs in, tied to its parent", () => {
    const scene = sceneOf([
      thread("root"),
      thread("child", { state: "needsYou", parentKey: "root", isSubagent: true, ...on(PRO) }),
      thread("local", { parentKey: "root" }),
    ]);
    expect(nodeOf(scene, "thread:child")).toMatchObject({
      clusterId: `account:${PRO.key}`,
      parentId: "thread:root",
      crossAccountLabel: "Claude Pro",
    });
    expect(scene.clusterById.get(`account:${PRO.key}`)?.memberIds).toEqual([
      `account:${PRO.key}`,
      "thread:child",
    ]);
    expect(edgeIds(scene)).toEqual([
      "account:laptop:work>thread:root",
      "provider:claudeAgent>account:laptop:pro",
      "provider:codex>account:laptop:work",
      "thread:root>thread:child",
      "thread:root>thread:local",
    ]);
    expect(edgeTo(scene, "thread:child")).toMatchObject({
      kind: "delegation",
      crossAccount: true,
      crossProject: false,
      working: false,
    });
    expect(edgeTo(scene, "thread:local")).toMatchObject({ kind: "lineage", crossAccount: false });
    expect(nodeOf(scene, "provider:claudeAgent")).toMatchObject({
      activeCount: 1,
      accountCount: 1,
      state: "needsYou",
    });
  });

  it("clusters by project in projects mode, with edges between them", () => {
    const scene = sceneOf(
      [
        thread("root"),
        thread("local", { parentKey: "root", ...on(PRO) }),
        thread("away", { parentKey: "root", project: SITE }),
        thread("idle", { state: "quiet", project: { key: "laptop:old", label: "Old" } }),
      ],
      { mode: "projects", scope: "all", accounts: [WORK, PRO, BUILD] },
    );
    expect(scene.clusters).toMatchObject([
      {
        id: "project:laptop:app",
        hubId: "project:laptop:app",
        providerId: null,
      },
      { id: "project:laptop:old" },
      { id: "project:laptop:site", count: 1 },
    ]);
    expect(nodeOf(scene, "project:laptop:app").accountCount).toBe(2);
    expect(nodeOf(scene, "thread:away").clusterId).toBe("project:laptop:site");
    expect(edgeIds(scene)).toEqual([
      "project:laptop:app>thread:root",
      "project:laptop:old>thread:idle",
      "thread:root>thread:away",
      "thread:root>thread:local",
    ]);
    expect(edgeTo(scene, "thread:away")).toMatchObject({ kind: "lineage", crossProject: true });
    expect(edgeTo(scene, "thread:local")).toMatchObject({
      crossProject: false,
      crossAccount: true,
    });
  });

  it("makes work with no loaded parent a root of its own", () => {
    const scene = sceneOf([
      thread("lost", { parentKey: "gone", ...on(PRO) }),
      thread("below", { parentKey: "lost", rootKey: "gone", ...on(PRO) }),
    ]);
    expect(nodeOf(scene, "thread:lost")).toMatchObject({
      satellite: true,
      crossAccountLabel: null,
      parentId: `account:${PRO.key}`,
    });
    expect(nodeOf(scene, "thread:below").parentId).toBe("thread:lost");
    expect(edgeTo(scene, "thread:lost")).toMatchObject({ kind: "membership", working: true });
  });

  it("breaks parent loops into roots, and keeps what hangs from them", () => {
    const scene = sceneOf([
      thread("a", { parentKey: "b" }),
      thread("b", { parentKey: "a" }),
      thread("self", { parentKey: "self" }),
      thread("under", { parentKey: "a" }),
    ]);
    const hub = `account:${WORK.key}`;
    expect(edgeIds(scene)).toEqual([
      `${hub}>thread:a`,
      `${hub}>thread:b`,
      `${hub}>thread:self`,
      "provider:codex>account:laptop:work",
      "thread:a>thread:under",
    ]);
  });

  it("names the machine when two machines have an account of that name", () => {
    const other = account("desktop:work", WORK.label, CODEX, DESKTOP);
    const scene = sceneOf([thread("root"), thread("child", { parentKey: "root", ...on(other) })]);
    expect(scene.clusters.map(({ label }) => label)).toEqual([
      "Codex Work · Desktop",
      "Codex Work · Laptop",
    ]);
    expect(nodeOf(scene, "thread:child").crossAccountLabel).toBe("Codex Work · Desktop");
  });
});

describe("buildConstellationScene cache", () => {
  const threads = [thread("a", { title: "First" }), thread("b", { state: "failed" })];
  const accounts = [WORK, PRO];
  const build = (
    nextThreads: ReadonlyArray<CombThread>,
    nextAccounts: ReadonlyArray<CombAccount> = accounts,
  ) => sceneOf(nextThreads, { scope: "all", accounts: nextAccounts });

  it("returns the last scene for fresh arrays with the same facts", () => {
    const scene = build(threads);
    expect(build(structuredClone(threads), structuredClone(accounts))).toBe(scene);
    const empty = sceneOf([], { mode: "projects" });
    expect(sceneOf([], { mode: "projects" })).toBe(empty);
  });

  it.each<Partial<CombThread>>([
    { title: "Renamed" },
    { state: "needsYou" },
    { activityAt: 5 },
    { limitStopped: true },
    // Nothing on the map draws these, but the inspector reads them from the node.
    { prSummary: { open: 1, draft: 0, merged: 0, closed: 0, total: 1 } },
    { model: { key: "gpt", label: "GPT Renamed" } },
  ])("builds again when a thread changes: %o", (patch) => {
    const scene = build(threads);
    const next = build([{ ...threads[0]!, ...patch }, threads[1]!]);
    expect(next).not.toBe(scene);
    expect(nodeOf(next, "thread:a").thread).toMatchObject(patch);
  });

  it("builds again when an account, a filter or the mode changes", () => {
    const scene = build(threads);
    const renamed = build(threads, [WORK, { ...PRO, label: "Renamed" }]);
    expect(nodeOf(renamed, `account:${PRO.key}`).label).toBe("Renamed");
    expect(sceneOf(threads, { accounts })).not.toBe(scene);
    expect(sceneOf(threads, { scope: "all", accounts, mode: "projects" }).mode).toBe("projects");
  });
});

describe("fleet map triage", () => {
  const threadIds = (nodes: ReadonlyArray<MapNode>) => nodes.map(({ key }) => key);

  it("matches only blocked work and requests in Urgent, with ancestors as context", () => {
    const threads = [
      thread("parent", { state: "settled" }),
      thread("asks", { state: "needsYou", parentKey: "parent", ...on(PRO), project: SITE }),
      thread("broke", { state: "failed" }),
      thread("busy"),
      thread("news", { state: "unread" }),
      thread("idle", { state: "quiet" }),
    ];
    const accounts = [WORK, PRO, MAX, BUILD];
    const scene = sceneOf(threads, { scope: "urgent", accounts });
    expect(scene.matching).toBe(2);
    // No idle Max or Grok account.
    expect(ids(scene)).toEqual([
      "account:laptop:pro",
      "account:laptop:work",
      "provider:claudeAgent",
      "provider:codex",
      "thread:asks",
      "thread:broke",
      "thread:parent",
    ]);
    expect(nodeOf(scene, "thread:parent").context).toBe(true);
    expect(threadIds(orderedUrgentNodes(scene.nodes))).toEqual(["asks", "broke"]);

    const projects = sceneOf(threads, { scope: "urgent", mode: "projects", accounts });
    expect(projects.matching).toBe(2);
    expect(projects.clusters.map(({ id }) => id)).toEqual([
      "project:laptop:app",
      "project:laptop:site",
    ]);
    expect(sceneOf([thread("busy")], { scope: "urgent", accounts }).nodes).toEqual([]);

    // Filtering to a provider in urgent scope must not seed its idle sibling accounts.
    const filteredProvider = sceneOf([thread("asks", { state: "needsYou", ...on(PRO) })], {
      scope: "urgent",
      providerKey: PRO.provider.key,
      accounts: [PRO, MAX],
    });
    expect(filteredProvider.nodes.map(({ id }) => id).toSorted()).toEqual([
      `account:${PRO.key}`,
      `provider:${PRO.provider.key}`,
      "thread:asks",
    ]);
  });

  it("orders urgent work as Pulse does, leaving context out", () => {
    const threads = [
      thread("failed-new", { state: "failed", activityAt: 90 }),
      thread("failed-old", { state: "failed", activityAt: 10 }),
      thread("limit-b", { state: "failed", activityAt: 5, limitStopped: true }),
      thread("limit-a", { state: "failed", activityAt: 5, limitResetAt: "2026-01-01T00:00:00Z" }),
      thread("limit-new", { state: "failed", activityAt: 7, limitStopped: true }),
      thread("asks-old", { state: "needsYou", activityAt: 1 }),
      thread("asks-new", { state: "needsYou", activityAt: 2 }),
      thread("busy", { activityAt: 99 }),
    ];
    const expected = [
      "asks-new",
      "asks-old",
      "limit-new",
      "limit-a",
      "limit-b",
      "failed-new",
      "failed-old",
    ];
    expect(threadIds(orderedUrgentNodes(sceneOf(threads).nodes))).toEqual(expected);
    const { needsYou, blocked } = buildFleetPulse(
      sliceComb({ threads, cut: BUILT_IN_CUTS[0]!, query: "", state: null, now: 0 }),
      false,
    );
    expect([...needsYou, ...blocked].map(({ key }) => key)).toEqual(expected);

    // An urgent parent on another account is only context under an account filter.
    const filtered = sceneOf(
      [thread("root", { state: "failed" }), thread("child", { parentKey: "root", ...on(PRO) })],
      { accountKey: PRO.key },
    );
    expect(nodeOf(filtered, "thread:root").context).toBe(true);
    expect(orderedUrgentNodes(filtered.nodes)).toEqual([]);
  });

  it("goes to the next urgent node and around to the first", () => {
    const urgent = orderedUrgentNodes(
      sceneOf(["a", "b", "c"].map((key) => thread(key, { state: "needsYou" }))).nodes,
    );
    const after = (selectedId: string | null, nodes = urgent) =>
      nextUrgentNode(nodes, selectedId)?.key ?? null;
    expect(
      [null, "thread:gone", "thread:a", "thread:b", "thread:c"].map((id) => after(id)),
    ).toEqual(["a", "a", "b", "c", "a"]);
    expect(after("thread:a", urgent.slice(0, 1))).toBe("a");
    expect(after("thread:a", [])).toBeNull();
  });
});

describe("fleet map graph", () => {
  const threads = [
    thread("root"),
    thread("child", { parentKey: "root", ...on(PRO) }),
    thread("grandchild", { parentKey: "child", rootKey: "root", ...on(PRO) }),
    thread("sibling", { state: "needsYou", parentKey: "root" }),
    thread("other", { ...on(MAX) }),
  ];
  const scene = sceneOf(threads);

  it("follows a node up to its provider and down to all its work, leaving siblings out", () => {
    const lineage = connectedLineage(scene, "thread:child");
    expect([...(lineage?.nodes ?? [])].toSorted()).toEqual([
      "account:laptop:work",
      "provider:codex",
      "thread:child",
      "thread:grandchild",
      "thread:root",
    ]);
    expect(lineage?.edges.size).toBe(4);
    expect(connectedLineage(scene, "thread:gone")).toBeNull();
  });

  it("does not loop on edges that form a cycle", () => {
    const edge = edgeTo(scene, "thread:child")!;
    const back = { ...edge, id: "back", from: edge.to, to: edge.from };
    const cyclic = { nodes: scene.nodes, edges: [edge, back] };
    expect(connectedLineage(cyclic, "thread:child")?.edges).toEqual(new Set([edge.id, "back"]));
  });

  it("lists direct neighbors, hubs first and then the most urgent", () => {
    expect(
      connectedNeighbors(scene, "thread:root").map(({ node, direction }) => [node.id, direction]),
    ).toEqual([
      ["account:laptop:work", "parent"],
      ["thread:sibling", "child"],
      ["thread:child", "child"],
    ]);
    expect(connectedNeighbors(scene, "thread:gone")).toEqual([]);
  });

  it("hides whole clusters, and a provider once none of its accounts is left", () => {
    const one = visibleNodeIds(scene, new Set([`account:${PRO.key}`]));
    expect(one.has("thread:child")).toBe(false);
    expect(one.has("provider:claudeAgent")).toBe(true);
    const both = visibleNodeIds(scene, new Set([`account:${PRO.key}`, `account:${MAX.key}`]));
    expect([...both].toSorted()).toEqual([
      "account:laptop:work",
      "provider:codex",
      "thread:root",
      "thread:sibling",
    ]);
    expect(visibleBounds(scene, visibleNodeIds(scene, new Set()))).toEqual(scene.bounds);
    expect(visibleBounds(scene, both).width).toBeLessThan(scene.bounds.width);
    expect(visibleBounds(scene, new Set())).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it("ranks titles before other facts, with hubs first among equals", () => {
    const map = sceneOf([
      thread("1", { title: "Fix the claude login" }),
      thread("2", { title: "Claude" }),
      thread("3", { title: "Claude hooks" }),
      thread("4", { title: "Unrelated", ...on(PRO) }),
    ]);
    expect(searchMapNodes(map, "  CLAUDE ").map(({ id }) => id)).toEqual([
      "provider:claudeAgent",
      "thread:2",
      "account:laptop:pro",
      "thread:3",
      "thread:1",
      "thread:4",
    ]);
    expect(searchMapNodes(map, "login fix").map(({ id }) => id)).toEqual(["thread:1"]);
    expect(searchMapNodes(map, "unrelated gpt app").map(({ id }) => id)).toEqual(["thread:4"]);
    expect(searchMapNodes(map, "claude", [], 2)).toHaveLength(2);
    expect(searchMapNodes(map, " ")).toEqual([]);
    const many = Array.from({ length: 12 }, (_, index) => thread(`many ${index}`));
    expect(searchMapNodes(sceneOf(many), "many")).toHaveLength(8);
  });

  it("offers threads that only the All scope shows, and never settled ones", () => {
    const all = [
      thread("deploy now"),
      thread("deploy later", { state: "quiet" }),
      thread("deploy done", { state: "settled" }),
    ];
    const hits = searchMapNodes(sceneOf(all), "deploy", all);
    expect(hits.map(({ id, requiresAllScope }) => [id, requiresAllScope])).toEqual([
      ["thread:deploy now", false],
      ["thread:deploy later", true],
    ]);
    expect(hits[1]).toMatchObject({ clusterId: `account:${WORK.key}`, state: "quiet" });
    const byProject = searchMapNodes(sceneOf(all, { mode: "projects" }), "later", all);
    expect(byProject[0]).toMatchObject({ clusterId: `project:${APP.key}`, colorKey: APP.key });
  });
});
