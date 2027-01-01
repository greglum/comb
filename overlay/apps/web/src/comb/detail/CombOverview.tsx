import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { type Ref, type RefCallback, useRef } from "react";

import { buildFleetPulse } from "../cuts";
import type { CombData } from "../host";
import type { PulseState, CombSlice, CombState, CombThread } from "../types";
import type { GithubInboxState } from "../useGithubInbox";
import type { GithubProfileState } from "../useGithubProfile";
import type { CombActions } from "../useCombActions";
import type { FleetMapView } from "./fleetMapView";
import { type FleetMapActionProps, FleetPulse } from "./FleetPulse";
import { CombHomeComposer, type CombHomeComposerHandle } from "./CombHomeComposer";

export interface CombOverviewProps {
  readonly ref: Ref<HTMLDivElement>;
  readonly tab: FleetMapView["tab"];
  readonly githubInbox: GithubInboxState;
  readonly githubProfile: GithubProfileState;
  readonly actions: CombActions;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly composerRef: RefCallback<HTMLTextAreaElement>;
  /** Read when a launch ends, so it must not answer from an old render. */
  readonly isStillOnHome: () => boolean;
  readonly slice: CombSlice;
  readonly narrowed: boolean;
  readonly data: CombData;
  readonly activeAccounts: ReadonlyArray<string>;
  readonly activeProjects: ReadonlyArray<string>;
  readonly activeStates: ReadonlySet<CombState>;
  readonly onToggleState: (state: PulseState) => void;
  readonly showScopedBanner: boolean;
  readonly onOpen: (thread: CombThread) => void;
  readonly onOpenThread: (key: string) => void;
  readonly onSettle: (thread: CombThread) => void;
  readonly onFilterAccount: (accountKey: string) => void;
  readonly onFilterProject: (projectKey: string) => void;
  readonly onShowNeedsYou: () => void;
  readonly onShowBlocked: () => void;
  readonly onClearScope: () => void;
  readonly mapActions?: FleetMapActionProps | undefined;
}

/** The Comb home, and the composer that its GitHub inbox can draft in. */
export function CombOverview({
  ref,
  tab,
  githubInbox,
  githubProfile,
  actions,
  defaultProjectRef,
  composerRef,
  isStillOnHome,
  slice,
  narrowed,
  data,
  activeAccounts,
  activeProjects,
  activeStates,
  onToggleState,
  showScopedBanner,
  onOpen,
  onOpenThread,
  onSettle,
  onFilterAccount,
  onFilterProject,
  onShowNeedsYou,
  onShowBlocked,
  onClearScope,
  mapActions,
}: CombOverviewProps) {
  const composerHandleRef = useRef<CombHomeComposerHandle | null>(null);
  const pulse = buildFleetPulse(slice, narrowed, data.availableAccounts);
  return (
    <div ref={ref} data-comb-pulse className="flex min-h-0 flex-1 flex-col">
      <FleetPulse
        tab={tab}
        pulse={pulse}
        data={data}
        githubInbox={githubInbox}
        githubProfile={githubProfile}
        activeAccounts={activeAccounts}
        activeProjects={activeProjects}
        counts={slice.counts}
        activeStates={activeStates}
        onToggleState={onToggleState}
        showScopedBanner={showScopedBanner}
        agentSlot={
          <CombHomeComposer
            handleRef={composerHandleRef}
            tab={tab}
            githubInbox={githubInbox}
            data={data}
            activeProjects={activeProjects}
            actions={actions}
            defaultProjectRef={defaultProjectRef}
            composerRef={composerRef}
            isStillOnHome={isStillOnHome}
            onOpenThread={onOpenThread}
          />
        }
        onOpen={onOpen}
        onOpenThread={onOpenThread}
        onSettle={onSettle}
        onFilterAccount={onFilterAccount}
        onFilterProject={onFilterProject}
        onPrefillInboxDraft={(request) =>
          composerHandleRef.current?.prefillInboxDraft(request) ?? "unavailable"
        }
        onShowNeedsYou={onShowNeedsYou}
        onShowBlocked={onShowBlocked}
        onClearScope={onClearScope}
        mapActions={mapActions}
      />
    </div>
  );
}
