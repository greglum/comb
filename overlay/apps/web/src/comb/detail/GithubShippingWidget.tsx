/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { useMessages } from "gt-react";
import { ArrowUpRightIcon, RefreshCwIcon } from "lucide-react";
import { type KeyboardEvent, useState } from "react";

import { GitHubIcon } from "../../components/Icons";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import type { GithubProfileState } from "../useGithubProfile";
import { BentoCard } from "./BentoCard";
import { GithubCraftRow } from "./GithubBadges";
import { isGithubProfileStale, type ShippingWeek } from "./githubProfile";
import { EnrichedShipping } from "./GithubShippingEnriched";
import { isCurrentWeek, type ShippingLevel, weekRange } from "./githubShipping";

type ReadyProfile = Extract<GithubProfileState, { readonly status: "ready" }>;

export const LEVEL_CLASS: Readonly<Record<ShippingLevel, string>> = {
  0: "bg-(--comb-ship-0)",
  1: "bg-(--comb-ship-1)",
  2: "bg-(--comb-ship-2)",
  3: "bg-(--comb-ship-3)",
  4: "bg-(--comb-ship-4)",
};

const weekButtons = (root: Element) => [
  ...root.querySelectorAll<HTMLButtonElement>("button[data-week]"),
];

/** What makes a button one of the weeks, whatever is drawn in it. */
export interface WeekControl {
  readonly "aria-pressed": boolean;
  readonly tabIndex: number;
  readonly "data-week": string;
  readonly onPointerEnter: () => void;
  readonly onFocus: () => void;
  readonly onClick: () => void;
}

/** One week pinned, focused or pointed at, with one way in by Tab. */
export function useWeekSelection<Week extends ShippingWeek>(
  weeks: ReadonlyArray<Week>,
  labelOf: (week: Week) => string,
  nowMs: number,
) {
  // Weeks are kept by their first date, which a refresh does not move.
  const [pinned, setPinned] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const weekOf = (startDate: string | null) => weeks.find((week) => week.startDate === startDate);
  const latest = weeks.at(-1);
  const pinnedWeek = weekOf(pinned);
  // Dropped and not just hidden, or it would come back with its week.
  if (pinned !== null && pinnedWeek === undefined) {
    setPinned(null);
    setAnnouncement("");
  }
  const tabbable = weekOf(focused) ?? pinnedWeek ?? latest;
  const shown = pinnedWeek ?? weekOf(preview);
  const shownName =
    shown !== undefined
      ? weekRange(shown)
      : latest !== undefined && isCurrentWeek(latest, nowMs)
        ? "This week"
        : "Latest week";

  const unpin = () => {
    setPinned(null);
    setAnnouncement("Week unpinned");
  };
  /** Clear goes away with the pin, so a focus on it has to move first. */
  const clear = (root: Element | null) => {
    if (root?.querySelector("[data-clear]") === document.activeElement) {
      weekButtons(root).at(-1)?.focus({ preventScroll: true });
    }
    unpin();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "Escape") {
      if (pinnedWeek === undefined) return;
      event.preventDefault();
      clear(event.currentTarget);
      return;
    }
    const buttons = weekButtons(event.currentTarget);
    const index = buttons.findIndex((button) => button === event.target);
    if (index < 0) return;
    const next = {
      ArrowLeft: Math.max(0, index - 1),
      ArrowRight: Math.min(buttons.length - 1, index + 1),
      Home: 0,
      End: buttons.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    buttons[next]?.focus();
  };

  const controlOf = (week: Week): WeekControl => ({
    "aria-pressed": week === pinnedWeek,
    tabIndex: week === tabbable ? 0 : -1,
    "data-week": week.startDate,
    onPointerEnter: () => setPreview(week.startDate),
    onFocus: () => {
      setFocused(week.startDate);
      setPreview(week.startDate);
    },
    onClick: () => {
      if (week === pinnedWeek) {
        unpin();
        return;
      }
      setPinned(week.startDate);
      setAnnouncement(`Pinned ${labelOf(week)}`);
    },
  });

  return {
    pinnedWeek,
    shownWeek: shown ?? latest,
    shownName,
    announcement,
    clear,
    onKeyDown,
    controlOf,
    onPointerLeave: () => setPreview(focused),
    onLeaveFocus: () => {
      setFocused(null);
      setPreview(null);
    },
  };
}

