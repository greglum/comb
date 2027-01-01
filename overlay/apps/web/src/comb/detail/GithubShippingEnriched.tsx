/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { ArrowUpRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../../components/ui/popover";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { useEnvironmentLabel } from "../../state/environments";
import { launchProjectKey } from "../launch/resolveLaunchTarget";
import {
  countOf,
  formatCount,
  type GithubProfileSnapshot,
  type GithubShipping,
  type ShippingRepo,
} from "./githubProfile";
import {
  boundedCount,
  type EnrichedShippingWeek,
  enrichedShippingWeeks,
  enrichedWeekDetails,
  enrichedWeekLabel,
  githubRepoPrsUrl,
  githubShippingUrls,
  matchShippingRepoProjects,
  shippingCoverage,
  shippingLevel,
  shippingRepoDetails,
  weekRange,
} from "./githubShipping";
import { ClearPin, LEVEL_CLASS, useWeekSelection, type WeekControl } from "./GithubShippingWidget";

const SHOWN_REPOS = 2;

/** The two marks of a pull request count, wherever they are drawn. */
const MERGED_MARK = "bg-(--comb-ship-merged)";
const OPEN_MARK = "border border-(--comb-ship-open)";

/** The muted ink falls under 4.5:1 on the popover of some themes, though not on a card. */
const POPOVER_MUTED = "text-popover-foreground/80";

const shareOf = (count: number, max: number) => `${max === 0 ? 0 : (count / max) * 100}%`;

/** A count that opens the author's pull requests on GitHub. */
function SummaryLink({
  href,
  count,
  period,
  detail,
  className,
}: {
  readonly href: string | undefined;
  readonly count: string;
  readonly period: string;
  readonly detail: string;
  readonly className?: string;
}) {
  return (
    <SharedTooltipTrigger
      label={<span className="block max-w-64">{detail}</span>}
      side="top"
      render={
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(
            "flex min-w-0 flex-col justify-center rounded-md px-2 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            className,
          )}
        />
      }
    >
      <span className="flex items-center gap-0.5 text-sm font-medium text-foreground tabular-nums group-data-tight/shipping:text-xs">
        {count}
        <ArrowUpRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      </span>
      <span className="text-xs text-muted-foreground group-data-tight/shipping:text-2xs">
        {period}
      </span>
      <span className="sr-only">. {detail}</span>
    </SharedTooltipTrigger>
  );
}

/** Merged and still open share one scale. The repositories below them have their own. */
function EnrichedWeekButton({
  week,
  maxPrs,
  maxRepos,
  control,
}: {
  readonly week: EnrichedShippingWeek;
  readonly maxPrs: number;
  readonly maxRepos: number;
  readonly control: WeekControl;
}) {
  const pinned = control["aria-pressed"];
  return (
    <SharedTooltipTrigger
      side="top"
      label={
        <span className="flex flex-col tabular-nums">
          <span className="font-medium">
            {weekRange(week)}
            {week.partial ? " so far" : ""}
          </span>
          {enrichedWeekDetails(week).map((line) => (
            <span key={line}>{line}</span>
          ))}
        </span>
      }
      render={
        <button
          type="button"
          aria-label={enrichedWeekLabel(week)}
          {...control}
          className={cn(
            "flex h-full min-w-0 flex-1 cursor-pointer flex-col rounded-sm outline-none inset-ring inset-ring-transparent hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            week.partial && "inset-ring-border",
            pinned &&
              "bg-sidebar-foreground/10 inset-ring-foreground/45 hover:bg-sidebar-foreground/10",
          )}
        />
      }
    >
      <span className="flex min-h-0 w-full flex-1 items-end justify-center gap-px border-b border-border/50 pt-0.5">
        <span
          data-mark="merged"
          style={{ height: shareOf(week.merged, maxPrs) }}
          className={cn("w-2 rounded-t-xs", MERGED_MARK, week.merged > 0 && "min-h-0.5")}
        />
        <span
          data-mark="open"
          style={{ height: shareOf(week.stillOpen, maxPrs) }}
          className={cn("w-1", week.stillOpen > 0 && [OPEN_MARK, "min-h-0.5"])}
        />
      </span>
      <span className="flex h-2 w-full shrink-0 items-end justify-center py-px">
        <span
          data-mark="repos"
          style={{ height: shareOf(week.repos, maxRepos) }}
          className={cn(
            "w-3",
            week.repos > 0 && ["min-h-px", LEVEL_CLASS[shippingLevel(week.repos, maxRepos)]],
          )}
        />
      </span>
    </SharedTooltipTrigger>
  );
}

