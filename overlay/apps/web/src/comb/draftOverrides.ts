/**
 * What Comb writes on a draft it opened: the account and machine it can take back later, and the
 * message handed over to the app's own composer.
 */
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";

import type {
  DraftId,
  DraftSessionState,
  DraftThreadEnvMode,
  useComposerDraftStore,
} from "../composerDraftStore";
import type { NewThreadHandler } from "../hooks/useHandleNewThread";

type DraftSessions = Readonly<Record<string, DraftSessionState>>;

/** The store as it was at one moment. */
type WrittenDrafts = Pick<
  ReturnType<typeof useComposerDraftStore.getState>,
  "draftThreadsByThreadKey" | "draftsByThreadKey"
>;

interface IntroducedModel {
  readonly providerInstanceId: string;
  readonly model: string;
  /** The stored object. Picking the same model again stores a new one, which is the user's. */
  readonly applied: ModelSelection;
  /** What the draft had before. */
  readonly previous: { readonly selection: ModelSelection | null; readonly explicit: boolean };
}

export interface CombDraftOverride {
  /** The machine the draft was kept on, and its project there. */
  readonly environmentId: string;
  readonly projectId: string;
  readonly introducedManualEnv: boolean;
  readonly introducedModelSelection?: IntroducedModel;
}

export interface CombDraftOverrideTracker {
  readonly get: (draftId: DraftId) => CombDraftOverride | undefined;
  readonly reset: () => void;
  /**
   * The draft sessions as they are now, to pass back as `before`. Also forgets the drafts that
   * are gone or that the user has put something in.
   */
  readonly snapshot: () => DraftSessions;
  /**
   * After `handleNewThread` opened a draft for one machine: applies `selection`, and remembers
   * what Comb changed. `written` is the store right after `handleNewThread` was called, so what
   * differs by now is the user's. False, with nothing applied, when the draft moved, has another
   * model or has content by now.
   */
  readonly claim: (input: {
    readonly draftId: DraftId;
    readonly projectRef: ScopedProjectRef;
    readonly before: DraftSessions;
    readonly written: WrittenDrafts;
    readonly selection: ModelSelection | null;
  }) => boolean;
  /**
   * Instead of `claim`, for a draft that `handleNewThread` kept on one machine but that is then
   * left as the user changed it: remembers the machine if Comb chose it, and writes nothing.
   */
  readonly keepMachine: (input: {
    readonly draftId: DraftId;
    readonly projectRef: ScopedProjectRef;
    readonly before: DraftSessions;
    readonly written: WrittenDrafts;
  }) => void;
  /**
   * After `handleNewThread` opened a draft for any machine: takes back what Comb had set on it,
   * leaving what the user set. `written` is as for `claim`. A draft that the user moved or gave
   * another model since is left as it is.
   */
  readonly release: (input: {
    readonly draftId: DraftId;
    readonly projectRef: ScopedProjectRef;
    readonly before: DraftSessions;
    readonly written: WrittenDrafts;
  }) => void;
}

