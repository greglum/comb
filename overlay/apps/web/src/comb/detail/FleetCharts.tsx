/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Toggle } from "../../components/ui/toggle";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import type { CombData } from "../host";
import { PULSE_LABELS } from "../labels";
import { StateMark } from "../marks";
import {
  PULSE_STATES,
  type FleetPulseProject,
  type PulseCounts,
  type PulseState,
  type CombState,
  type CombThread,
} from "../types";
import { type AccountCapacity, CAPACITY_FILL } from "./accountCapacity";
import { BentoCard } from "./BentoCard";
import { ProjectPullRequests } from "./ProjectPullRequests";

/**
 * A segment has no shape, and two of the colours can be the same blue in a theme. So Needs you is
 * striped and Working is hollow, beside the solid Unread.
 */
const SEGMENT_FILL: Readonly<Record<PulseState, string>> = {
  needsYou:
    "bg-(--comb-attention-ink) mask-[repeating-linear-gradient(135deg,black_0_3px,rgb(0_0_0/35%)_3px_5px)]",
  failed: "bg-foreground",
  unread: "bg-primary",
  working: "bg-info/20 inset-ring-1 inset-ring-(--comb-working-ink)",
  quiet: "bg-muted-foreground",
};

const presentStates = (counts: PulseCounts) => PULSE_STATES.filter((state) => counts[state] > 0);

/** Every state of the queue as one bar beside or under its counts. Hidden while empty. */
export function FleetHealthStrip({
  counts,
  activeStates,
  onToggleState,
}: {
  readonly counts: PulseCounts;
  readonly activeStates: ReadonlySet<CombState>;
  readonly onToggleState: (state: PulseState) => void;
}) {
  const present = presentStates(counts);
  if (present.length === 0) return null;
  const filtered = PULSE_STATES.some((state) => activeStates.has(state));

  return (
    <div
      role="group"
      aria-label="Queue status breakdown"
      className="flex min-w-0 basis-full flex-col gap-0.5 px-1 @[960px]/cockpit:flex-1 @[960px]/cockpit:basis-0 @[960px]/cockpit:flex-row @[960px]/cockpit:items-center @[960px]/cockpit:justify-end @[960px]/cockpit:gap-3"
    >
      <div className="-mx-1 flex flex-wrap items-center gap-x-1 gap-y-0.5">
        {PULSE_STATES.filter((state) => counts[state] > 0 || activeStates.has(state)).map(
          (state) => (
            <Toggle
              key={state}
              size="xs"
              pressed={activeStates.has(state)}
              onPressedChange={() => onToggleState(state)}
            >
              <span className="flex items-center gap-1.5 px-1 text-xs">
                <StateMark state={state} />
                <span className="font-normal text-muted-foreground">{PULSE_LABELS[state]}</span>
                <span className="tabular-nums">{counts[state]}</span>
              </span>
            </Toggle>
          ),
        )}
      </div>
      <div className="flex min-w-24 gap-px @[960px]/cockpit:max-w-36 @[960px]/cockpit:flex-1">
        {present.map((state, index) => (
          // A larger pointer target for the toggle above, which keyboards and readers use instead.
          <button
            key={state}
            type="button"
            tabIndex={-1}
            aria-hidden
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onToggleState(state)}
            style={{ flexGrow: counts[state] }}
            className="group/segment flex h-6 min-w-1 basis-0 cursor-pointer items-center"
          >
            <span
              className={cn(
                "h-1 w-full transition-opacity group-hover/segment:opacity-80",
                SEGMENT_FILL[state],
                index === 0 && "rounded-s-full",
                index === present.length - 1 && "rounded-e-full",
                filtered && !activeStates.has(state) && "opacity-35",
              )}
            />
          </button>
        ))}
      </div>
    </div>
  );
}

const CAPACITY_BAR_SIZE = {
  compact: "h-1.5 w-14",
  tight: "h-1 w-9 @[440px]:w-10",
} as const;

