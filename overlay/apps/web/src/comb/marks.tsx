/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  CheckCircle2Icon,
  CheckIcon,
  CircleAlertIcon,
  CircleDotDashedIcon,
  CircleXIcon,
  ClockIcon,
  type LucideIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
  UserPlusIcon,
} from "lucide-react";

import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useClientSettings } from "../hooks/useSettings";
import { cn } from "../lib/utils";
import { useProjectIconFallbacks } from "../state/projects";
import type { ProviderInstanceEntry } from "../providerInstances";
import { facetProvider, type CombData } from "./host";
import { machineToneClass } from "./outline/machineTone";
import type {
  CombAttentionReason,
  CombGroup,
  CombMachine,
  CombPrChecksState,
  CombState,
  CombThread,
} from "./types";
// The app's own sidebar draws these marks as well, without the page that loads this.
import "./comb.css";

/**
 * Calm theme colours, never the warning or error ones. The shape alone names the state: diamond,
 * square, disc, ring, small dot and dash, and a check for settled.
 */
const STATE_MARK: Readonly<Record<Exclude<CombState, "settled">, string>> = {
  needsYou: "size-2 rotate-45 rounded-[1px] bg-(--comb-attention-ink)",
  failed: "size-2 rounded-[1px] bg-foreground",
  unread: "size-2 rounded-full bg-primary",
  working: "size-2.5 rounded-full border-2 border-(--comb-working-ink)",
  quiet: "size-1.5 rounded-full bg-muted-foreground",
  snoozed: "h-0.5 w-2 rounded-full bg-muted-foreground",
};

export function StateMark({ state, className }: { state: CombState; className?: string }) {
  return (
    <span aria-hidden className={cn("flex size-3 shrink-0 items-center justify-center", className)}>
      {state === "settled" ? (
        <CheckIcon className="size-2.5 text-muted-foreground" />
      ) : (
        <span className={STATE_MARK[state]} />
      )}
    </span>
  );
}

const REASON_ICON: Readonly<Record<Exclude<CombAttentionReason, "error">, LucideIcon>> = {
  approval: ShieldQuestionIcon,
  question: MessageCircleQuestionIcon,
  action: CircleAlertIcon,
  request: UserPlusIcon,
  limit: ClockIcon,
};

/** `StateMark`, with a glyph for why a thread waits on the user. The row says the reason in text. */
export function CombAttentionMark({
  state,
  reason,
  limitStopped,
  className,
}: {
  state: CombState;
  reason?: CombAttentionReason | null | undefined;
  limitStopped?: boolean | undefined;
  className?: string;
}) {
  // A request outranks the limit that stopped the same thread.
  const shown = state === "failed" && limitStopped === true ? "limit" : reason;
  const waits = state === "needsYou" || state === "failed";
  if (!waits || shown == null || shown === "error")
    return <StateMark state={state} {...(className === undefined ? {} : { className })} />;
  const Icon = REASON_ICON[shown];
  return (
    <Icon aria-hidden className={cn("size-3 shrink-0 text-(--comb-attention-ink)", className)} />
  );
}

const CHECKS_MARK: Readonly<
  Record<CombPrChecksState, { Icon: LucideIcon; label: string; ink: string }>
> = {
  failing: { Icon: CircleXIcon, label: "Checks failing", ink: "text-(--comb-ci-fail-ink)" },
  pending: {
    Icon: CircleDotDashedIcon,
    label: "Checks pending",
    ink: "text-(--comb-ci-pending-ink)",
  },
  passing: { Icon: CheckCircle2Icon, label: "Checks passing", ink: "text-(--comb-ci-pass-ink)" },
};

/** Nothing while the checks are unknown. Never animated, as a list can show many of these. */
export function CombPrChecksMark({
  checks,
  className,
}: {
  checks: CombPrChecksState | null | undefined;
  className?: string;
}) {
  if (checks == null) return null;
  const { Icon, label, ink } = CHECKS_MARK[checks];
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <span
          role="img"
          aria-label={label}
          className={cn("inline-flex shrink-0", ink, className)}
        />
      }
    >
      <Icon aria-hidden className="size-3" />
    </SharedTooltipTrigger>
  );
}

export function CombMachineIcon({
  machine,
  className,
}: {
  machine: CombMachine;
  className?: string;
}) {
  return (
    <SharedTooltipTrigger
      label={machine.label}
      render={
        <span
          className={cn("inline-flex shrink-0", machineToneClass(machine.colorSlot), className)}
        />
      }
    >
      <EnvironmentMachineIcon kind={machine.kind} aria-hidden className="size-3.5" />
      <span className="sr-only">{machine.label}</span>
    </SharedTooltipTrigger>
  );
}

export function EntryIcon({
  entry,
  iconClassName,
}: {
  entry: ProviderInstanceEntry | undefined;
  iconClassName?: string;
}) {
  if (entry === undefined) return null;
  return (
    <ProviderInstanceIcon
      driverKind={entry.driverKind}
      displayName={entry.displayName}
      accentColor={entry.accentColor}
      acpRegistryAgentId={entry.acpRegistryAgentId}
      acpRegistryIconUrl={entry.acpRegistryIconUrl}
      size="compact"
      // Its own layer would show through menus and sticky headings.
      className="z-auto"
      {...(iconClassName === undefined ? {} : { iconClassName })}
    />
  );
}

export function CombProviderIcon({ thread, data }: { thread: CombThread; data: CombData }) {
  const instanceId = thread.account.key.slice(thread.ref.environmentId.length + 1);
  return <EntryIcon entry={data.providers.get(thread.ref.environmentId)?.get(instanceId)} />;
}

/** The provider behind an account or provider value. Null for any other dimension. */
export function CombFacetIcon({
  dimension,
  value,
  providers,
}: {
  dimension: string;
  value: string;
  providers: CombData["providers"] | undefined;
}) {
  const entry = facetProvider(providers, dimension, value);
  if (entry === undefined) return null;
  return (
    <span aria-hidden className="inline-flex shrink-0">
      <EntryIcon entry={entry} iconClassName="size-3" />
    </span>
  );
}

export function CombProjectIcon({
  thread,
  data,
  className,
  reserveSlot = false,
}: {
  thread: CombThread;
  data: CombData;
  className?: string;
  /** Holds the icon's place when the project is gone, for rows whose icons line up. */
  reserveSlot?: boolean;
}) {
  const project = data.projectsByKey.get(thread.project.key);
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const fallbacks = useProjectIconFallbacks(project ?? null, groupingSettings);
  const iconClass = cn("size-3.5 shrink-0", className);
  if (project === undefined) return reserveSlot ? <span aria-hidden className={iconClass} /> : null;
  return (
    <ProjectFavicon project={project} fallbackProjects={fallbacks} className={iconClass} defer />
  );
}

/** Null for a dimension that has no picture of its own. */
export function groupIcon(group: CombGroup, data: CombData) {
  switch (group.dimension) {
    case "state":
      return <StateMark state={group.sample.state} />;
    case "project":
      return <CombProjectIcon thread={group.sample} data={data} />;
    case "provider":
    case "account":
    case "model":
      return <CombProviderIcon thread={group.sample} data={data} />;
    default:
      return null;
  }
}
