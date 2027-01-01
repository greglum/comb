/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { type ReactNode, useState } from "react";

import { isElectron } from "../../env";
import { Button } from "../../components/ui/button";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { cn } from "../../lib/utils";
import type { CombData } from "../host";
import type { FleetPulseData, PulseState, CombCounts, CombState, CombThread } from "../types";
import type { GithubInboxState } from "../useGithubInbox";
import type { GithubProfileState } from "../useGithubProfile";
import { useUnreadNotificationCount } from "../useCombNotifications";
import { useAccountCapacity } from "./accountParts";
import { CockpitWidgetsMenu } from "./CockpitWidgetsMenu";
import {
  type CockpitWidgetId,
  deckLayout,
  resolveVisibleWidgets,
  useCockpitWidgets,
} from "./cockpitWidgets";
import { FleetHealthStrip, ProjectLoad } from "./FleetCharts";
import { FleetMap } from "./FleetMap";
import { FleetMapLiveThread } from "./FleetMapLiveThread";
import type { FleetMapWorkflow } from "./fleetMapTypes";
import { type FleetMapView, setFleetMapView } from "./fleetMapView";
import { GithubInbox } from "./GithubInboxPanel";
import { GithubShippingWidget } from "./GithubShippingWidget";
import { AccountsSection, AttentionSection } from "./PulseCards";
import type { InboxDraftRequest, InboxDraftResult } from "./CombHomeComposer";
import { OverviewFilters } from "./OverviewFilters";
import { CombNotificationsPanel } from "./CombNotificationsPanel";

/** What only the map offers, on top of the actions the overview has too. */
export type FleetMapActionProps = Pick<
  FleetMapWorkflow,
  "onToggleSnoozed" | "onNewThread" | "closeChatRef"
>;

export interface FleetPulseProps {
  readonly tab: FleetMapView["tab"];
  readonly pulse: FleetPulseData;
  readonly data: CombData;
  readonly githubInbox: GithubInboxState;
  readonly githubProfile: GithubProfileState;
  /** Docked under whichever view is up. */
  readonly agentSlot: ReactNode;
  /** Account keys the outline is filtered to now. */
  readonly activeAccounts: ReadonlyArray<string>;
  /** Project keys the outline is filtered to now. */
  readonly activeProjects: ReadonlyArray<string>;
  /** By state, before a picked or typed state narrows them. */
  readonly counts: CombCounts;
  readonly activeStates: ReadonlySet<CombState>;
  readonly onToggleState: (state: PulseState) => void;
  /** Where no outline shows the search and status, so any filter is named, not only a picked one. */
  readonly showScopedBanner: boolean;
  readonly onOpen: (thread: CombThread) => void;
  /** By key, for a notification whose thread may not be loaded. */
  readonly onOpenThread: (key: string) => void;
  readonly onSettle: (thread: CombThread) => void;
  readonly onFilterAccount: (accountKey: string) => void;
  readonly onFilterProject: (projectKey: string) => void;
  /** Drafts in the composer of `agentSlot`, and never sends. */
  readonly onPrefillInboxDraft: (request: InboxDraftRequest) => InboxDraftResult;
  readonly onShowNeedsYou: () => void;
  readonly onShowBlocked: () => void;
  readonly onClearScope: () => void;
  readonly mapActions?: FleetMapActionProps | undefined;
}

/** On its own, so a new notification redraws the pill and not the whole home. */
function UnreadNotificationsPill() {
  const count = useUnreadNotificationCount();
  if (count === 0) return null;
  // Muted text alone is too faint on the tint of a pressed or hovered tab.
  return (
    <span className="text-xs text-(--comb-capacity-ink) tabular-nums">
      {count}
      <span className="sr-only"> unread</span>
    </span>
  );
}

/** An open preview may take more of the deck, which still leaves the row below it on screen. */
const ROOM_FOR_PREVIEW = "@[700px]/cockpit:has-data-attention-preview:max-h-[70cqh]";
/** Keeps the hairline beside a taller neighbour whole, since these slots have a cap of their own. */
const BESIDE_PREVIEW = "@[700px]/cockpit:min-h-full";

/**
 * One place in the Overview deck. Stacked on a narrow pane, every one after the first has a line
 * above it; from 700px up `deckLayout` knows which neighbours there are.
 */
const DECK_SLOT =
  "grid min-h-0 min-w-0 border-border/40 @max-[700px]/cockpit:not-first:border-t @max-[700px]/cockpit:not-first:pt-4";