/** How much of the limit is left, always from 0 to 100%, whichever way the label words it. */
export function CapacityBar({
  capacity,
  size = "compact",
}: {
  readonly capacity: AccountCapacity;
  /** "tight" is for a list: thin, and neutral while there is enough left. */
  readonly size?: keyof typeof CAPACITY_BAR_SIZE;
}) {
  if (capacity.remainingPct === null) return null;
  const fill =
    size === "tight" && capacity.tone === "normal"
      ? "bg-(--comb-capacity-ink)"
      : CAPACITY_FILL[capacity.tone];
  return (
    <span
      aria-hidden
      className={cn(
        "block shrink-0 overflow-hidden rounded-full bg-foreground/10",
        CAPACITY_BAR_SIZE[size],
      )}
    >
      <span
        className={cn("block h-full rounded-full", fill)}
        style={{ width: `${capacity.remainingPct}%` }}
      />
    </span>
  );
}

function ProjectRow({
  project,
  active,
  onClick,
}: {
  readonly project: FleetPulseProject;
  readonly active: boolean;
  readonly onClick: () => void;
}) {
  const breakdown = presentStates(project)
    .map((state) => `${PULSE_LABELS[state]} ${project[state]}`)
    .join(", ");
  // The tooltip of the total and the screen reader text still carry the states left out here.
  const marked =
    project.needsYou + project.failed > 0
      ? (["needsYou", "failed"] as const)
      : (["working", "unread"] as const);
  const { subtitle } = project;
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "col-span-full grid cursor-pointer grid-cols-subgrid content-center items-center gap-y-0.5 rounded-md px-2 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        subtitle === null ? "h-8 min-h-8" : "min-h-12 py-1",
        active && "bg-accent hover:bg-accent",
      )}
    >
      <SharedTooltipTrigger
        label={project.label}
        side="top"
        render={
          <span dir={textDirection(project.label)} className="truncate text-sm text-foreground" />
        }
      >
        {project.label}
      </SharedTooltipTrigger>
      <span
        aria-hidden
        className="flex items-center justify-end gap-2 text-xs text-(--comb-capacity-ink) tabular-nums"
      >
        {marked
          .filter((state) => project[state] > 0)
          .map((state) => (
            <span key={state} className="flex items-center gap-1">
              <StateMark state={state} />
              {project[state]}
            </span>
          ))}
      </span>
      <SharedTooltipTrigger
        label={breakdown}
        side="top"
        render={
          <span className="min-w-7 text-right text-xs whitespace-nowrap text-(--comb-capacity-ink) tabular-nums" />
        }
      >
        {project.total}
        <span className="sr-only">
          {" total: "}
          {breakdown}
        </span>
      </SharedTooltipTrigger>
      {subtitle === null ? null : (
        <span className="col-span-full flex min-w-0 items-center text-xs text-(--comb-capacity-ink)">
          <span dir="auto" className="min-w-0 truncate">
            {subtitle}
          </span>
        </span>
      )}
    </button>
  );
}

/**
 * Thread load per project: what is urgent or under way in each, and how many threads in all. Picking
 * one also lists the pull requests its threads are linked to.
 */
export function ProjectLoad({
  projects,
  data,
  activeProjects,
  onFilterProject,
  onOpenThread,
}: {
  readonly projects: ReadonlyArray<FleetPulseProject>;
  readonly data: CombData;
  readonly activeProjects: ReadonlyArray<string>;
  readonly onFilterProject: (projectKey: string) => void;
  readonly onOpenThread: (thread: CombThread) => void;
}) {
  return (
    <BentoCard
      title="Projects"
      count={
        projects.length === 0 ? null : (
          <span className="text-xs text-muted-foreground tabular-nums">{projects.length}</span>
        )
      }
      aside={
        projects.length === 0 ? null : (
          <span className="text-2xs text-muted-foreground">Threads</span>
        )
      }
    >
      {projects.length === 0 ? (
        <p className="px-2 py-1 text-sm text-muted-foreground">
          {data.ready ? "No active projects" : "Loading projects…"}
        </p>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 gap-y-0.5">
          {projects.map((project) => (
            <ProjectRow
              key={project.key}
              project={project}
              active={activeProjects.includes(project.key)}
              onClick={() => onFilterProject(project.key)}
            />
          ))}
        </div>
      )}
      {activeProjects.length === 0 ? null : (
        <div className="mt-2 border-t border-border/40 pt-3">
          <ProjectPullRequests
            key={activeProjects.join("\n")}
            data={data}
            projectKeys={activeProjects}
            onOpenThread={onOpenThread}
          />
        </div>
      )}
    </BentoCard>
  );
}
