import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  type Ref,
  type RefCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

import { isEditableFocused } from "../../lib/editableFocus";
import type { FleetSelectedModel } from "../fleetProviders";
import { deriveNewThreadSuggestions } from "../fleetSuggestions";
import type { CombData } from "../host";
import { chosenModel } from "../launch/newThreadDrafts";
import { launchProjectKey, resolveLaunchModel } from "../launch/resolveLaunchTarget";
import { type CombNewThreadState, useCombNewThread } from "../launch/useCombNewThread";
import { safeInboxPullRequests } from "../safeInboxSignals";
import type { GithubInboxState } from "../useGithubInbox";
import type { CombActions } from "../useCombActions";
import type { FleetMapView } from "./fleetMapView";
import { CombComposer } from "./CombComposer";
import { useSuggestionStrip } from "./useSuggestionStrip";

/** A prompt from `buildInboxDraft`, and the project to draft it for. */
export interface InboxDraftRequest {
  readonly projectKey: string;
  readonly prompt: string;
}

/** Only "drafted" changed anything. */
export type InboxDraftResult = "drafted" | "occupied" | "unavailable";

export interface CombHomeComposerHandle {
  /** Drafts the prompt and focuses the composer. Sending stays with the user. */
  readonly prefillInboxDraft: (request: InboxDraftRequest) => InboxDraftResult;
}

interface CombHomeComposerProps {
  readonly handleRef?: Ref<CombHomeComposerHandle>;
  readonly tab: FleetMapView["tab"];
  readonly githubInbox: GithubInboxState;
  readonly data: CombData;
  /** Project keys the queue is filtered to now. */
  readonly activeProjects: ReadonlyArray<string>;
  readonly actions: CombActions;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly composerRef: RefCallback<HTMLTextAreaElement>;
  readonly isStillOnHome: () => boolean;
  readonly onOpenThread: (threadKey: string) => void;
}

/** The model a launch would use, also while something else still blocks that launch. */
function shownModel(
  { project, workspace, draft, providers }: CombNewThreadState,
  data: CombData,
): FleetSelectedModel | null {
  const serverConfig = workspace?.serverConfig ?? null;
  if (project === null || workspace === null || serverConfig === null) return null;
  const resolved = resolveLaunchModel({
    data,
    project,
    serverConfig,
    unifiedSettings: workspace.unifiedSettings,
    chosen: chosenModel(draft),
  });
  if ("error" in resolved) return null;
  const { instanceId, model: slug } = resolved.selection;
  const provider = providers.find((each) => each.instanceId === instanceId);
  const model = provider?.models.find((each) => each.slug === slug);
  if (provider === undefined || model === undefined) return null;
  return {
    instanceId,
    model: slug,
    modelLabel: model.label,
    accountLabel: provider.displayName,
    provider,
  };
}

/** Holds the draft and the suggestions of the composer on the Comb home. */
export function CombHomeComposer({
  handleRef,
  tab,
  githubInbox,
  data,
  activeProjects,
  actions,
  defaultProjectRef,
  composerRef,
  isStillOnHome,
  onOpenThread,
}: CombHomeComposerProps) {
  const textarea = useRef<HTMLTextAreaElement | null>(null);

  const newThread = useCombNewThread({
    data,
    activeProjectKey: activeProjects.length === 1 ? (activeProjects[0] ?? null) : null,
    defaultProjectRef,
    actions,
    isStillOnHome,
    onOpenLaunchedThread: onOpenThread,
    onRefocusComposer: () => {
      // A launch can take a while, and by then the user may be typing in the search.
      if (!isEditableFocused()) textarea.current?.focus();
    },
  });
  const { project, draft } = newThread;

  const [prefillCount, setPrefillCount] = useState(0);
  useImperativeHandle(handleRef, () => ({
    prefillInboxDraft: (request) => {
      const result = newThread.prefill(request.projectKey, request.prompt);
      if (result === "drafted") setPrefillCount((count) => count + 1);
      return result;
    },
  }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses once per prefill, after the commit that shows its text and after the closing popover has given the focus back to its trigger
  useEffect(() => {
    if (prefillCount === 0) return;
    const frame = requestAnimationFrame(() => {
      const box = textarea.current;
      if (box === null) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [prefillCount]);

  const strip = useSuggestionStrip({
    candidates: deriveNewThreadSuggestions({
      project,
      threads: data.threads,
      inboxPullRequests: safeInboxPullRequests(githubInbox, data.now),
    }),
    scope: project === null ? "none" : launchProjectKey(project),
    paused: !data.ready,
  });

  return (
    <CombComposer
      compact={tab === "map"}
      composerRef={(node) => {
        textarea.current = node;
        return composerRef(node);
      }}
      // The pane around Home, where the keys are still Comb's.
      onEscapeToPane={() =>
        textarea.current
          ?.closest<HTMLElement>('[data-comb-column="detail"]')
          ?.focus({ preventScroll: true })
      }
      newThread={{
        text: draft.text,
        setText: newThread.setText,
        busy: newThread.dispatching,
        replaced: newThread.canRestoreDraft,
        restoreDraft: newThread.restoreDraft,
        projects: data.projects,
        selectedProject: project,
        resolution: newThread.resolution,
        workspace: newThread.workspace,
        providers: newThread.providers,
        capacityOf: newThread.capacityOf,
        selectedModel: shownModel(newThread, data),
        envMode: draft.envMode,
        baseBranch: draft.baseBranch,
        interactionMode: draft.interactionMode,
        onSelectProject: (next) => newThread.selectProject(launchProjectKey(next)),
        onSelectModel: newThread.selectModel,
        onSelectEnvMode: newThread.selectEnvMode,
        onSelectBaseBranch: newThread.selectBaseBranch,
        onSelectInteractionMode: newThread.selectInteractionMode,
        uncertainThreadKey: newThread.uncertainThreadKey,
        onOpenUncertainThread: () => newThread.openUncertainThread(),
        onDismissUncertain: newThread.dismissUncertainThread,
        onLaunchForeground: () => void newThread.launch("foreground"),
        onLaunchBackground: () => void newThread.launch("background"),
        onOpenFullDraft: () => void newThread.handoffToFullDraft(),
      }}
      suggestions={{
        items: strip.items,
        topGhost: strip.items.find((item) => !item.disabled) ?? null,
        onDismiss: strip.dismiss,
        onInteractChange: strip.setInteracting,
        // The composer has already taken the focus from the chip.
        onClickChip: (id) => {
          const valid = strip.revalidate(id);
          if (valid !== null) newThread.replaceText(valid.prompt);
        },
        onAcceptGhost: ({ prompt }) => newThread.setText(prompt),
      }}
    />
  );
}