function LegendItem({ mark, children }: { readonly mark: string; readonly children: ReactNode }) {
  return (
    <span className="flex items-center gap-1">
      <span className={cn("block", mark)} />
      {children}
    </span>
  );
}

const REPO_CONTROL_CLASS =
  "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md ps-2 pe-1 text-start text-xs outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const REPO_ARROW_CLASS = "flex w-6 shrink-0 items-center justify-center text-muted-foreground";

/** The machine and ID of a project, for telling apart two that share a title. */
export function ProjectPlace({ project }: { readonly project: EnvironmentProject }) {
  return (
    <>
      <bdi>{useEnvironmentLabel(project.environmentId) ?? project.environmentId}</bdi>
      {/* The end, since IDs made at about the same time can start alike. */}
      {" · "}
      <bdi>{project.id.slice(-8)}</bdi>
    </>
  );
}

function ProjectChoice({
  project,
  active,
  onChoose,
}: {
  readonly project: EnvironmentProject;
  readonly active: boolean;
  readonly onChoose: () => void;
}) {
  return (
    <Button
      size="xs"
      variant="ghost"
      aria-pressed={active}
      className="w-full justify-start"
      onClick={onChoose}
    >
      <span dir="auto" className="min-w-0 truncate">
        {project.title}
      </span>
      <span className={cn("shrink-0 text-2xs", POPOVER_MUTED)}>
        <ProjectPlace project={project} />
      </span>
    </Button>
  );
}

/** The unit is set apart from its count, or "3O" would read as 30. */
function RepoCount({ count, unit }: { readonly count: string; readonly unit: "M" | "O" }) {
  return (
    <>
      <span className="font-medium text-foreground">{count}</span>
      <span className="ps-0.5 text-3xs">{unit}</span>
    </>
  );
}

/** What the rows of the card and of the popover have in common. */
interface RepoRowContext {
  readonly login: string;
  readonly coverage: ReturnType<typeof shippingCoverage>;
  readonly pinned: {
    readonly index: number;
    readonly name: string;
    /** Whether every merge of that week was read. */
    readonly exact: boolean;
  } | null;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly activeProjects: ReadonlyArray<string>;
  readonly onFilterProject: (projectKey: string) => void;
}

