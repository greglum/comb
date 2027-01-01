/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import {
  formatCompactRelativeTime,
  formatRelativeTimeLabel,
} from "@t3tools/client-runtime/relative-time";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  BellIcon,
  CheckIcon,
  CircleDotIcon,
  EyeIcon,
  EyeOffIcon,
  GitCommitHorizontalIcon,
  type LucideIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  TagIcon,
} from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { GitHubIcon } from "../../components/Icons";
import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../../components/ui/popover";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Separator } from "../../components/ui/separator";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { useEnvironmentLabel } from "../../state/environments";
import { textDirection } from "../../textDirection";
import { stateLabelOf } from "../cuts";
import { launchProjectKey } from "../launch/resolveLaunchTarget";
import { StateMark } from "../marks";
import { buildInboxDraft } from "../safeInboxSignals";
import type { CombThread } from "../types";
import type { GithubInboxState } from "../useGithubInbox";
import { BentoCard } from "./BentoCard";
import {
  correlateInboxThreads,
  GITHUB_NOTIFICATIONS_URL,
  type GithubInboxItem,
  type GithubInboxKind,
  type InboxMatch,
  isDirectInboxItem,
  isEmphasizedInboxReason,
  isRoutineInboxReason,
  reasonLabel,
  verifiedGithubRepo,
} from "./githubInbox";
import { useGithubInboxDismissals } from "./githubInboxDismissals";
import type { InboxDraftRequest, InboxDraftResult } from "./CombHomeComposer";

const ROW_CLASS =
  "flex min-h-11 min-w-0 flex-1 cursor-pointer items-center rounded-md py-1.5 ps-2 pe-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

const KIND: Readonly<
  Record<GithubInboxKind, { readonly icon: LucideIcon; readonly label: string }>
> = {
  PullRequest: { icon: PullRequestGlyph.pullRequest, label: "Pull request" },
  Issue: { icon: CircleDotIcon, label: "Issue" },
  Discussion: { icon: MessageSquareIcon, label: "Discussion" },
  Commit: { icon: GitCommitHorizontalIcon, label: "Commit" },
  Release: { icon: TagIcon, label: "Release" },
  Other: { icon: BellIcon, label: "Notification" },
};

type ReadyInbox = Extract<GithubInboxState, { readonly status: "ready" }>;

type RepoMatch = Extract<InboxMatch, { readonly kind: "repo" }>;

const ROUTE: Readonly<
  Record<InboxMatch["kind"], { readonly tone: string; readonly hint: string }>
> = {
  exact: { tone: "text-(--comb-action-ink)", hint: "Opens linked thread in Comb" },
  repo: { tone: "text-foreground", hint: "Triage in Comb" },
  external: { tone: "text-muted-foreground", hint: "Opens on GitHub" },
};

const DRAFT_PROBLEM: Readonly<Record<Exclude<InboxDraftResult, "drafted">, string>> = {
  occupied: "Finish or clear your existing draft first.",
  unavailable: "Cannot draft right now.",
};

/** What a row and its popover can do besides opening their own item. */
interface InboxRowActions {
  /** Every project, so that an action can check its own again. */
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly activeProjects: ReadonlyArray<string>;
  readonly onOpen: (thread: CombThread) => void;
  readonly onFilterProject: (projectKey: string) => void;
  readonly onPrefillDraft: (request: InboxDraftRequest) => InboxDraftResult;
}

const hideLabel = (hidden: boolean) => (hidden ? "Restore" : "Hide until updated");

function ProjectOption({
  project,
  ambiguous,
}: {
  readonly project: EnvironmentProject;
  readonly ambiguous: boolean;
}) {
  const machine = useEnvironmentLabel(project.environmentId) ?? project.environmentId;
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span dir="auto" className="min-w-0 truncate">
        {project.title}
      </span>
      {ambiguous ? (
        <span className="shrink-0 text-2xs text-muted-foreground">
          <bdi>{machine}</bdi>
          {/* The end, since IDs made at about the same time can start alike. */}
          {" · "}
          <bdi>{project.id.slice(-8)}</bdi>
        </span>
      ) : null}
    </span>
  );
}