/** What Comb itself set on an empty draft, which the app's next ordinary draft would inherit. */
export function createCombDraftOverrideTracker(deps: {
  readonly store: Pick<typeof useComposerDraftStore, "getState">;
  /** Whether the user has put anything in the draft, pending keys and uploads included. */
  readonly hasContent: (draftId: DraftId) => boolean;
}): CombDraftOverrideTracker {
  const { store, hasContent } = deps;
  const overrides = new Map<DraftId, CombDraftOverride>();

  const activeModel = (draftId: DraftId) => {
    const draft = store.getState().getComposerDraft(draftId);
    const selection = draft?.activeProvider
      ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
      : null;
    return { selection, explicit: draft?.modelSelectionExplicit === true };
  };

  /** Does nothing once the user, or the app's own reset of a reused draft, has replaced it. */
  const takeBackModel = (draftId: DraftId, override: CombDraftOverride | undefined) => {
    const introduced = override?.introducedModelSelection;
    if (introduced === undefined) return;
    const current = activeModel(draftId);
    if (!current.explicit || current.selection !== introduced.applied) return;
    // The store cannot drop one selection, so seed the draft again as the app does.
    store.getState().applyStickyState(draftId);
    const { selection, explicit } = introduced.previous;
    if (selection) {
      store.getState().setModelSelection(draftId, selection, { explicit, replaceOptions: true });
    }
  };

  /** Still where `handleNewThread` put it, for the project that was asked for. */
  const isInPlace = (
    session: DraftSessionState,
    projectRef: ScopedProjectRef,
    opened: DraftSessionState | undefined,
  ) =>
    [session, opened].every(
      (each) =>
        each?.environmentId === projectRef.environmentId && each.projectId === projectRef.projectId,
    ) && session.environmentSelection === opened?.environmentSelection;

  /** By identity, since each pick stores a new selection, also of the same model. */
  const keepsModel = (draftId: DraftId, written: WrittenDrafts) => {
    const then = written.draftsByThreadKey[draftId];
    const now = store.getState().getComposerDraft(draftId);
    const thenModels = Object.entries(then?.modelSelectionByProvider ?? {});
    const nowModels = new Map(Object.entries(now?.modelSelectionByProvider ?? {}));
    return (
      (then?.activeProvider ?? null) === (now?.activeProvider ?? null) &&
      (then?.modelSelectionExplicit === true) === (now?.modelSelectionExplicit === true) &&
      thenModels.length === nowModels.size &&
      thenModels.every(([provider, selection]) => nowModels.get(provider) === selection)
    );
  };

  /** Whether the draft is kept on its machine only because of Comb. */
  const ownsManual = (
    override: CombDraftOverride | undefined,
    session: DraftSessionState | undefined,
  ) =>
    override?.introducedManualEnv === true &&
    session?.environmentSelection === "manual" &&
    // Moving the draft to another machine or project was the user's choice.
    session.environmentId === override.environmentId &&
    session.projectId === override.projectId;

  /** Whether opening the draft kept it on its machine, and not a choice the user made before. */
  const introducedManual = (
    override: CombDraftOverride | undefined,
    session: DraftSessionState,
    earlier: DraftSessionState | undefined,
  ) =>
    session.environmentSelection === "manual" &&
    (earlier?.environmentSelection !== "manual" || ownsManual(override, earlier));

  return {
    get: (draftId) => overrides.get(draftId),
    reset: () => overrides.clear(),
    snapshot: () => {
      const sessions = store.getState().draftThreadsByThreadKey;
      for (const draftId of overrides.keys()) {
        if (sessions[draftId] === undefined || hasContent(draftId)) overrides.delete(draftId);
      }
      return sessions;
    },
    claim: ({ draftId, projectRef, before, written, selection }) => {
      const override = overrides.get(draftId);
      const session = store.getState().getDraftSession(draftId);
      overrides.delete(draftId);
      if (
        session === null ||
        !isInPlace(session, projectRef, written.draftThreadsByThreadKey[draftId]) ||
        hasContent(draftId)
      ) {
        return false;
      }
      const introducedManualEnv = introducedManual(override, session, before[draftId]);
      const place = {
        environmentId: projectRef.environmentId,
        projectId: projectRef.projectId,
        introducedManualEnv,
      };
      if (!keepsModel(draftId, written)) {
        // The model is the user's now, but the machine is still Comb's to give back.
        if (introducedManualEnv) overrides.set(draftId, place);
        return false;
      }
      takeBackModel(draftId, override);
      if (introducedManualEnv) overrides.set(draftId, place);
      let introducedModelSelection: IntroducedModel | undefined;
      if (selection !== null) {
        const previous = activeModel(draftId);
        store
          .getState()
          .setModelSelection(draftId, selection, { explicit: true, replaceOptions: true });
        const applied = activeModel(draftId).selection;
        if (applied === null) return false;
        introducedModelSelection = {
          providerInstanceId: applied.instanceId,
          model: applied.model,
          applied,
          previous,
        };
      }
      if (introducedModelSelection) overrides.set(draftId, { ...place, introducedModelSelection });
      return true;
    },
    keepMachine: ({ draftId, projectRef, before, written }) => {
      const override = overrides.get(draftId);
      const session = store.getState().getDraftSession(draftId);
      if (
        session === null ||
        !isInPlace(session, projectRef, written.draftThreadsByThreadKey[draftId])
      ) {
        overrides.delete(draftId);
        return;
      }
      if (!introducedManual(override, session, before[draftId])) return;
      // An account that Comb set earlier stays Comb's to take back too.
      overrides.set(draftId, {
        ...override,
        environmentId: projectRef.environmentId,
        projectId: projectRef.projectId,
        introducedManualEnv: true,
      });
    },
    release: ({ draftId, projectRef, before, written }) => {
      const override = overrides.get(draftId);
      overrides.delete(draftId);
      const session = store.getState().getDraftSession(draftId);
      if (override === undefined || session === null || hasContent(draftId)) return;
      const kept = written.draftThreadsByThreadKey[draftId];
      // Against `written` and not the override: for a project that is on several machines,
      // `handleNewThread` can itself reuse the draft on another one, and leaves it manual there.
      if (!isInPlace(session, projectRef, kept)) return;
      const ownsMachine =
        ownsManual(override, before[draftId]) && session.environmentSelection === "manual";
      const machine = {
        environmentId: projectRef.environmentId,
        projectId: projectRef.projectId,
        introducedManualEnv: true,
      };
      if (!keepsModel(draftId, written)) {
        // The model is the user's now, but the machine is still Comb's to give back next time.
        if (ownsMachine) overrides.set(draftId, machine);
        return;
      }
      takeBackModel(draftId, override);
      if (!ownsMachine) return;
      // The app clears these when it reuses a draft, so one that is left was chosen for it. A
      // branch is read from `written`, since an open page fills in the checked-out one.
      const hasWorkspace =
        kept === undefined ||
        kept.branch !== null ||
        session.worktreePath !== null ||
        session.workspaceExplicit === true ||
        session.checkoutPullRequest !== undefined;
      // That workspace is on this machine, so the machine goes back once the app has cleared it.
      if (hasWorkspace) overrides.set(draftId, machine);
      else store.getState().setDraftThreadContext(draftId, { environmentSelection: "auto" });
    },
  };
}

