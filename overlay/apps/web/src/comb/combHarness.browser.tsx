/* oxlint-disable t3code/no-untranslated-copy -- test fixtures, which no user reads */
import appCss from "../index.css?inline";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as Atom from "effect/reactivity/Atom";
import { type Dispatch, type ReactNode, type SetStateAction, useEffect, useState } from "react";
import { page } from "vite-plus/test/browser";

import { act, render, type Screen } from "../../test/render";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { SidebarProvider } from "../components/ui/sidebar";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";
import { sliceComb } from "./cuts";
import type { CombGlobalSearchInput } from "./search/rank";
import type { CombData } from "./host";
import { CombPanes } from "./CombPanes";
import { combSearch, combSearchFromUrl, combSpotFromSearch } from "./combSearch";
import { COMB_SETTINGS_STORAGE_KEY, useCombSettings } from "./combSettings";
import type { CombCut, CombThread } from "./types";
import type { CombActions } from "./useCombActions";

type Threads = ReadonlyArray<CombThread>;
type SetThreads = Dispatch<SetStateAction<Threads>>;

/** A quiet Codex thread of the project `app` on the laptop. Its keys and labels follow its ref. */
export function makeCombThread(id: string, overrides: Partial<CombThread> = {}): CombThread {
  const ref = overrides.ref ?? {
    environmentId: EnvironmentId.make("laptop"),
    threadId: ThreadId.make(id),
  };
  const key = overrides.key ?? scopedThreadKey(ref);
  const machine = ref.environmentId;
  return {
    key,
    ref,
    title: id,
    state: "quiet",
    unread: overrides.state === "unread",
    project: { key: `${machine}:app`, label: "app" },
    repo: null,
    environment: { key: machine, label: machine.charAt(0).toUpperCase() + machine.slice(1) },
    provider: { key: "codex", label: "Codex" },
    account: { key: `${machine}:codex`, label: "Codex" },
    model: { key: "model-a", label: "Model A" },
    group: null,
    branch: null,
    tags: [],
    parentKey: null,
    rootKey: key,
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
    ...overrides,
  };
}

/** A project in `/repos/<id>`, on the laptop unless told otherwise. */
export function makeCombProject(
  id: string,
  overrides: Partial<EnvironmentProject> = {},
): EnvironmentProject {
  return {
    environmentId: EnvironmentId.make("laptop"),
    id: ProjectId.make(id),
    title: id,
    workspaceRoot: `/repos/${id}`,
    archivedAt: null,
    ...overrides,
  } as unknown as EnvironmentProject;
}

/** Loaded and otherwise empty. `projectsByKey` follows `projects` unless it is given too. */
export function makeCombData(overrides: Partial<CombData> = {}): CombData {
  const projects = overrides.projects ?? [];
  return {
    threads: [],
    projects,
    projectsByKey: new Map(projects.map((each) => [`${each.environmentId}:${each.id}`, each])),
    providers: new Map(),
    availableAccounts: [],
    ready: true,
    now: 0,
    ...overrides,
  };
}

/** The app's own stylesheet, until the stack is disposed. */
export function installAppCss(stack: DisposableStack | AsyncDisposableStack): void {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
}

/**
 * Stores the open cut, and any other part of the stored settings as it is written there, such as
 * `widths` or `expansion`. Disposing clears all of `localStorage`.
 */
export function seedCombSettings(
  stack: DisposableStack | AsyncDisposableStack,
  cut: Partial<CombCut> = {},
  stored: Readonly<Record<string, unknown>> = {},
): void {
  const now: CombCut = {
    id: "now",
    name: "Now",
    groupBy: ["project"],
    filters: [],
    sort: "attention",
    includeSubagents: false,
    includeSettled: false,
    ...cut,
  };
  localStorage.setItem(COMB_SETTINGS_STORAGE_KEY, JSON.stringify({ edits: { now }, ...stored }));
  stack.defer(() => localStorage.clear());
}

/** Puts a value in the app's own registry and keeps it mounted. Returns a way to replace it. */
export function seedAtom<A>(
  stack: DisposableStack | AsyncDisposableStack,
  atom: Atom.Atom<A>,
  value: unknown,
): (next: unknown) => void {
  const node = appAtomRegistry.ensureNode(atom);
  node.setInitialValue(value as A);
  stack.defer(appAtomRegistry.mount(atom));
  return (next) => node.setInitialValue(next as A);
}

export interface CombProvidersProps {
  readonly children: ReactNode;
  /** False leaves the atoms to a registry around it, or to the default one. */
  readonly appRegistry?: boolean;
  /** Whether the app's sidebar starts open. */
  readonly sidebarOpen?: boolean;
}

/** What Comb needs around it, for a suite that renders a part of it alone. */
export function CombProviders({
  children,
  appRegistry = true,
  sidebarOpen = true,
}: CombProvidersProps) {
  const inner = (
    <SidebarProvider defaultOpen={sidebarOpen}>
      <SharedTooltipProvider>{children}</SharedTooltipProvider>
    </SidebarProvider>
  );
  return appRegistry ? <AppAtomRegistryProvider>{inner}</AppAtomRegistryProvider> : inner;
}

