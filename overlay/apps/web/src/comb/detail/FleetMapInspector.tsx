/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ArrowRightIcon, XIcon } from "lucide-react";
import type { CSSProperties, KeyboardEvent, ReactNode, Ref } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { prSummaryLabel, shownState } from "../cuts";
import { PULSE_LABELS } from "../labels";
import { StateMark } from "../marks";
import type { CombThread } from "../types";
import { type AccountCapacity, CAPACITY_TONE } from "./accountCapacity";
import { CapacityBar } from "./FleetCharts";
import { FleetMapHubActions, FleetMapThreadActions } from "./FleetMapActions";
import { INSPECTOR_MAX_HEIGHT, type InspectorPosition } from "./fleetMapPlacement";
import type { FleetMapWorkflow, MapNode } from "./fleetMapTypes";

const closeOnEscape = (onClose: () => void) => (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  onClose();
};

export const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export function pullRequestLabel({ prSummary, pullRequests }: CombThread): string | null {
  if (prSummary !== undefined && prSummary.total > 0) return prSummaryLabel(prSummary);
  return pullRequests > 0 ? counted(pullRequests, "pull request") : null;
}

export function Fact({
  label,
  wide = false,
  children,
}: {
  readonly label: string;
  readonly wide?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", wide && "col-span-2")}>
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="text-xs text-foreground">{children}</dd>
    </div>
  );
}

export function Name({ children }: { readonly children: string }) {
  return (
    <span dir={textDirection(children)} className="block truncate">
      {children}
    </span>
  );
}

export function CapacitySummary({
  capacity,
  ready,
}: {
  readonly capacity: AccountCapacity | null;
  readonly ready: boolean;
}) {
  if (capacity === null) {
    return (
      <span className="text-muted-foreground">{ready ? "No limit data" : "Loading limits…"}</span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-2">
      <CapacityBar capacity={capacity} />
      <SharedTooltipTrigger
        label={capacity.detail}
        className="whitespace-pre-line"
        side="top"
        render={
          <span className={cn("min-w-0 truncate tabular-nums", CAPACITY_TONE[capacity.tone])} />
        }
      >
        {capacity.label}
        {capacity.resetsIn === null ? null : (
          <>
            {" · "}
            <span className="sr-only">resets in </span>
            {capacity.resetsIn}
          </>
        )}
      </SharedTooltipTrigger>
    </span>
  );
}

export interface RelatedThread {
  readonly thread: CombThread;
  readonly role: string | null;
}

function RelatedRow({
  thread,
  role,
  onOpen,
  onSelect,
}: {
  readonly thread: CombThread;
  readonly role: string | null;
  readonly onOpen: (thread: CombThread) => void;
  readonly onSelect: (threadKey: string) => void;
}) {
  const state = shownState(thread);
  return (
    <li
      onDoubleClick={() => onOpen(thread)}
      className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 hover:bg-accent/50"
    >
      <StateMark state={state} />
      <span className="sr-only">{PULSE_LABELS[state]}: </span>
      <span
        dir={textDirection(thread.title)}
        className="min-w-0 flex-1 truncate text-xs text-foreground select-none"
      >
        {thread.title}
      </span>
      {role === null ? null : (
        <span className="shrink-0 text-2xs text-muted-foreground">{role}</span>
      )}
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={`Show details for ${thread.title}`}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => {
          // This row goes away with the selection, and its focus must not fall to the page.
          event.currentTarget.closest("section")?.focus({ preventScroll: true });
          onSelect(thread.key);
        }}
      >
        <ArrowRightIcon aria-hidden />
      </Button>
    </li>
  );
}