export function FleetPulse({
  tab,
  pulse,
  data,
  githubInbox,
  githubProfile,
  agentSlot,
  activeAccounts,
  activeProjects,
  counts,
  activeStates,
  onToggleState,
  showScopedBanner,
  onOpen,
  onOpenThread,
  onSettle,
  onFilterAccount,
  onFilterProject,
  onPrefillInboxDraft,
  onShowNeedsYou,
  onShowBlocked,
  onClearScope,
  mapActions,
}: FleetPulseProps) {
  const capacityOf = useAccountCapacity(data);
  const [widgetsMenuOpen, setWidgetsMenuOpen] = useState(false);
  const hasNeedsYou = pulse.needsYou.length > 0;
  const hasBlocked = pulse.blocked.length > 0;
  const widgets = useCockpitWidgets();
  const availability = {
    inbox: githubInbox.status === "ready",
    shipping: githubProfile.status === "ready",
  };
  const visibleWidgets = resolveVisibleWidgets(widgets.preferences, availability).map(
    ({ id }) => id,
  );
  const shows = (id: CockpitWidgetId) => visibleWidgets.includes(id);
  const attentionCount = (Number(hasNeedsYou) + Number(hasBlocked)) as 0 | 1 | 2;
  const layout = deckLayout(attentionCount, visibleWidgets);
  const showsFilters = tab === "overview" && showScopedBanner && pulse.scoped;

  return (
    <div className="group/cockpit @container/cockpit flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        className={cn(
          "flex w-full shrink-0 flex-col border-b border-border/40",
          showScopedBanner ? "pt-3 pb-2" : "min-h-(--workspace-topbar-height) justify-center py-1",
          !showScopedBanner && isElectron && "drag-region",
        )}
      >
        <h1 className="sr-only">Comb home</h1>
        <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-2 px-4 @[448px]/cockpit:px-6 @[1100px]/cockpit:px-8">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <ToggleGroup
              aria-label="Home view"
              variant="default"
              size="sm"
              className="order-1"
              value={[tab]}
              // Pressing the view already shown reports none, and one is always shown.
              onValueChange={([next]) => {
                if (next === "overview" || next === "map" || next === "notifications") {
                  setFleetMapView({ tab: next });
                }
              }}
            >
              <Toggle value="overview">Overview</Toggle>
              <Toggle value="map">Fleet map</Toggle>
              <Toggle value="notifications">
                Notifications <UnreadNotificationsPill />
              </Toggle>
            </ToggleGroup>
            {tab === "overview" ? (
              <div className="order-2 @[960px]/cockpit:order-3">
                <CockpitWidgetsMenu
                  widgets={widgets}
                  availability={availability}
                  open={widgetsMenuOpen}
                  onOpenChange={setWidgetsMenuOpen}
                  unavailableReasons={{
                    ...(githubInbox.status === "hidden"
                      ? { "github-inbox": githubInbox.reason }
                      : {}),
                    ...(githubProfile.status === "hidden"
                      ? { "github-shipping": githubProfile.reason }
                      : {}),
                  }}
                />
              </div>
            ) : null}
            {tab === "overview" && data.ready ? (
              <div
                className={cn(
                  "order-3 min-w-0 basis-full @[960px]/cockpit:order-2 @[960px]/cockpit:flex @[960px]/cockpit:flex-1 @[960px]/cockpit:basis-0",
                  showScopedBanner ? "flex" : "hidden",
                )}
              >
                <FleetHealthStrip
                  counts={counts}
                  activeStates={activeStates}
                  onToggleState={onToggleState}
                />
              </div>
            ) : null}
          </div>
          {showsFilters ? (
            <OverviewFilters
              data={data}
              activeAccounts={activeAccounts}
              activeProjects={activeProjects}
              totalActive={pulse.totalUnsettled}
              onFilterAccount={onFilterAccount}
              onFilterProject={onFilterProject}
              onClear={onClearScope}
            />
          ) : null}
        </div>
      </div>

      {/* Every view fits a desktop pane. This scrolls only for a narrow or very short one, and
          never around the map, which pans instead. */}
      {tab === "overview" ? (
        <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div
            data-comb-overview=""
            className="mx-auto flex w-full max-w-[1440px] shrink-0 grow flex-col gap-4 px-4 pt-4 pb-2 @[448px]/cockpit:px-6 @[700px]/cockpit:flex-1 @[1100px]/cockpit:px-8"
          >
            {hasNeedsYou || hasBlocked ? null : !data.ready || pulse.scoped ? (
              <p role="status" className="shrink-0 px-2 text-sm text-muted-foreground">
                {!data.ready ? "Loading threads…" : "Nothing in this view needs you or is blocked."}
              </p>
            ) : (
              <p role="status" className="sr-only">
                Nothing needs you or is blocked right now.
              </p>
            )}

            {/* Takes all the height above the composer, and each list scrolls in its share of it. */}
            <div
              className={cn(
                "grid shrink-0 gap-y-4 @[700px]/cockpit:min-h-[360px] @[700px]/cockpit:flex-1 @[700px]/cockpit:shrink @[700px]/cockpit:gap-y-0 @[700px]/cockpit:[container-type:size]",
                layout.grid,
              )}
            >
              {hasNeedsYou ? (
                <div className={cn(DECK_SLOT, layout.needsYou, ROOM_FOR_PREVIEW)}>
                  <AttentionSection
                    title="Needs you"
                    state="needsYou"
                    threads={pulse.needsYou}
                    kind="needsYou"
                    nowMs={data.now}
                    onShowAll={onShowNeedsYou}
                    onOpen={onOpen}
                    onSettle={onSettle}
                  />
                </div>
              ) : null}
              {hasBlocked ? (
                <div className={cn(DECK_SLOT, layout.blocked, BESIDE_PREVIEW)}>
                  <AttentionSection
                    title="Blocked"
                    state="failed"
                    threads={pulse.blocked}
                    kind="blocked"
                    nowMs={data.now}
                    onShowAll={onShowBlocked}
                    onOpen={onOpen}
                  />
                </div>
              ) : null}
              {shows("accounts") ? (
                <div className={cn(DECK_SLOT, layout.accounts)}>
                  <AccountsSection
                    accounts={pulse.accounts}
                    capacityOf={capacityOf}
                    activeAccounts={activeAccounts}
                    data={data}
                    onFilterAccount={onFilterAccount}
                  />
                </div>
              ) : null}
              {shows("projects") ? (
                <div className={cn(DECK_SLOT, layout.projects)}>
                  <ProjectLoad
                    projects={pulse.projects}
                    data={data}
                    activeProjects={activeProjects}
                    onFilterProject={onFilterProject}
                    onOpenThread={onOpen}
                  />
                </div>
              ) : null}
              {shows("github-shipping") || shows("github-inbox") ? (
                <div className={cn(DECK_SLOT, layout.github, BESIDE_PREVIEW)}>
                  {shows("github-shipping") ? (
                    <GithubShippingWidget
                      profile={githubProfile}
                      nowMs={data.now}
                      projects={data.projects}
                      activeProjects={activeProjects}
                      onFilterProject={onFilterProject}
                      className={layout.shipping}
                    />
                  ) : null}
                  {shows("github-inbox") ? (
                    <GithubInbox
                      inbox={githubInbox}
                      threads={data.threads}
                      projects={data.projects}
                      activeProjects={activeProjects}
                      nowMs={data.now}
                      onOpen={onOpen}
                      onFilterProject={onFilterProject}
                      onPrefillDraft={onPrefillInboxDraft}
                      className={layout.inbox}
                    />
                  ) : null}
                </div>
              ) : null}
              {visibleWidgets.length === 0 ? (
                <div
                  className={cn(
                    "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 self-start px-2",
                    layout.empty,
                  )}
                >
                  <p className="text-sm text-muted-foreground">No widgets to show</p>
                  <Button size="xs" variant="ghost-muted" onClick={() => setWidgetsMenuOpen(true)}>
                    Choose widgets
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col",
            tab === "map" ? "overflow-hidden" : "overflow-y-auto",
          )}
        >
          {tab === "map" ? (
            <FleetMap
              data={data}
              capacityOf={capacityOf}
              onOpen={onOpen}
              githubInbox={githubInbox}
              renderThreadPreview={(thread) => (
                <FleetMapLiveThread key={thread.key} thread={thread} onOpenFull={onOpen} />
              )}
              workflow={{
                onSettle,
                onFilterAccount,
                onFilterProject,
                activeAccounts,
                activeProjects,
                ...mapActions,
              }}
            />
          ) : (
            <CombNotificationsPanel data={data} onOpenThread={onOpenThread} />
          )}
        </div>
      )}

      <div
        className={cn(
          // The chat beside the map has a message box of its own. Hidden, this one stays mounted.
          "group-has-data-map-chat/cockpit:hidden",
          "chat-composer-lane w-full shrink-0 @max-[700px]/cockpit:px-4",
          tab === "overview" ? "pt-3 pb-4" : "pt-2 pb-3",
        )}
      >
        {agentSlot}
      </div>
    </div>
  );
}