export function ClearPin({ onClear }: { readonly onClear: (root: Element | null) => void }) {
  return (
    <button
      type="button"
      data-clear=""
      aria-label="Clear pinned week"
      onClick={(event) => onClear(event.currentTarget.closest("[data-rhythm]"))}
      className="h-full shrink-0 cursor-pointer rounded-sm px-0.5 font-medium text-(--comb-action-ink) outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      Clear
    </button>
  );
}

function ProfileLink({ login, url }: { readonly login: string; readonly url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`@${login} on GitHub`}
      className="flex min-w-0 items-center rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span dir="ltr" className="hidden max-w-28 truncate @[400px]:block @[520px]:max-w-64">
        @{login}
      </span>
      <ArrowUpRightIcon aria-hidden className="size-3.5 @[400px]:hidden" />
    </a>
  );
}

function CheckedLabel({
  profile: { snapshot, stale },
  nowMs,
}: {
  readonly profile: ReadyProfile;
  readonly nowMs: number;
}) {
  const m = useMessages();
  const checked = formatRelativeTimeLabel(snapshot.checkedAt, m, nowMs);
  const reason = !stale
    ? `Checked ${checked}`
    : (snapshot.staleReason ??
      (isGithubProfileStale(snapshot, nowMs)
        ? "The collector has not checked GitHub recently"
        : "Could not read the latest snapshot"));
  return (
    <SharedTooltipTrigger
      label={reason}
      side="top"
      render={
        <span
          className={cn(
            "min-w-0 truncate text-xs tabular-nums",
            stale ? "text-(--comb-attention-ink)" : "text-muted-foreground",
          )}
        />
      }
    >
      {stale ? `Stale · ${checked}` : checked}
      {stale ? <span className="sr-only">. {reason}</span> : null}
    </SharedTooltipTrigger>
  );
}

/**
 * Draws everything smaller when the full size would scroll. Measured at full size each time, so the
 * answer never depends on the last one and a card sized by its content is never made small.
 */
function fitHeight(content: HTMLElement): void {
  const body = content.parentElement;
  if (body === null) return;
  delete content.dataset.tight;
  if (body.scrollHeight > body.clientHeight) content.dataset.tight = "";
}

/** The pull requests by week and repository, and the craft marks. Draws nothing until there is a file. */
export function GithubShippingWidget({
  profile,
  nowMs,
  projects,
  activeProjects,
  onFilterProject,
  className,
}: {
  readonly profile: GithubProfileState;
  readonly nowMs: number;
  /** Every project, to find the local ones of a repository. */
  readonly projects: ReadonlyArray<EnvironmentProject>;
  /** The project keys the queue is filtered to. */
  readonly activeProjects: ReadonlyArray<string>;
  readonly onFilterProject: (projectKey: string) => void;
  /** Its place in the grid. */
  readonly className?: string | undefined;
}) {
  if (profile.status === "hidden") return null;
  const { snapshot, refreshing, refresh } = profile;

  const attach = (content: HTMLDivElement | null) => {
    const card = content?.closest("[data-comb-panel]");
    if (!content || !card) return;
    // The slot too: a card sized by its content would not itself notice more room.
    const slot = card.parentElement ?? card;
    let rafId = 0;
    const stop = observeResize([content, card, slot], () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => fitHeight(content));
    });
    return () => {
      cancelAnimationFrame(rafId);
      stop();
    };
  };

  return (
    <BentoCard
      title="GitHub shipping"
      className={className}
      lead={<GitHubIcon aria-hidden className="size-4 shrink-0 text-foreground" />}
      count={<ProfileLink login={snapshot.login} url={snapshot.profileUrl} />}
      aside={
        <div className="flex min-w-0 items-center gap-1">
          <CheckedLabel profile={profile} nowMs={nowMs} />
          <SharedTooltipTrigger
            label="Reload snapshot"
            side="top"
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Reload GitHub shipping snapshot"
                aria-disabled={refreshing}
                onClick={() => void refresh()}
              />
            }
          >
            <RefreshCwIcon aria-hidden />
          </SharedTooltipTrigger>
        </div>
      }
    >
      <div
        ref={attach}
        className="group/shipping flex w-full flex-col gap-2 pb-1 data-tight:gap-1 data-tight:pb-0"
      >
        <EnrichedShipping
          snapshot={snapshot}
          nowMs={nowMs}
          projects={projects}
          activeProjects={activeProjects}
          onFilterProject={onFilterProject}
        />
        <div className="px-2 pt-1 group-data-tight/shipping:pt-0">
          <GithubCraftRow stats={snapshot.stats} />
        </div>
      </div>
    </BentoCard>
  );
}
