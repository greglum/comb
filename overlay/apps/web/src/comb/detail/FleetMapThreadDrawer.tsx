/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ArrowRightIcon, ChevronLeftIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { shownState } from "../cuts";
import { PULSE_LABELS } from "../labels";
import { StateMark } from "../marks";
import type { CombThread } from "../types";
import { type AccountCapacity, CAPACITY_TONE } from "./accountCapacity";
import { FleetMapThreadActions, neighborRoleLabel } from "./FleetMapActions";
import { FleetMapThreadGithubBadge } from "./FleetMapGithubInfo";
import type { NeighborEntry } from "./fleetMapGraph";
import { CapacitySummary, counted, Fact, Name, pullRequestLabel } from "./FleetMapInspector";
import type { NodeInfoProps } from "./FleetMapRail";
import type { FleetMapWorkflow, MapNode, ThreadGithubSignal } from "./fleetMapTypes";

export function Dot({ color }: { readonly color: string }) {
  return (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
    />
  );
}

export function NeighborList({
  neighbors,
  colorOf,
  onPick,
}: {
  readonly neighbors: ReadonlyArray<NeighborEntry>;
  readonly colorOf: (node: MapNode) => string;
  readonly onPick: (node: MapNode) => void;
}) {
  return (
    <ul className="-mx-2 mt-1">
      {neighbors.map((entry) => {
        const { node, edge } = entry;
        const role = neighborRoleLabel(entry);
        return (
          <li key={edge.id}>
            <button
              type="button"
              onClick={() => onPick(node)}
              className="group flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-start outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {node.thread === null ? (
                <Dot color={colorOf(node)} />
              ) : (
                <>
                  <StateMark state={shownState(node.thread)} />
                  <span className="sr-only">{PULSE_LABELS[shownState(node.thread)]}: </span>
                </>
              )}
              <span
                dir={textDirection(node.label)}
                className="min-w-0 flex-1 truncate text-xs text-foreground"
              >
                {node.label}
              </span>
              {role === null ? null : (
                <span className="shrink-0 text-2xs text-muted-foreground">{role}</span>
              )}
              <ArrowRightIcon
                aria-hidden
                className="size-3 shrink-0 text-muted-foreground opacity-60 group-hover:opacity-100"
              />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function Neighbors({
  neighbors,
  limit = Infinity,
  colorOf,
  onPick,
}: {
  readonly neighbors: ReadonlyArray<NeighborEntry>;
  readonly limit?: number;
  readonly colorOf: (item: MapNode) => string;
  readonly onPick: (node: MapNode) => void;
}) {
  if (neighbors.length === 0) return null;
  return (
    <div className="mt-3">
      <h4 className="text-2xs text-muted-foreground">
        Neighbors <span className="tabular-nums">({neighbors.length})</span>
      </h4>
      <NeighborList neighbors={neighbors.slice(0, limit)} colorOf={colorOf} onPick={onPick} />
      {neighbors.length > limit ? (
        <p className="text-2xs text-muted-foreground tabular-nums">
          {neighbors.length - limit} more on the map
        </p>
      ) : null}
    </div>
  );
}

export function InfoHeader({
  mark,
  children,
  onClose,
}: {
  readonly mark: ReactNode;
  readonly children: ReactNode;
  readonly onClose: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2 px-3 py-1">
      {mark}
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{children}</span>
      <Button size="icon-xs" variant="ghost-muted" aria-label="Clear selection" onClick={onClose}>
        <XIcon aria-hidden />
      </Button>
    </div>
  );
}

export const INFO_BODY = "relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3";

/** The same thread as facts in the rail, for a map without live chats. */
export function ThreadInfo({
  thread,
  neighbors,
  accountLabel,
  capacity,
  ready,
  workflow,
  githubSignal,
  colorOf,
  onOpenThread,
  onPickNode,
  onClose,
}: NodeInfoProps & {
  readonly thread: CombThread;
  readonly colorOf: (item: MapNode) => string;
}) {
  const state = shownState(thread);
  const pullRequests = pullRequestLabel(thread);
  return (
    <>
      <InfoHeader mark={<StateMark state={state} />} onClose={onClose}>
        {PULSE_LABELS[state]}
      </InfoHeader>
      <div className={INFO_BODY}>
        <h3
          dir={textDirection(thread.title)}
          className="mb-2 line-clamp-2 text-sm font-medium wrap-anywhere text-foreground"
        >
          {thread.title}
        </h3>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
          <Fact label="Account" wide>
            <Name>{accountLabel ?? thread.account.label}</Name>
            <CapacitySummary capacity={capacity} ready={ready} />
          </Fact>
          <Fact label="Model">
            <Name>{thread.model.label}</Name>
          </Fact>
          <Fact label="Project">
            <Name>{thread.project.label}</Name>
          </Fact>
          {pullRequests === null ? null : <Fact label="Pull requests">{pullRequests}</Fact>}
          {thread.runningSubagents > 0 ? (
            <Fact label="Subagents">{counted(thread.runningSubagents, "running subagent")}</Fact>
          ) : null}
        </dl>
        <div className="mt-2 empty:hidden">
          <FleetMapThreadGithubBadge signal={githubSignal} />
        </div>
        <Neighbors neighbors={neighbors} colorOf={colorOf} onPick={onPickNode} />
      </div>
      <div className="flex shrink-0 flex-col gap-2 border-t border-border/40 px-3 py-2">
        <Button
          size="sm"
          variant="secondary"
          className="w-full"
          onClick={() => onOpenThread(thread)}
        >
          Open thread
          <ArrowRightIcon aria-hidden />
        </Button>
        <FleetMapThreadActions thread={thread} workflow={workflow} />
      </div>
    </>
  );
}

/** From this width on, the drawer sits beside the map instead of over it. */
const DRAWER_DOCK_BREAKPOINT = 1000;
/** Below this it covers the whole map. */
const DRAWER_SHEET_BREAKPOINT = 760;

export interface DrawerLayout {
  readonly mode: "docked" | "overlay" | "sheet";
  readonly width: number;
}

/** Null is a pane that is not measured yet. */
export function drawerLayout(paneWidth: number | null): DrawerLayout {
  if (paneWidth === null || paneWidth >= DRAWER_DOCK_BREAKPOINT)
    return { mode: "docked", width: 440 };
  if (paneWidth >= DRAWER_SHEET_BREAKPOINT) return { mode: "overlay", width: 400 };
  return { mode: "sheet", width: 440 };
}

const DRAWER_CLASS: Readonly<Record<DrawerLayout["mode"], string>> = {
  docked: "w-[440px] shrink-0 border-l border-border/40 bg-background",
  overlay:
    "absolute inset-y-0 right-0 z-30 w-[400px] max-w-[90%] border-l border-border/50 bg-background shadow-sm",
  sheet: "absolute inset-0 z-30 bg-background",
};

/** The picked thread, live, in the place of the rail. Key it by thread, so each one starts over. */
export function FleetMapThreadDrawer({
  thread,
  layout,
  accountLabel,
  capacity,
  neighbors,
  githubSignal,
  workflow,
  colorOf,
  renderThreadPreview,
  onOpenThread,
  onPickNode,
  onBackToClusters,
  onClose,
}: {
  readonly thread: CombThread;
  readonly layout: DrawerLayout["mode"];
  readonly accountLabel: string;
  readonly capacity: AccountCapacity | null;
  readonly neighbors: ReadonlyArray<NeighborEntry>;
  readonly githubSignal?: ThreadGithubSignal | undefined;
  readonly workflow?: FleetMapWorkflow | undefined;
  readonly colorOf: (node: MapNode) => string;
  readonly renderThreadPreview: (thread: CombThread) => ReactNode;
  readonly onOpenThread: (thread: CombThread) => void;
  readonly onPickNode: (node: MapNode) => void;
  readonly onBackToClusters: () => void;
  readonly onClose: () => void;
}) {
  const [neighborsOpen, setNeighborsOpen] = useState(false);
  const neighborsId = useId();
  const asideRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus into the covering sheet when the map behind it becomes inert
  useEffect(() => {
    if (layout !== "sheet") return;
    if (asideRef.current?.contains(document.activeElement)) return;
    closeRef.current?.focus({ preventScroll: true });
  }, [layout]);
  const statusRef = useRef<HTMLDivElement>(null);
  const focusedActionRef = useRef<Element | null>(null);
  // Before paint, since the app sends a lost focus elsewhere on the next frame.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the DOM focus in the drawer when the focused action goes away, as Settle does on a thread that stays on the map
  useLayoutEffect(() => {
    if (focusedActionRef.current?.isConnected !== false) return;
    focusedActionRef.current = null;
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body) return;
    // Not a button, since an Enter still held from the action would press it.
    statusRef.current?.focus({ preventScroll: true });
  });
  const state = shownState(thread);
  return (
    <aside
      ref={asideRef}
      aria-label="Thread preview"
      data-map-chat=""
      className={cn("flex flex-col", DRAWER_CLASS[layout])}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 px-3">
        <Button size="xs" variant="ghost-muted" onClick={onBackToClusters}>
          <ChevronLeftIcon aria-hidden />
          Clusters
        </Button>
        <SharedTooltipTrigger
          label={thread.title}
          side="bottom"
          render={
            <h2
              dir={textDirection(thread.title)}
              className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
            />
          }
        >
          {thread.title}
        </SharedTooltipTrigger>
        <Button
          ref={closeRef}
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Close thread preview"
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      <div
        ref={statusRef}
        role="group"
        aria-label={`Thread status: ${PULSE_LABELS[state]}`}
        tabIndex={-1}
        className="flex min-w-0 shrink-0 items-center gap-2 px-3 pb-2 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <StateMark state={state} />
        <span className="shrink-0">{PULSE_LABELS[state]}</span>
        <span className="min-w-0 truncate">· {accountLabel}</span>
        <span className="min-w-0 truncate">· {thread.model.label}</span>
        {capacity === null ? null : (
          <SharedTooltipTrigger
            label={capacity.detail}
            className="whitespace-pre-line"
            side="bottom"
            render={<span className={cn("shrink-0 tabular-nums", CAPACITY_TONE[capacity.tone])} />}
          >
            · {capacity.label}
          </SharedTooltipTrigger>
        )}
      </div>
      <div
        onFocus={({ target }) => {
          focusedActionRef.current = target;
        }}
        onBlur={({ target }) => {
          // It is still the active element when only the window lost the focus.
          if (document.activeElement !== target) focusedActionRef.current = null;
        }}
        className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/40 px-3 pb-2"
      >
        <FleetMapThreadActions thread={thread} workflow={workflow} />
        <Button size="xs" variant="secondary" onClick={() => onOpenThread(thread)}>
          Open full
          <ExternalLinkIcon aria-hidden />
        </Button>
        {neighbors.length === 0 ? null : (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={neighborsOpen}
            aria-controls={neighborsOpen ? neighborsId : undefined}
            onClick={() => setNeighborsOpen(!neighborsOpen)}
          >
            Neighbors ({neighbors.length})
          </Button>
        )}
      </div>
      {neighborsOpen && neighbors.length > 0 ? (
        <div
          id={neighborsId}
          className="relative max-h-40 shrink-0 overflow-y-auto overscroll-contain border-b border-border/40 px-3 py-2"
        >
          <NeighborList neighbors={neighbors} colorOf={colorOf} onPick={onPickNode} />
        </div>
      ) : null}
      {githubSignal === undefined ? null : (
        <div className="shrink-0 px-3 py-2 empty:hidden">
          <FleetMapThreadGithubBadge signal={githubSignal} />
        </div>
      )}
      <div
        data-comb-chat=""
        data-side-chat-pane=""
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {renderThreadPreview(thread)}
      </div>
    </aside>
  );
}