export interface CombHarnessProps extends Omit<CombProvidersProps, "children"> {
  /** `threads` are the first ones shown. Later ones come through `onThreads`. */
  readonly data: CombData;
  readonly actions: CombActions;
  readonly onThreads?: (set: SetThreads) => void;
  /** Sizes the box around Comb. */
  readonly className?: string;
  /** Where Comb navigates to. */
  readonly path?: string;
  /** What the machines answer a search with. Without it, free text only narrows the groups. */
  readonly globalSearch?: (query: string) => CombGlobalSearchInput | undefined;
  /** Keeps the search text in state and out of the address. */
  readonly localQuery?: boolean;
}

/** Comb as its page mounts it, over given data in place of the app's own. */
export function CombHarness({
  data: given,
  actions,
  onThreads,
  className = "h-200",
  path = "/",
  localQuery = false,
  globalSearch,
  ...providers
}: CombHarnessProps) {
  const [threads, setThreads] = useState(given.threads);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the setter to the test, which stands for the server outside React
  useEffect(() => onThreads?.(setThreads), [onThreads]);
  const [typed, setTyped] = useState("");
  const navigate = useNavigate();
  const search = combSearchFromUrl(useSearch({ strict: false }));
  const spot = combSpotFromSearch(search);
  const query = localQuery ? typed : (search.q ?? "");
  const settings = useCombSettings("now");
  const data = { ...given, threads };
  const { now } = data;
  const go = (...next: Parameters<typeof combSearch>) =>
    navigate({ to: path, search: combSearch(...next) as never, replace: true });
  return (
    <CombProviders {...providers}>
      <div className={`flex w-full min-w-0 bg-background ${className}`}>
        <CombPanes
          settings={settings}
          slice={sliceComb({
            threads,
            cut: settings.cut,
            state: spot.state,
            query,
            now,
            globalSearch: globalSearch?.(query),
          })}
          spot={spot}
          data={data}
          actions={actions}
          query={query}
          onQuery={(text) => (localQuery ? setTyped(text) : void go("now", spot, text))}
          onGo={(id, next, text) => go(id, next, localQuery ? "" : (text ?? query))}
          onMarkAllRead={() => {}}
        />
      </div>
    </CombProviders>
  );
}

interface MountCombOptions extends Omit<CombHarnessProps, "data" | "onThreads"> {
  readonly data: Partial<CombData>;
  readonly cut?: Partial<CombCut>;
  readonly stored?: Readonly<Record<string, unknown>>;
  /** The first address, with its search. `path` alone unless given. */
  readonly router?: string;
  readonly viewport?: readonly [width: number, height: number];
  /** Puts more around the harness, such as a registry with values of its own. */
  readonly wrap?: (harness: ReactNode) => ReactNode;
}

export interface MountedComb {
  readonly screen: Screen;
  /** Changes the threads as the app would, without waiting for React. */
  readonly setThreads: SetThreads;
  /** Changes the threads and waits until they are drawn. */
  readonly updateThreads: (next: SetStateAction<Threads>) => Promise<void>;
}

/**
 * Styles, settings, viewport and Comb itself, all owned by the caller's stack. Seed atoms and
 * spies on that stack first. What it defers afterwards runs while Comb is still mounted.
 */
export async function mountComb(
  stack: AsyncDisposableStack,
  {
    data,
    cut,
    stored,
    path = "/",
    router = path,
    viewport = [1400, 900],
    wrap = (harness) => harness,
    ...props
  }: MountCombOptions,
): Promise<MountedComb> {
  seedCombSettings(stack, cut, stored);
  installAppCss(stack);
  let set: SetThreads = () => {};
  const onThreads = (next: SetThreads) => {
    set = next;
  };
  const setThreads: SetThreads = (next) => set(next);
  await page.viewport(...viewport);
  const harness = (
    <CombHarness {...props} data={makeCombData(data)} path={path} onThreads={onThreads} />
  );
  const screen = stack.use(await render(wrap(harness), { router }));
  return { screen, setThreads, updateThreads: (next) => act(() => setThreads(next)) };
}

/** The outline's tree, its rows, and where the keys stand in it. */
export function combOutline(screen: Screen) {
  const tree = screen.getByRole("tree");
  return {
    tree,
    row: (name: string | RegExp) => screen.getByRole("treeitem", { name }),
    focusTree: () => (tree.element() as HTMLElement).focus(),
    /** The text of the row the keys stand on. */
    cursor: () =>
      document.getElementById(tree.element().getAttribute("aria-activedescendant") ?? "")
        ?.textContent ?? null,
  };
}

/** The key of the open thread, read from the address. */
export const openCombThread = (screen: Screen): string | null =>
  (screen.router!.state.location.search as { t?: string }).t ?? null;
