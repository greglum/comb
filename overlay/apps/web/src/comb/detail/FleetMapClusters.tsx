/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { CrosshairIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { CAPACITY_TONE } from "./accountCapacity";
import type { ClusterMode, HubCapacities, HubCapacity, MapCluster } from "./fleetMapTypes";

export const HEADING = "text-sm font-medium text-foreground";

function ClusterRow({
  cluster,
  shown,
  selected,
  color,
  capacity,
  onToggle,
  onInspect,
}: {
  readonly cluster: MapCluster;
  readonly shown: boolean;
  readonly selected: boolean;
  readonly color: string;
  readonly capacity: HubCapacity | undefined;
  readonly onToggle: () => void;
  readonly onInspect: () => void;
}) {
  const { label, count } = cluster;
  const threads = `${count} ${count === 1 ? "thread" : "threads"}`;
  const remaining = capacity === undefined ? null : `${Math.round(capacity.remainingPct)}%`;
  return (
    <li className="group/cluster flex items-center gap-1">
      <button
        type="button"
        aria-pressed={shown}
        aria-label={`${label} visibility`}
        // The label takes the place of what the row shows, so the numbers are said here.
        aria-description={remaining === null ? threads : `${remaining} remaining, ${threads}`}
        onClick={onToggle}
        className={cn(
          "flex h-8 min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-start transition-[opacity,background-color] duration-120 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none",
          selected && "bg-foreground/10",
        )}
      >
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={shown ? { backgroundColor: color } : { border: `1.5px solid ${color}` }}
        />
        <span
          dir={textDirection(label)}
          className={cn(
            "min-w-0 flex-1 truncate text-xs",
            shown ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {label}
        </span>
        {capacity === undefined ? null : (
          <span
            className={cn(
              "w-9 shrink-0 text-right text-xs tabular-nums",
              CAPACITY_TONE[capacity.tone],
            )}
          >
            {remaining}
            <span className="sr-only"> remaining</span>
          </span>
        )}
        <span className="w-6 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
          {count}
        </span>
      </button>
      <span className="flex opacity-0 transition-opacity group-focus-within/cluster:opacity-100 group-hover/cluster:opacity-100 pointer-coarse:opacity-100 [@media(hover:none)]:opacity-100">
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={`Go to ${label}`}
          title={`Go to ${label}`}
          onClick={onInspect}
        >
          <CrosshairIcon aria-hidden className="size-3.5" />
        </Button>
      </span>
    </li>
  );
}

/** The clusters of the map. A row shows or hides its cluster, and its trailing button goes there. */
export function FleetMapClusters({
  mode,
  clusters,
  hiddenClusterIds,
  hubCapacities,
  selectedId,
  colorOf,
  onToggleCluster,
  onToggleAll,
  onPickCluster,
}: {
  readonly mode: ClusterMode;
  readonly clusters: ReadonlyArray<MapCluster>;
  /** Also holds those of the other mode, which count for nothing here. */
  readonly hiddenClusterIds: ReadonlySet<string>;
  readonly hubCapacities?: HubCapacities | undefined;
  readonly selectedId: string | null;
  readonly colorOf: (cluster: MapCluster) => string;
  readonly onToggleCluster: (clusterId: string) => void;
  readonly onToggleAll: (visible: boolean) => void;
  readonly onPickCluster: (cluster: MapCluster) => void;
}) {
  const hidden = clusters.filter(({ id }) => hiddenClusterIds.has(id)).length;
  return (
    <section aria-label="Clusters" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 py-2">
        <h2 className={HEADING}>Clusters</h2>
        <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
          {mode === "accounts" ? "By account" : "By project"}
        </span>
        <div role="group" aria-label="Cluster visibility" className="flex shrink-0 items-center">
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={hidden === 0}
            onClick={() => onToggleAll(true)}
          >
            All
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={hidden === clusters.length}
            onClick={() => onToggleAll(false)}
          >
            None
          </Button>
        </div>
      </div>
      {/* Positioned, or the screen reader text in rows out of sight would stretch the page. */}
      <ul className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-2">
        {clusters.map((cluster) => (
          <ClusterRow
            key={cluster.id}
            cluster={cluster}
            shown={!hiddenClusterIds.has(cluster.id)}
            selected={selectedId === cluster.hubId}
            color={colorOf(cluster)}
            capacity={mode === "accounts" ? hubCapacities?.get(cluster.id) : undefined}
            onToggle={() => onToggleCluster(cluster.id)}
            onInspect={() => onPickCluster(cluster)}
          />
        ))}
      </ul>
    </section>
  );
}