/** Details of the picked thread while the rail is closed. Floats in the canvas' coordinates. */
export function FleetMapThreadInspector({
  thread,
  parentThread = null,
  childEntries,
  accountLabel,
  capacity,
  ready,
  position,
  maxHeight = INSPECTOR_MAX_HEIGHT,
  workflow,
  ref,
  onOpen,
  onSelectChild,
  onClose,
}: {
  readonly thread: CombThread;
  readonly parentThread?: CombThread | null | undefined;
  readonly childEntries: ReadonlyArray<RelatedThread>;
  readonly accountLabel: string;
  readonly capacity: AccountCapacity | null;
  readonly ready: boolean;
  readonly position: InspectorPosition;
  /**
   * Pass less when the space between the reserved bands is shorter than the default. Once even the
   * header and the footer do not fit, the whole inspector scrolls.
   */
  readonly maxHeight?: number;
  readonly workflow?: FleetMapWorkflow | undefined;
  /** For measuring the height that `computeInspectorPosition` needs. */
  readonly ref?: Ref<HTMLElement>;
  readonly onOpen: (thread: CombThread) => void;
  /** Also goes to the parent. */
  readonly onSelectChild: (threadKey: string) => void;
  readonly onClose: () => void;
}) {
  const state = shownState(thread);
  const pullRequests = pullRequestLabel(thread);
  const { left, top, width } = position;
  const related: ReadonlyArray<RelatedThread> = [
    ...(parentThread === null ? [] : [{ thread: parentThread, role: "Parent" }]),
    ...childEntries,
  ];
  // Below this height, header and footer leave too little room for a second scroll area.
  const singleScroll = maxHeight < 220;

  return (
    <section
      ref={ref}
      aria-label="Thread details"
      tabIndex={-1}
      onKeyDown={closeOnEscape(onClose)}
      style={{ left, top, width, maxHeight }}
      className={cn(
        "absolute z-20 flex flex-col rounded-lg border border-border/50 bg-background/95 shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        singleScroll ? "overflow-x-hidden overflow-y-auto overscroll-contain" : "overflow-hidden",
      )}
    >
      <div className="flex shrink-0 items-center gap-2 px-3 pt-2">
        <StateMark state={state} />
        <span className="flex-1 text-xs text-muted-foreground">{PULSE_LABELS[state]}</span>
        <Button size="icon-xs" variant="ghost-muted" aria-label="Close inspector" onClick={onClose}>
          <XIcon aria-hidden />
        </Button>
      </div>
      <h3
        dir={textDirection(thread.title)}
        className="mx-3 mb-2 line-clamp-2 shrink-0 text-sm font-medium wrap-anywhere text-foreground"
      >
        {thread.title}
      </h3>
      {/* Positioned, or the screen reader text in rows out of sight would stretch the page. */}
      <div
        className={cn(
          "relative px-3 pt-1 pb-3",
          singleScroll ? "shrink-0" : "min-h-0 flex-1 overflow-y-auto overscroll-contain",
        )}
      >
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
          <Fact label="Account" wide>
            <Name>{accountLabel}</Name>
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
        {related.length === 0 ? null : (
          <div className="mt-3">
            <h4 className="text-2xs text-muted-foreground">
              Related threads <span className="tabular-nums">{related.length}</span>
            </h4>
            <ul className="-mx-2 mt-1">
              {related.map((each) => (
                <RelatedRow
                  key={each.thread.key}
                  thread={each.thread}
                  role={each.role}
                  onOpen={onOpen}
                  onSelect={onSelectChild}
                />
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/40 px-3 py-2">
        <FleetMapThreadActions thread={thread} workflow={workflow} />
        <Button size="sm" variant="secondary" className="grow" onClick={() => onOpen(thread)}>
          Open thread
          <ArrowRightIcon aria-hidden />
        </Button>
      </div>
    </section>
  );
}

/** Actions for the picked provider, account or project. */
export function FleetMapBranchBar({
  node,
  workflow,
  label,
  activeCount,
  capacity,
  filtered,
  style,
  onToggleFilter,
  onClose,
}: {
  readonly node: MapNode;
  readonly workflow?: FleetMapWorkflow | undefined;
  readonly label: string;
  readonly activeCount: number;
  readonly capacity: AccountCapacity | null;
  /** The map is already filtered to this hub, so the filter button clears it. */
  readonly filtered: boolean;
  readonly style: CSSProperties;
  readonly onToggleFilter: () => void;
  readonly onClose: () => void;
}) {
  return (
    <section
      aria-label="Cluster actions"
      tabIndex={-1}
      onKeyDown={closeOnEscape(onClose)}
      style={style}
      className="absolute z-20 flex max-w-[calc(100%-2rem)] flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border/50 bg-background/95 px-3 py-2 shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <p className="flex min-w-0 items-center gap-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        <span dir={textDirection(label)} className="max-w-40 truncate font-medium text-foreground">
          {label}
        </span>
        <span>· {activeCount} active</span>
        {capacity === null ? null : (
          <span className={CAPACITY_TONE[capacity.tone]}>· {capacity.label}</span>
        )}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <FleetMapHubActions
          node={node}
          filtered={filtered}
          workflow={workflow}
          onToggleFilter={onToggleFilter}
        />
        <Button size="icon-xs" variant="ghost-muted" aria-label="Close" onClick={onClose}>
          <XIcon aria-hidden />
        </Button>
      </div>
    </section>
  );
}
