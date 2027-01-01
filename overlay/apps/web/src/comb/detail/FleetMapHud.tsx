/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import {
  ArrowRightIcon,
  CalendarDaysIcon,
  MinusIcon,
  PanelRightOpenIcon,
  PlusIcon,
} from "lucide-react";
import { useState, type Ref } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { cn } from "../../lib/utils";
import { FleetDates, type DateRange } from "./FleetDates";
import type { ClusterMode, FleetMapScope } from "./fleetMapTypes";

/** The hairline before a group, once the bar has room for its groups side by side. */
const GROUP_DIVIDER = "@[520px]/hud:border-l @[520px]/hud:border-border/40 @[520px]/hud:pl-4";

export const SCOPE_LABELS: Readonly<Record<FleetMapScope, string>> = {
  urgent: "Urgent",
  live: "Live",
  history: "History",
  all: "Open",
};

export function FleetMapFilterHud({
  ref,
  scope,
  mode,
  shown,
  matching,
  clearable,
  urgentCount = 0,
  coveredRight = 0,
  cornerFree = false,
  dates,
  onNextUrgent,
  onScope,
  onMode,
  onClear,
}: {
  readonly ref: Ref<HTMLDivElement>;
  readonly scope: FleetMapScope;
  readonly mode: ClusterMode;
  /** Matching threads in the clusters that are not hidden. */
  readonly shown: number;
  readonly matching: number;
  readonly clearable: boolean;
  /** Matching threads that wait on the user, those in hidden clusters too. */
  readonly urgentCount?: number;
  /** Width on the right covered by an overlay drawer, so the bar wraps clear of it. */
  readonly coveredRight?: number;
  /** No panel button sits in the top right corner. */
  readonly cornerFree?: boolean;
  readonly dates: {
    min: number;
    max: number;
    range: DateRange | null;
    onChange: (next: DateRange | null) => void;
  };
  readonly onNextUrgent?: () => void;
  readonly onScope: (scope: FleetMapScope) => void;
  readonly onMode: (mode: ClusterMode) => void;
  readonly onClear: () => void;
}) {
  const [expanded, setExpanded] = useState(dates.range !== null);
  const reservedRight = coveredRight > 0 ? coveredRight + 24 : cornerFree ? 24 : 72;
  return (
    // The bar spans the map, so only its controls take the pointer and the rest still pans.
    <div
      ref={ref}
      className="pointer-events-none absolute top-3 left-3 z-10 @container/hud flex flex-wrap items-center gap-x-4 gap-y-2"
      style={{ width: `calc(100% - ${reservedRight}px)` }}
    >
      <MapScopes scope={scope} onScope={onScope} />
      <div className={cn("pointer-events-auto flex items-center gap-2", GROUP_DIVIDER)}>
        <span aria-hidden className="hidden text-xs text-muted-foreground @[640px]/hud:inline">
          Group by
        </span>
        <ToggleGroup
          aria-label="Group by"
          variant="default"
          size="sm"
          value={[mode]}
          onValueChange={([next]) => {
            if (next === "accounts" || next === "projects") onMode(next);
          }}
        >
          <Toggle value="accounts">Accounts</Toggle>
          <Toggle value="projects">Projects</Toggle>
        </ToggleGroup>
      </div>
      {urgentCount > 0 && onNextUrgent !== undefined ? (
        <div className={cn("pointer-events-auto flex items-center", GROUP_DIVIDER)}>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Next urgent (${urgentCount})`}
            aria-keyshortcuts="T"
            title="Next urgent (T)"
            onClick={onNextUrgent}
          >
            <ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
            <span className="hidden @[380px]/hud:inline">Next urgent</span>
            <span className="text-(--comb-capacity-ink) tabular-nums">{urgentCount}</span>
          </Button>
        </div>
      ) : null}
      <div className="pointer-events-auto ms-auto flex items-center gap-2">
        <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
          {shown === matching ? matching : `${shown} / ${matching}`}
          {matching === 1 ? " thread" : " threads"}
        </span>
        <Button
          variant={dates.range ? "secondary" : "ghost-muted"}
          size="icon-xs"
          aria-label="Filter by last activity"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <CalendarDaysIcon />
        </Button>
        {clearable ? (
          <Button size="xs" variant="ghost-muted" onClick={onClear}>
            Clear
          </Button>
        ) : null}
      </div>
      {expanded ? (
        <div className="pointer-events-auto flex w-full max-w-2xl items-center gap-3 text-xs text-muted-foreground">
          <span>Last activity</span>
          <FleetDates {...dates} />
        </div>
      ) : null}
    </div>
  );
}

export function FleetMapRailButton({ onOpen }: { readonly onOpen: () => void }) {
  return (
    <div className="absolute top-3 right-3 z-10">
      <SharedTooltipTrigger
        label="Open map panel"
        side="bottom"
        render={
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label="Open map panel"
            onClick={onOpen}
          />
        }
      >
        <PanelRightOpenIcon aria-hidden />
      </SharedTooltipTrigger>
    </div>
  );
}

export function FleetMapZoomHud({
  ref,
  zoomPct,
  tilted,
  coveredRight = 0,
  onZoom,
  onFit,
  onResetTilt,
}: {
  /** For measuring the room that the capacity dock has to leave. */
  readonly ref?: Ref<HTMLDivElement>;
  readonly zoomPct: number;
  readonly tilted: boolean;
  /** Width on the right covered by an overlay drawer, so the zoom buttons stay uncovered. */
  readonly coveredRight?: number;
  readonly onZoom: (factor: number) => void;
  readonly onFit: () => void;
  readonly onResetTilt: () => void;
}) {
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Zoom"
      className="absolute right-3 bottom-3 z-10 flex items-center gap-0.5 rounded-lg border border-border/40 bg-background/90 p-1"
      style={coveredRight > 0 ? { right: coveredRight + 12 } : undefined}
    >
      {tilted ? (
        <SharedTooltipTrigger
          label="Reset 3D tilt"
          side="top"
          render={<Button size="xs" variant="ghost" onClick={onResetTilt} />}
        >
          Reset 3D
        </SharedTooltipTrigger>
      ) : null}
      <SharedTooltipTrigger
        label="Zoom out"
        side="top"
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Zoom out"
            onClick={() => onZoom(1 / 1.25)}
          />
        }
      >
        <MinusIcon aria-hidden />
      </SharedTooltipTrigger>
      <span className="w-10 text-center text-xs text-muted-foreground tabular-nums">
        {zoomPct}%
      </span>
      <SharedTooltipTrigger
        label="Zoom in"
        side="top"
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Zoom in"
            onClick={() => onZoom(1.25)}
          />
        }
      >
        <PlusIcon aria-hidden />
      </SharedTooltipTrigger>
      <span aria-hidden className="mx-0.5 h-3.5 w-px bg-border/40" />
      <SharedTooltipTrigger
        label="Fit map to view"
        side="top"
        render={<Button size="xs" variant="ghost" onClick={onFit} />}
      >
        Fit
      </SharedTooltipTrigger>
    </div>
  );
}

export type EmptyReason = "loading" | "filtered" | "noUrgent" | "inactive" | "none" | "hidden";

export const EMPTY_COPY: Readonly<Record<EmptyReason, string>> = {
  loading: "Loading threads…",
  filtered: "No threads match these filters",
  noUrgent: "Nothing needs you or is blocked right now",
  inactive: "Nothing running, blocked or waiting for you",
  none: "No open threads yet",
  hidden: "All clusters are hidden",
};

/** The map says the same in its live region, so this has no role of its own. */
export function EmptyMap({
  reason,
  narrowed,
  onClear,
  onShowActive,
  onShowAll,
  onShowClusters,
}: {
  readonly reason: EmptyReason;
  /** The scope leaves some open threads out. */
  readonly narrowed: boolean;
  readonly onClear: () => void;
  readonly onShowActive: () => void;
  readonly onShowAll: () => void;
  readonly onShowClusters: () => void;
}) {
  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground *:[button]:pointer-events-auto">
      <p>{EMPTY_COPY[reason]}</p>
      {reason === "filtered" ? (
        <Button size="sm" variant="outline" onClick={onClear}>
          Clear filters
        </Button>
      ) : null}
      {reason === "noUrgent" ? (
        <Button size="sm" variant="outline" onClick={onShowActive}>
          Show live threads
        </Button>
      ) : null}
      {reason === "noUrgent" || reason === "inactive" || (reason === "filtered" && narrowed) ? (
        <Button size="sm" variant="outline" onClick={onShowAll}>
          Show open threads
        </Button>
      ) : null}
      {reason === "hidden" ? (
        <Button size="sm" variant="outline" onClick={onShowClusters}>
          Show all clusters
        </Button>
      ) : null}
    </div>
  );
}

export function MapScopes({
  scope,
  onScope,
}: {
  readonly scope: FleetMapScope;
  readonly onScope: (scope: FleetMapScope) => void;
}) {
  return (
    <ToggleGroup
      aria-label="Threads on the map"
      variant="default"
      size="sm"
      className="pointer-events-auto"
      value={[scope]}
      onValueChange={([next]) => {
        if (next === "urgent" || next === "live" || next === "all" || next === "history")
          onScope(next);
      }}
    >
      <Toggle title="Blocked or waiting for you" value="urgent">
        Urgent
      </Toggle>
      <Toggle title="Running, blocked or waiting for you" value="live">
        {SCOPE_LABELS.live}
      </Toggle>
      <Toggle title="All unsettled threads, including quiet and snoozed work" value="all">
        {SCOPE_LABELS.all}
      </Toggle>
      <Toggle title="All available threads, including settled and archived work" value="history">
        History
      </Toggle>
    </ToggleGroup>
  );
}