/** Runs compose requests one at a time so an overlapping compose cannot drop or clobber an override. */
export function createComposeSerializer() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const next = tail.catch(() => undefined).then(task);
    tail = next;
    return next;
  };
}

export interface FullDraftHandoffInput {
  readonly projectRef: ScopedProjectRef;
  /** Null leaves the model the app picks for a new draft. */
  readonly modelSelection: ModelSelection | null;
  readonly accountLabel?: string;
  readonly envMode?: DraftThreadEnvMode;
  readonly branch?: string | null;
  readonly startFromOrigin?: boolean;
  readonly interactionMode?: ProviderInteractionMode;
  readonly prompt: string;
}

export type FullDraftHandoffResult =
  | { readonly ok: true; readonly draftId: DraftId; readonly planNotice?: string }
  /** The draft may be open, but the caller still holds the only full copy of the text. */
  | { readonly ok: false; readonly reason: string; readonly keptText: true };

export interface FullDraftHandoffDeps {
  readonly store: Pick<typeof useComposerDraftStore, "getState">;
  readonly tracker: Pick<CombDraftOverrideTracker, "snapshot" | "claim" | "keepMachine" | "get">;
  readonly hasContent: (draftId: DraftId) => boolean;
  readonly handleNewThread: NewThreadHandler;
  /** Why the project or account cannot be used, checked before anything opens. */
  readonly readProblem: (input: FullDraftHandoffInput) => string | null;
}

const PLAN_NOTICE = "Opened in full draft. Verify Plan mode before sending";
const DRAFT_CHANGED = "The draft changed while it opened";