function ProjectSelect({
  projects,
  selected,
  onSelect,
}: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selected: EnvironmentProject;
  readonly onSelect: (projectKey: string) => void;
}) {
  const option = (project: EnvironmentProject) => (
    <ProjectOption
      project={project}
      ambiguous={projects.some((each) => each !== project && each.title === project.title)}
    />
  );
  return (
    <Select
      value={launchProjectKey(selected)}
      onValueChange={(key) => {
        if (key !== null) onSelect(key);
      }}
    >
      <SelectTrigger size="xs" aria-label="Project" className="mb-1">
        <SelectValue>{option(selected)}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {projects.map((project) => (
          <SelectItem key={launchProjectKey(project)} value={launchProjectKey(project)}>
            {option(project)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function TriageAction({
  disabled = false,
  onClick,
  children,
}: {
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Button
      size="xs"
      variant="ghost"
      className="w-full justify-start"
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function TriageMenu({
  item,
  match,
  hidden,
  locked,
  projects,
  activeProjects,
  onOpen,
  onFilterProject,
  onPrefillDraft,
  onClose,
  onToggleHidden,
}: InboxRowActions & {
  readonly item: GithubInboxItem;
  readonly match: RepoMatch;
  readonly hidden: boolean;
  readonly locked: boolean;
  /** Closes without giving the focus back to the row, for actions that move it themselves. */
  readonly onClose: () => void;
  readonly onToggleHidden: () => void;
}) {
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const project =
    match.projects.find((each) => launchProjectKey(each) === chosenKey) ??
    match.projects.find((each) => launchProjectKey(each) === match.projectKey);
  if (project === undefined) return null;
  const projectKey = launchProjectKey(project);
  const alreadyFiltered = activeProjects.length === 1 && activeProjects[0] === projectKey;

  // Never the title: a stranger wrote it.
  const { repo, kind, number, htmlUrl } = item;
  const prompt = buildInboxDraft({ repo, kind, number, htmlUrl });

  const startThread = () => {
    if (prompt === null) return;
    const current = projects.find((each) => launchProjectKey(each) === projectKey);
    if (
      current === undefined ||
      current.archivedAt != null ||
      verifiedGithubRepo(current)?.toLowerCase() !== repo.toLowerCase()
    ) {
      setProblem(DRAFT_PROBLEM.unavailable);
      return;
    }
    const result = onPrefillDraft({ projectKey, prompt });
    if (result === "drafted") onClose();
    else setProblem(DRAFT_PROBLEM[result]);
  };

  return (
    <div className="flex min-w-0 flex-col">
      <div className="mb-1 flex min-w-0 items-center justify-between gap-2 ps-2">
        <PopoverTitle dir="ltr" className="min-w-0">
          <span className="flex min-w-0 text-xs leading-normal font-medium tabular-nums">
            <span className="min-w-0 truncate">{repo}</span>
            {number === null ? null : <span className="shrink-0">#{number}</span>}
          </span>
        </PopoverTitle>
        <Button
          size="xs"
          variant="ghost-muted"
          render={<a href={htmlUrl} target="_blank" rel="noopener noreferrer" />}
        >
          Open on GitHub
          <ArrowUpRightIcon aria-hidden />
        </Button>
      </div>
      {match.projects.length > 1 ? (
        <ProjectSelect
          projects={match.projects}
          selected={project}
          onSelect={(key) => {
            setChosenKey(key);
            setProblem(null);
          }}
        />
      ) : null}
      {match.suggestions.length === 0 ? null : (
        <>
          <ul aria-label="Suggested threads" className="flex min-w-0 flex-col">
            {match.suggestions.map(({ thread, branchMatch }) => (
              <li key={thread.key} className="min-w-0">
                <TriageAction
                  onClick={() => {
                    onClose();
                    onOpen(thread);
                  }}
                >
                  <StateMark state={thread.state} />
                  <span className="sr-only">{stateLabelOf(thread)}: </span>
                  <span
                    dir={textDirection(thread.title)}
                    className="min-w-0 flex-1 truncate text-start"
                  >
                    {thread.title}
                  </span>
                  {branchMatch ? (
                    <Badge size="sm" variant="secondary">
                      Branch match
                    </Badge>
                  ) : null}
                </TriageAction>
              </li>
            ))}
          </ul>
          <Separator className="my-1" />
        </>
      )}
      <TriageAction
        disabled={alreadyFiltered}
        onClick={() => {
          onClose();
          onFilterProject(projectKey);
        }}
      >
        {alreadyFiltered ? "Already filtered" : "Filter in queue"}
      </TriageAction>
      <TriageAction disabled={prompt === null} onClick={startThread}>
        <span className="min-w-0 truncate">
          Start thread in <bdi>{project.title}</bdi>
        </span>
      </TriageAction>
      <p role="status" className="px-2 py-1 text-xs text-(--comb-attention-ink) empty:hidden">
        {problem}
      </p>
      <Separator className="my-1" />
      <TriageAction disabled={locked} onClick={onToggleHidden}>
        {hideLabel(hidden)}
      </TriageAction>
    </div>
  );
}

/** The row itself opens the popover. Unmounts, and so closes, once the item leads elsewhere. */
function TriageRowButton({
  hintId,
  children,
  onToggleHidden,
  ...menu
}: InboxRowActions & {
  readonly item: GithubInboxItem;
  readonly match: RepoMatch;
  readonly hidden: boolean;
  readonly locked: boolean;
  readonly hintId: string;
  readonly onToggleHidden: (fromPopover: boolean) => void;
  readonly children: ReactNode;
}) {
  const { updatedAt } = menu.item;
  // The update it was opened for, so a newer one closes it.
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const returnsFocus = useRef(true);
  const close = () => {
    returnsFocus.current = false;
    setOpenedAt(null);
  };
  return (
    <Popover
      open={openedAt === updatedAt}
      onOpenChange={(open) => {
        returnsFocus.current = true;
        setOpenedAt(open ? updatedAt : null);
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            data-inbox-primary=""
            aria-describedby={hintId}
            className={ROW_CLASS}
          />
        }
      >
        {children}
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        width="md"
        padding="compact"
        finalFocus={() => returnsFocus.current}
      >
        <TriageMenu
          {...menu}
          onClose={close}
          onToggleHidden={() => {
            close();
            onToggleHidden(true);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}

function InboxRow({
  item,
  match,
  hidden,
  locked,
  nowMs,
  onToggleHidden,
  ...actions
}: InboxRowActions & {
  readonly item: GithubInboxItem;
  readonly match: InboxMatch;
  readonly hidden: boolean;
  /** Nothing can be hidden or restored. */
  readonly locked: boolean;
  readonly nowMs: number;
  readonly onToggleHidden: (fromPopover: boolean) => void;
}) {
  const m = useMessages();
  const referenceId = useId();
  const hintId = useId();
  const { icon: KindIcon, label: kindLabel } = KIND[item.kind];
  const { tone, hint } = ROUTE[match.kind];
  const reason = reasonLabel(item.reason);
  const content = (
    <span className="flex min-w-0 flex-1 items-start gap-2">
      <SharedTooltipTrigger
        label={hint}
        side="top"
        render={<span className={cn("flex h-5 w-4 shrink-0 items-center justify-center", tone)} />}
      >
        <KindIcon aria-hidden className="size-3.5" />
      </SharedTooltipTrigger>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <SharedTooltipTrigger
            label={item.title}
            side="top"
            render={
              <span
                dir={textDirection(item.title)}
                className={cn(
                  "min-w-0 flex-1 truncate text-sm font-normal",
                  hidden ? "text-muted-foreground" : "text-foreground",
                )}
              />
            }
          >
            {item.title}
          </SharedTooltipTrigger>
          <span className="min-w-8 shrink-0 text-end text-xs text-muted-foreground tabular-nums">
            {formatCompactRelativeTime(item.updatedAt, m, nowMs)}
          </span>
        </span>
        <span className="flex min-w-0 text-xs text-muted-foreground">
          <span id={referenceId} dir="ltr" className="flex min-w-0 tabular-nums">
            <span className="min-w-0 truncate">{item.repo}</span>
            {item.number === null ? null : <span className="shrink-0">#{item.number}</span>}
          </span>
          {isRoutineInboxReason(item.reason) ? (
            <span className="sr-only">, {reason}</span>
          ) : (
            <span className="shrink-0 whitespace-pre">
              {" · "}
              <span
                className={cn(
                  !hidden && isEmphasizedInboxReason(item.reason) && "font-medium text-foreground",
                )}
              >
                {reason}
              </span>
            </span>
          )}
          <span className="sr-only">
            , {kindLabel}
            {hidden ? ", hidden" : null}
          </span>
        </span>
      </span>
    </span>
  );
  const HideIcon = hidden ? EyeIcon : EyeOffIcon;

  return (
    <li
      data-inbox-item={item.id}
      className="group/row flex min-w-0 items-center rounded-md transition-colors hover:bg-accent/50 has-data-popup-open:bg-accent/50"
    >
      {match.kind === "exact" ? (
        <button
          type="button"
          data-inbox-primary=""
          aria-describedby={hintId}
          onClick={() => actions.onOpen(match.thread)}
          className={ROW_CLASS}
        >
          {content}
        </button>
      ) : match.kind === "repo" ? (
        <TriageRowButton
          {...actions}
          item={item}
          match={match}
          hidden={hidden}
          locked={locked}
          hintId={hintId}
          onToggleHidden={onToggleHidden}
        >
          {content}
        </TriageRowButton>
      ) : (
        <a
          href={item.htmlUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-inbox-primary=""
          aria-describedby={hintId}
          className={ROW_CLASS}
        >
          {content}
        </a>
      )}
      <span id={hintId} hidden>
        {hint}
      </span>
      {/* As wide as two buttons in every row, so the times line up. */}
      <div className="me-1.5 flex w-14 shrink-0 justify-end opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 sm:w-12 pointer-coarse:opacity-100">
        {match.kind === "exact" ? (
          <SharedTooltipTrigger
            label="Open on GitHub"
            side="left"
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                render={
                  <a
                    href={item.htmlUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Open on GitHub"
                    aria-describedby={referenceId}
                  />
                }
              />
            }
          >
            <ArrowUpRightIcon aria-hidden />
          </SharedTooltipTrigger>
        ) : null}
        <SharedTooltipTrigger
          label={hideLabel(hidden)}
          side="left"
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={hideLabel(hidden)}
              aria-describedby={referenceId}
              disabled={locked}
              onClick={() => onToggleHidden(false)}
            />
          }
        >
          <HideIcon aria-hidden />
        </SharedTooltipTrigger>
      </div>
    </li>
  );
}

function CheckedLabel({ inbox, nowMs }: { readonly inbox: ReadyInbox; readonly nowMs: number }) {
  const m = useMessages();
  const checked =
    inbox.checkedAt === null
      ? "Not checked yet"
      : `Checked ${formatRelativeTimeLabel(inbox.checkedAt, m, nowMs)}`;
  const text = inbox.stale ? `Stale · ${checked}` : checked;
  const compactAge =
    inbox.checkedAt === null ? null : formatCompactRelativeTime(inbox.checkedAt, m, nowMs);
  const compact = compactAge !== null && inbox.stale ? `Stale · ${compactAge}` : compactAge;
  return (
    <SharedTooltipTrigger
      label={text}
      side="top"
      render={
        <span
          className={cn(
            "min-w-0 truncate text-xs tabular-nums",
            inbox.stale ? "text-(--comb-attention-ink)" : "text-muted-foreground",
          )}
        />
      }
    >
      {compact === null ? (
        text
      ) : (
        <>
          <span aria-hidden className="@[420px]:hidden">
            {compact}
          </span>
          <span className="sr-only @[420px]:hidden">{text}</span>
          <span className="hidden @[420px]:inline">{text}</span>
        </>
      )}
    </SharedTooltipTrigger>
  );
}

const focusRow = (row: Element) => row.querySelector<HTMLElement>("[data-inbox-primary]")?.focus();

function InboxPanel({
  inbox,
  threads,
  nowMs,
  className,
  ...actions
}: InboxRowActions & {
  readonly className: string | undefined;
  readonly inbox: ReadyInbox;
  readonly threads: ReadonlyArray<CombThread>;
  readonly nowMs: number;
}) {
  const { items } = inbox;
  const [directOnly, setDirectOnly] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const { isHidden, locked, dismiss, restore } = useGithubInboxDismissals();
  const listRef = useRef<HTMLUListElement>(null);
  const hiddenToggleRef = useRef<HTMLButtonElement>(null);
  const hiddenCount = items.filter(isHidden).length;
  const listedItems = showHidden ? items : items.filter((item) => !isHidden(item));
  const directItems = listedItems.filter(isDirectInboxItem);
  const shownItems = directOnly ? directItems : listedItems;
  const matches = correlateInboxThreads(items, threads, actions.projects, actions.activeProjects);

  /** A hidden row takes the focus with it, so a neighbour gets it, or else the way back. */
  const toggleHidden = (item: GithubInboxItem, fromPopover: boolean) => {
    const row = listRef.current?.querySelector(`[data-inbox-item="${CSS.escape(item.id)}"]`);
    const neighbour = row?.nextElementSibling ?? row?.previousElementSibling;
    const hadFocus = fromPopover || row?.contains(document.activeElement) === true;
    flushSync(() => {
      if (isHidden(item)) restore(item.id);
      else dismiss(item);
    });
    if (!hadFocus) return;
    if (row?.isConnected) {
      if (fromPopover) focusRow(row);
    } else if (neighbour?.isConnected) focusRow(neighbour);
    else hiddenToggleRef.current?.focus();
  };

  return (
    <BentoCard
      title="GitHub inbox"
      className={className}
      lead={<GitHubIcon aria-hidden className="size-4 shrink-0 text-foreground" />}
      count={
        <span className="text-xs text-muted-foreground tabular-nums">
          {items.length}
          {inbox.hasMore ? "+" : ""}
          <span className="sr-only"> unread</span>
        </span>
      }
      aside={
        <div className="flex min-w-0 items-center gap-1">
          {items.length === 0 ? null : (
            <SharedTooltipTrigger
              label="Mentions, review requests, assignments, comments, and CI"
              side="top"
              render={
                <Button
                  size="xs"
                  variant="ghost-muted"
                  aria-pressed={directOnly}
                  data-pressed={directOnly ? "" : undefined}
                  onClick={() => setDirectOnly(!directOnly)}
                />
              }
            >
              {directOnly ? <CheckIcon aria-hidden /> : null}
              <span className="tabular-nums">
                Direct{directOnly ? ` · ${directItems.length}` : null}
              </span>
            </SharedTooltipTrigger>
          )}
          <CheckedLabel inbox={inbox} nowMs={nowMs} />
          <SharedTooltipTrigger
            label="Refresh"
            side="top"
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Refresh GitHub inbox"
                aria-disabled={inbox.refreshing}
                onClick={() => void inbox.refresh()}
              />
            }
          >
            <RefreshCwIcon aria-hidden />
          </SharedTooltipTrigger>
        </div>
      }
      footer={
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center",
            hiddenCount > 0 || showHidden ? "justify-between" : "justify-end",
          )}
        >
          {hiddenCount > 0 || showHidden ? (
            <Button
              ref={hiddenToggleRef}
              size="xs"
              variant="ghost-muted"
              aria-pressed={showHidden}
              data-pressed={showHidden ? "" : undefined}
              onClick={() => setShowHidden(!showHidden)}
            >
              <span className="tabular-nums">{hiddenCount} hidden</span>
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="ghost-muted"
            render={<a href={GITHUB_NOTIFICATIONS_URL} target="_blank" rel="noopener noreferrer" />}
          >
            Open GitHub
            <ArrowUpRightIcon aria-hidden />
          </Button>
        </div>
      }
    >
      {inbox.stale && inbox.staleReason !== null ? (
        <p
          role="status"
          dir="auto"
          className="mb-1 border-b border-border/40 px-2 pb-1.5 text-xs wrap-anywhere text-muted-foreground"
        >
          {inbox.staleReason}
        </p>
      ) : null}
      {items.length === 0 ? (
        <p className="px-2 py-1 text-sm text-muted-foreground">
          {inbox.checkedAt === null ? "GitHub has not been checked yet" : "No unread notifications"}
        </p>
      ) : listedItems.length === 0 ? (
        <p className="px-2 py-1 text-sm text-muted-foreground">
          All notifications in this batch are hidden.
        </p>
      ) : shownItems.length === 0 ? (
        <p className="px-2 py-1 text-sm text-muted-foreground">
          No direct notifications in this batch.
        </p>
      ) : (
        <ul ref={listRef} className="flex min-w-0 flex-col">
          {shownItems.map((item) => (
            <InboxRow
              key={item.id}
              {...actions}
              item={item}
              match={matches.get(item.id) ?? { kind: "external" }}
              hidden={isHidden(item)}
              locked={locked}
              nowMs={nowMs}
              onToggleHidden={(fromPopover) => toggleHidden(item, fromPopover)}
            />
          ))}
        </ul>
      )}
    </BentoCard>
  );
}

/** Unread GitHub notifications. Draws nothing until the collector has written its file. */
export function GithubInbox({
  inbox,
  className,
  ...panel
}: InboxRowActions & {
  /** Its place in the grid. */
  readonly className?: string | undefined;
  readonly inbox: GithubInboxState;
  /** Every thread, not just the filtered ones, so a match does not depend on the current view. */
  readonly threads: ReadonlyArray<CombThread>;
  readonly nowMs: number;
}) {
  if (inbox.status === "hidden") return null;
  return <InboxPanel {...panel} inbox={inbox} className={className} />;
}