/** Filters the queue to its local project, or opens GitHub when there is none. */
function RepoRow({
  repo,
  max,
  context: { login, coverage, pinned, projects, activeProjects, onFilterProject },
  className,
  mutedClass = "text-muted-foreground",
  onDone,
}: {
  readonly repo: ShippingRepo;
  readonly max: number;
  readonly context: RepoRowContext;
  readonly className: string;
  /** The ink of the counts, by the surface the row is on. */
  readonly mutedClass?: string;
  /** Called once a row has been used, so that a popover around it can close. */
  readonly onDone?: () => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const url = githubRepoPrsUrl(repo.repo, login) ?? undefined;
  const match = matchShippingRepoProjects(repo.repo, projects, activeProjects);
  const pinnedMerges = pinned === null ? null : (repo.recentMerged12w[pinned.index] ?? 0);
  const details = shippingRepoDetails(repo, coverage);
  const pinnedDetail =
    pinned === null || pinnedMerges === null
      ? null
      : `${boundedCount(pinnedMerges, pinned.exact)} merged ${pinned.name}`;
  const route =
    match === null
      ? "Opens on GitHub"
      : match.ambiguous
        ? "Choose a project to filter the queue"
        : "Filters the queue to this project";
  const spoken = [repo.repo, details, ...(pinnedDetail === null ? [] : [pinnedDetail]), route].join(
    ". ",
  );
  const label = (
    <span className="flex flex-col tabular-nums">
      <span className="font-medium">{repo.repo}</span>
      <span>{details}</span>
      {pinnedDetail === null ? null : <span>{pinnedDetail}</span>}
      <span className={POPOVER_MUTED}>{route}</span>
    </span>
  );
  const body = (
    <>
      <span dir="ltr" className="min-w-0 flex-1 truncate text-foreground">
        {repo.repo}
      </span>
      <span aria-hidden className="flex w-12 shrink-0 flex-col gap-0.5 @[400px]:w-16">
        <span
          data-mark="repo-merged"
          style={{ width: shareOf(repo.mergedPrs, max) }}
          className={cn("flex h-1", pinned === null ? MERGED_MARK : "bg-(--comb-ship-pinned)")}
        >
          {pinnedMerges === null ? null : (
            <span
              data-mark="repo-pinned"
              style={{ width: shareOf(pinnedMerges, repo.mergedPrs) }}
              className={MERGED_MARK}
            />
          )}
        </span>
        <span
          data-mark="repo-open"
          style={{ width: shareOf(repo.openPrs, max) }}
          className={cn("h-1", repo.openPrs > 0 && OPEN_MARK)}
        />
      </span>
      <span className={cn("min-w-14 shrink-0 text-end text-2xs tabular-nums", mutedClass)}>
        <RepoCount count={boundedCount(repo.mergedPrs, coverage.mergedExact)} unit="M" />
        {" · "}
        <RepoCount count={boundedCount(repo.openPrs, coverage.openExact)} unit="O" />
      </span>
    </>
  );

  if (match === null) {
    return (
      <li className={cn("flex", className)}>
        <SharedTooltipTrigger
          label={label}
          side="top"
          render={
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={spoken}
              onClick={onDone}
              className={cn(REPO_CONTROL_CLASS, "pe-0")}
            />
          }
        >
          {body}
          <span className={cn(REPO_ARROW_CLASS, "-ms-1")}>
            <ArrowUpRightIcon aria-hidden className="size-3" />
          </span>
        </SharedTooltipTrigger>
      </li>
    );
  }

  const filter = (projectKey: string) => {
    setChoosing(false);
    onFilterProject(projectKey);
    onDone?.();
  };
  const active = !match.ambiguous && activeProjects.includes(match.projectKey);
  const controlClass = cn(
    REPO_CONTROL_CLASS,
    active && "bg-sidebar-foreground/10 hover:bg-sidebar-foreground/10",
  );
  return (
    <li className={cn("flex", className)}>
      {match.projects.length === 1 ? (
        <SharedTooltipTrigger
          label={label}
          side="top"
          render={
            <button
              type="button"
              aria-pressed={active}
              aria-label={spoken}
              onClick={() => filter(match.projectKey)}
              className={controlClass}
            />
          }
        >
          {body}
        </SharedTooltipTrigger>
      ) : (
        // The trigger stays the same element once a project is singled out, so it keeps the focus.
        <Popover
          open={choosing}
          onOpenChange={(open) => {
            if (open && !match.ambiguous) filter(match.projectKey);
            else setChoosing(open);
          }}
        >
          <SharedTooltipTrigger
            label={label}
            side="top"
            render={
              <PopoverTrigger
                aria-label={spoken}
                aria-pressed={match.ambiguous ? undefined : active}
                render={<button type="button" className={controlClass} />}
              />
            }
          >
            {body}
          </SharedTooltipTrigger>
          <PopoverPopup padding="compact" width="sm">
            <PopoverTitle>
              <span className="mb-1 block truncate px-2 text-xs leading-normal font-medium">
                Projects for <bdi>{repo.repo}</bdi>
              </span>
            </PopoverTitle>
            {match.projects.map((project) => {
              const projectKey = launchProjectKey(project);
              return (
                <ProjectChoice
                  key={projectKey}
                  project={project}
                  active={activeProjects.includes(projectKey)}
                  onChoose={() => filter(projectKey)}
                />
              );
            })}
          </PopoverPopup>
        </Popover>
      )}
      <SharedTooltipTrigger
        label="Your pull requests on GitHub"
        side="top"
        render={
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Your pull requests in ${repo.repo} on GitHub`}
            onClick={onDone}
            className={cn(
              REPO_ARROW_CLASS,
              "rounded-md outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            )}
          />
        }
      >
        <ArrowUpRightIcon aria-hidden className="size-3" />
      </SharedTooltipTrigger>
    </li>
  );
}

const maxPrsOf = (repos: ReadonlyArray<ShippingRepo>) =>
  Math.max(0, ...repos.flatMap((repo) => [repo.mergedPrs, repo.openPrs]));

/** Every repository in the snapshot, over the page so that the card keeps its height. */
function MoreRepos({
  shipping: { repos, repoCount },
  context,
}: {
  readonly shipping: GithubShipping;
  readonly context: RepoRowContext;
}) {
  const [open, setOpen] = useState(false);
  const partial = repoCount > repos.length;
  const { mergedExact, openExact } = context.coverage;
  const max = maxPrsOf(repos);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="h-6 shrink-0 cursor-pointer rounded-md px-2 text-2xs text-muted-foreground tabular-nums outline-none group-data-tight/shipping:h-5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        {partial ? `View top ${repos.length}` : `+${repos.length - SHOWN_REPOS} more shown`}
      </PopoverTrigger>
      <PopoverPopup padding="compact" width="md" side="top" align="start">
        <div className="mb-1 flex items-baseline justify-between gap-2 px-2">
          <PopoverTitle>
            <span className="text-xs leading-normal font-medium">
              {partial
                ? `Top ${repos.length} of ${formatCount(repoCount)} repos`
                : countOf(repoCount, "public repo")}
            </span>
          </PopoverTitle>
          <span className={cn("text-2xs", POPOVER_MUTED)}>Last 12 weeks</span>
        </div>
        <div aria-hidden className={cn("flex justify-between px-2 text-3xs", POPOVER_MUTED)}>
          <span>Repository</span>
          <span className="pe-6">Merged · Open now</span>
        </div>
        <ul aria-label="All repositories shown">
          {repos.map((repo) => (
            <RepoRow
              key={repo.repo}
              repo={repo}
              max={max}
              context={context}
              className="h-7"
              mutedClass={POPOVER_MUTED}
              onDone={() => setOpen(false)}
            />
          ))}
        </ul>
        {mergedExact && openExact ? null : (
          <p className={cn("px-2 pt-1 text-2xs", POPOVER_MUTED)}>
            Observed in up to 100 pull requests per search. Counts marked ≥ may be higher.
          </p>
        )}
      </PopoverPopup>
    </Popover>
  );
}

/** The public pull requests of 12 weeks and the repositories behind them. */
export function EnrichedShipping({
  snapshot: { calendar, login, shipping },
  nowMs,
  projects,
  activeProjects,
  onFilterProject,
}: {
  readonly snapshot: GithubProfileSnapshot;
  readonly nowMs: number;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly activeProjects: ReadonlyArray<string>;
  readonly onFilterProject: (projectKey: string) => void;
}) {
  const weeks = enrichedShippingWeeks(calendar, shipping);
  const selection = useWeekSelection(weeks, enrichedWeekLabel, nowMs);
  const { pinnedWeek, shownWeek, shownName } = selection;
  if (shownWeek === undefined) return null;

  const urls = githubShippingUrls(login);
  const coverage = shippingCoverage(shipping);
  const { openTotal, openPublic, openBefore, repos } = shipping;
  const merged = weeks.reduce((sum, week) => sum + week.merged, 0);
  const maxPrs = Math.max(...weeks.flatMap((week) => [week.merged, week.stillOpen]));
  const maxRepos = Math.max(...weeks.map((week) => week.repos));
  const shownRepos = repos.slice(0, SHOWN_REPOS);
  const max = maxPrsOf(shownRepos);
  const context: RepoRowContext = {
    login,
    coverage,
    pinned:
      pinnedWeek === undefined
        ? null
        : {
            index: weeks.indexOf(pinnedWeek),
            name: weekRange(pinnedWeek),
            exact: pinnedWeek.reposExact,
          },
    projects,
    activeProjects,
    onFilterProject,
  };
  const openDetail = [
    "Opens every open pull request of yours that you can access",
    ...(openTotal === openPublic ? [] : [`${formatCount(openTotal)} open with private ones`]),
    ...(openBefore === 0
      ? []
      : [`${boundedCount(openBefore, coverage.openExact)} opened before these 12 weeks`]),
  ].join(". ");

  return (
    <>
      <div className="flex h-9 shrink-0 justify-between gap-2 group-data-tight/shipping:h-8">
        <SummaryLink
          href={urls?.open}
          count={`${formatCount(openPublic)} open`}
          period="Public PRs"
          detail={openDetail}
        />
        <SummaryLink
          href={urls?.merged}
          count={`${formatCount(merged)} merged`}
          period="Last 12 weeks"
          detail="Public merges in these 12 weeks. Opens every merged pull request of yours that you can access"
          className="items-end"
        />
      </div>
      <div data-rhythm="" onKeyDown={selection.onKeyDown} className="flex shrink-0 flex-col">
        <div
          role="group"
          aria-label="Pull requests by week"
          onPointerLeave={selection.onPointerLeave}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) selection.onLeaveFocus();
          }}
          className="flex h-12 group-data-tight/shipping:h-10"
        >
          {weeks.map((week) => (
            <EnrichedWeekButton
              key={week.startDate}
              week={week}
              maxPrs={maxPrs}
              maxRepos={maxRepos}
              control={selection.controlOf(week)}
            />
          ))}
        </div>
        <div className="mt-1 flex h-5 items-center justify-between gap-1 px-2 text-2xs tracking-tight text-muted-foreground tabular-nums group-data-tight/shipping:mt-0.5 group-data-tight/shipping:h-4 @[400px]:text-xs @[400px]:tracking-normal">
          <p data-readout="" className="min-w-0 truncate">
            <span className="font-medium text-foreground">{shownName}</span>
            {` · ${formatCount(shownWeek.merged)} merged · ${boundedCount(shownWeek.repos, shownWeek.reposExact)} ${shownWeek.repos === 1 && shownWeek.reposExact ? "repo" : "repos"}`}
            <span className="hidden group-data-tight/shipping:hidden @[360px]:inline">
              {` · ${countOf(shownWeek.total, "contribution")}`}
            </span>
          </p>
          {pinnedWeek === undefined ? null : <ClearPin onClear={selection.clear} />}
        </div>
        <span role="status" className="sr-only">
          {selection.announcement}
        </span>
      </div>
      {shownRepos.length === 0 ? (
        <p className="px-2 text-xs text-muted-foreground">
          No public pull requests in these 12 weeks
        </p>
      ) : (
        <ul aria-label="Top repositories" className="flex shrink-0 flex-col">
          {shownRepos.map((repo) => (
            <RepoRow
              key={repo.repo}
              repo={repo}
              max={max}
              context={context}
              className="h-6 group-data-tight/shipping:h-5"
            />
          ))}
        </ul>
      )}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {repos.length > SHOWN_REPOS ? <MoreRepos shipping={shipping} context={context} /> : null}
        <span
          aria-hidden
          className="ms-auto flex flex-wrap gap-x-3 px-2 text-2xs text-muted-foreground"
        >
          <LegendItem mark={cn("size-2", MERGED_MARK)}>Merged</LegendItem>
          <LegendItem mark={cn("h-2 w-1", OPEN_MARK)}>Still open</LegendItem>
          <LegendItem mark={cn("h-1 w-2", LEVEL_CLASS[2])}>Repos</LegendItem>
        </span>
      </div>
    </>
  );
}