/** `opened` is the session as `handleNewThread` wrote it, so what differs is the user's. */
function keepsWorkspace(session: DraftSessionState, opened: DraftSessionState): boolean {
  if (session.promotedTo != null || session.worktreePath !== opened.worktreePath) return false;
  const sameMode =
    session.envMode === opened.envMode && session.startFromOrigin === opened.startFromOrigin;
  // The app fills in the project's own default late, and never marks it as chosen.
  if (!sameMode && (session.workspaceExplicit || opened.workspaceExplicit)) return false;
  // An open page fills in a missing base, and a local draft's branch follows the checkout.
  return opened.envMode === "local" || opened.branch === null || session.branch === opened.branch;
}

/**
 * Opens the app's own draft with this account, workspace and text. The text goes in last and only
 * into a draft that is still as it was opened, so neither copy of the user's text is lost.
 * Run it in the same serializer as every other use of `tracker`.
 */
export async function executeFullDraftHandoff(
  deps: FullDraftHandoffDeps,
  input: FullDraftHandoffInput,
): Promise<FullDraftHandoffResult> {
  const { store, tracker, hasContent, handleNewThread } = deps;
  const { projectRef, modelSelection, envMode, branch, startFromOrigin, interactionMode, prompt } =
    input;
  const failed = (reason: string): FullDraftHandoffResult => ({
    ok: false,
    reason,
    keptText: true,
  });

  const problem = deps.readProblem(input);
  if (problem !== null) return failed(problem);

  const before = tracker.snapshot();
  let written: WrittenDrafts;
  let opened: Awaited<ReturnType<NewThreadHandler>>;
  try {
    // Without `prompt`: a draft that already has text would be refused by `claim`.
    const opening = handleNewThread(projectRef, {
      environmentSelection: "manual",
      worktreePath: null,
      ...(envMode !== undefined ? { envMode } : {}),
      ...(branch !== undefined ? { branch } : {}),
      ...(startFromOrigin !== undefined ? { startFromOrigin } : {}),
    });
    written = store.getState();
    opened = await opening;
  } catch {
    return failed("The full draft could not be opened");
  }
  if (opened === null) return failed("The full draft could not be opened");

  // Nothing below waits, so the user cannot change the draft between a check and a write.
  // Everything is checked before `claim`, whose model would stay on a draft that is refused.
  const { draftId } = opened;
  const session = store.getState().getDraftSession(draftId);
  const openedSession = written.draftThreadsByThreadKey[draftId];
  if (
    session === null ||
    openedSession === undefined ||
    session.environmentId !== projectRef.environmentId ||
    session.projectId !== projectRef.projectId ||
    hasContent(draftId) ||
    !keepsWorkspace(session, openedSession) ||
    session.interactionMode !== openedSession.interactionMode
  ) {
    tracker.keepMachine({ draftId, projectRef, before, written });
    return failed(DRAFT_CHANGED);
  }
  if (
    !tracker.claim({ draftId, projectRef, before, written, selection: modelSelection }) ||
    hasContent(draftId)
  ) {
    return failed(DRAFT_CHANGED);
  }
  // Also for Default, since a reused empty draft can still be in Plan from before.
  if (interactionMode !== undefined) {
    store.getState().setDraftThreadContext(draftId, { interactionMode });
  }
  if (prompt.length > 0) store.getState().setPrompt(draftId, prompt);

  const draft = store.getState().getComposerDraft(draftId);
  const active = draft?.activeProvider
    ? draft.modelSelectionByProvider[draft.activeProvider]
    : undefined;
  const keepsModel =
    modelSelection === null ||
    (active?.instanceId === modelSelection.instanceId &&
      active === tracker.get(draftId)?.introducedModelSelection?.applied);
  if (!keepsModel || (draft?.prompt ?? "") !== prompt) {
    return failed("The full draft did not keep the message and account");
  }
  // The app's composer sends in Default whatever the draft says, so the user has to check.
  return { ok: true, draftId, ...(interactionMode === "plan" ? { planNotice: PLAN_NOTICE } : {}) };
}
