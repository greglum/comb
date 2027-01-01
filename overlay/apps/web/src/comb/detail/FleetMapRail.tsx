/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { PanelRightCloseIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, type Ref, useEffect, useId, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { CombFacetIcon } from "../marks";
import type { CombThread } from "../types";
import type { CombData } from "../host";
import type { AccountCapacity } from "./accountCapacity";
import { FleetMapHubActions } from "./FleetMapActions";
import { FleetMapClusters, HEADING } from "./FleetMapClusters";
import type { MapSearchHit, NeighborEntry } from "./fleetMapGraph";
import { CapacitySummary, counted } from "./FleetMapInspector";
import { FleetMapProjectInsights } from "./FleetMapProjectInsights";
import { Dot, INFO_BODY, InfoHeader, Neighbors, ThreadInfo } from "./FleetMapThreadDrawer";
import type {
  CapacityOf,
  ClusterMode,
  FleetMapWorkflow,
  HubCapacities,
  MapCluster,
  MapNode,
  ProjectGithubSummary,
  ThreadGithubSignal,
} from "./fleetMapTypes";

const HUB_NEIGHBORS = 6;

function SearchBox({
  ref,
  query,
  hits,
  colorOf,
  onQuery,
  onPick,
}: {
  readonly ref: Ref<HTMLInputElement>;
  readonly query: string;
  readonly hits: ReadonlyArray<MapSearchHit>;
  readonly colorOf: (item: MapSearchHit) => string;
  readonly onQuery: (query: string) => void;
  readonly onPick: (hit: MapSearchHit) => void;
}) {
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [cursor, setCursor] = useState(0);
  const open = query.trim() !== "";
  // New data can shorten the list under the cursor.
  const active = Math.min(cursor, hits.length - 1);

  const change = (next: string) => {
    setCursor(0);
    onQuery(next);
  };
  const moveCursor = (next: number) => {
    setCursor(next);
    listRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || !open) return;
    const hit = hits[active];
    if (event.key === "Escape") change("");
    else if (event.key === "Enter" && hit !== undefined) {
      if (!event.repeat) onPick(hit);
    } else if (event.key === "ArrowDown" && hit !== undefined) {
      moveCursor((active + 1) % hits.length);
    } else if (event.key === "ArrowUp" && hit !== undefined) {
      moveCursor((active - 1 + hits.length) % hits.length);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className="relative min-w-0 flex-1">
      <Input
        ref={ref}
        type="search"
        size="sm"
        role="combobox"
        aria-label="Search nodes"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        placeholder="Search nodes…"
        value={query}
        onChange={(event) => change(event.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
      {query === "" ? null : (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Clear search"
          className="absolute inset-y-0 end-0.5 my-auto"
          // The search box keeps the focus.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => change("")}
        >
          <XIcon aria-hidden />
        </Button>
      )}
      {open ? (
        <div className="absolute inset-x-0 top-full z-10 mt-1 -me-8 max-h-96 overflow-y-auto overscroll-contain rounded-lg border border-border/50 bg-popover p-1 text-popover-foreground shadow-sm">
          <ul ref={listRef} id={listId} role="listbox" aria-label="Matching nodes">
            {hits.map((hit, index) => (
              <li
                key={hit.id}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                onMouseDown={(event) => event.preventDefault()}
                onPointerMove={() => setCursor(index)}
                onClick={() => onPick(hit)}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1",
                  index === active && "bg-foreground/10 text-foreground",
                )}
              >
                <Dot color={colorOf(hit)} />
                <span className="min-w-0 flex-1">
                  <span dir={textDirection(hit.label)} className="block truncate text-xs">
                    {hit.label}
                  </span>
                  <span className="block truncate text-2xs text-muted-foreground">
                    {hit.secondary}
                  </span>
                </span>
                {hit.requiresAllScope ? (
                  <span className="shrink-0 text-2xs text-muted-foreground">Open</span>
                ) : null}
              </li>
            ))}
          </ul>
          {hits.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">No matching nodes</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface NodeInfoProps {
  readonly node: MapNode;
  readonly neighbors: ReadonlyArray<NeighborEntry>;
  readonly accountLabel: string | null;
  readonly capacity: AccountCapacity | null;
  readonly ready: boolean;
  /** The map already shows only this hub, so the filter button clears it. */
  readonly filtered: boolean;
  readonly workflow?: FleetMapWorkflow | undefined;
  /** With both, a project also shows what is going on in it. */
  readonly data?: CombData | undefined;
  readonly capacityOf?: CapacityOf | undefined;
  readonly githubSignal?: ThreadGithubSignal | undefined;
  readonly projectGithubSummary?: ProjectGithubSummary | undefined;
  readonly onOpenThread: (thread: CombThread) => void;
  readonly onPickNode: (node: MapNode) => void;
  readonly onToggleFilter: () => void;
  readonly onClose: () => void;
}

const HUB_KIND = { provider: "Provider", account: "Account", project: "Project" } as const;

function HubInfo({
  node,
  kind,
  neighbors,
  capacity,
  ready,
  filtered,
  workflow,
  data,
  capacityOf,
  projectGithubSummary,
  colorOf,
  onPickNode,
  onToggleFilter,
  onClose,
}: NodeInfoProps & {
  readonly kind: keyof typeof HUB_KIND;
  readonly colorOf: (item: MapNode) => string;
}) {
  return (
    <>
      <InfoHeader mark={<Dot color={colorOf(node)} />} onClose={onClose}>
        {HUB_KIND[kind]}
      </InfoHeader>
      <div className={INFO_BODY}>
        <h3
          dir={textDirection(node.label)}
          className="flex items-center gap-1.5 text-sm font-medium text-foreground"
        >
          <CombFacetIcon dimension={kind} value={node.key} providers={data?.providers} />
          <span className="line-clamp-2 wrap-anywhere">{node.label}</span>
        </h3>
        <p className="text-xs text-muted-foreground tabular-nums">
          {node.activeCount} active · {counted(node.totalCount, "thread")}
          {kind === "provider" ? ` · ${counted(node.accountCount, "account")}` : null}
        </p>
        {kind === "account" ? (
          <div className="mt-2 text-xs">
            <CapacitySummary capacity={capacity} ready={ready} />
          </div>
        ) : null}
        <div className="mt-2">
          <FleetMapHubActions
            node={node}
            filtered={filtered}
            workflow={workflow}
            onToggleFilter={onToggleFilter}
          />
        </div>
        {kind === "project" && data !== undefined && capacityOf !== undefined ? (
          <FleetMapProjectInsights
            projectKey={node.key}
            data={data}
            capacityOf={capacityOf}
            githubSummary={projectGithubSummary}
            workflow={workflow}
          />
        ) : null}
        <Neighbors
          neighbors={neighbors}
          limit={HUB_NEIGHBORS}
          colorOf={colorOf}
          onPick={onPickNode}
        />
      </div>
    </>
  );
}

/** The panel at the right of the map: search, the picked node, and the clusters to show. */
/** The `w-[264px]` below. */
export const RAIL_WIDTH = 264;

export function FleetMapRail({
  overlay,
  coversMap = false,
  searchRef,
  query,
  hits,
  info,
  mode,
  clusters,
  hiddenClusterIds,
  hubCapacities,
  colorOf,
  clusterColorOf,
  onQuery,
  onPickHit,
  onToggleCluster,
  onToggleAll,
  onPickCluster,
  onCollapse,
}: {
  /** Drawn over the map on a pane too narrow for both. */
  readonly overlay: boolean;
  /** The overlay leaves no room beside it, so the map behind it is inert. */
  readonly coversMap?: boolean;
  readonly searchRef: Ref<HTMLInputElement>;
  readonly query: string;
  readonly hits: ReadonlyArray<MapSearchHit>;
  readonly info: NodeInfoProps | null;
  readonly mode: ClusterMode;
  readonly clusters: ReadonlyArray<MapCluster>;
  readonly hiddenClusterIds: ReadonlySet<string>;
  readonly hubCapacities?: HubCapacities | undefined;
  readonly colorOf: (item: MapNode | MapSearchHit) => string;
  readonly clusterColorOf: (cluster: MapCluster) => string;
  readonly onQuery: (query: string) => void;
  readonly onPickHit: (hit: MapSearchHit) => void;
  readonly onToggleCluster: (clusterId: string) => void;
  readonly onToggleAll: (visible: boolean) => void;
  readonly onPickCluster: (cluster: MapCluster) => void;
  readonly onCollapse: () => void;
}) {
  const node = info?.node;
  const asideRef = useRef<HTMLElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus into the covering rail when the map behind it becomes inert
  useEffect(() => {
    if (!coversMap) return;
    if (asideRef.current?.contains(document.activeElement)) return;
    // Focus the search input rather than the collapse button so a held Enter cannot close the rail.
    asideRef.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus({
      preventScroll: true,
    });
  }, [coversMap]);
  return (
    <aside
      ref={asideRef}
      aria-label="Map panel"
      className={cn(
        "flex w-[264px] shrink-0 flex-col border-l border-border/40 bg-background",
        overlay &&
          "absolute inset-y-0 right-0 z-30 max-w-[85%] border-l border-border/50 shadow-sm",
      )}
    >
      <div className="relative z-10 flex shrink-0 items-center gap-2 border-b border-border/40 px-3 py-2">
        <SearchBox
          ref={searchRef}
          query={query}
          hits={hits}
          colorOf={colorOf}
          onQuery={onQuery}
          onPick={onPickHit}
        />
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Collapse map panel"
          onClick={onCollapse}
        >
          <PanelRightCloseIcon aria-hidden />
        </Button>
      </div>

      {info === null || node === undefined ? null : (
        <section
          aria-label="Node info"
          className="flex max-h-[55%] min-h-24 shrink-0 flex-col border-b border-border/40"
        >
          <h2 className={cn(HEADING, "shrink-0 px-3 pt-3 pb-2")}>Node info</h2>
          {node.kind === "thread" ? (
            node.thread === null ? null : (
              <ThreadInfo key={node.id} {...info} thread={node.thread} colorOf={colorOf} />
            )
          ) : (
            <HubInfo key={node.id} {...info} kind={node.kind} colorOf={colorOf} />
          )}
        </section>
      )}

      <FleetMapClusters
        mode={mode}
        clusters={clusters}
        hiddenClusterIds={hiddenClusterIds}
        hubCapacities={hubCapacities}
        selectedId={node?.id ?? null}
        colorOf={clusterColorOf}
        onToggleCluster={onToggleCluster}
        onToggleAll={onToggleAll}
        onPickCluster={onPickCluster}
      />
    </aside>
  );
}
