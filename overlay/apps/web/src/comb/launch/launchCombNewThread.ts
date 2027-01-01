import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  settlePromise,
} from "@t3tools/client-runtime/state/runtime";
import type { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  deriveComposerSendTitle,
  planComposerTurn,
  snapshotComposerSend,
} from "../../components/ChatView.logic";
import type { MessageResolver } from "../../i18n/messages";
import { newMessageId, newThreadId } from "../../lib/utils";
import type { startComposerTurn } from "../../state/threads";
import { ensureWorktreeLayoutApproved } from "../../worktreeLayoutApproval";
import type { LaunchTargetResolution, ResolvedLaunchTarget } from "./resolveLaunchTarget";

export type StartTurnTarget = Parameters<typeof startComposerTurn.run>[1];
export type StartTurnResult = AtomCommandResult<unknown, unknown>;

export type LaunchRevalidation =
  | LaunchTargetResolution
  /** The draft changed since it was sent. */
  | { readonly status: "stale"; readonly reason: string };

export type LaunchCombNewThreadResult =
  | { readonly ok: true; readonly threadKey: string; readonly threadRef: ScopedThreadRef }
  | {
      readonly ok: false;
      readonly kind: "cancelled" | "blocked" | "stale" | "failed" | "uncertain";
      readonly reason?: string;
      /** Only for `uncertain`: the thread that may exist. */
      readonly threadKey?: string;
    };

export interface LaunchCombNewThreadInput {
  readonly target: ResolvedLaunchTarget;
  readonly prompt: string;
  readonly messages: MessageResolver;
  /** `useOrchestrationCommand(startComposerTurn, { reportFailure: false })`. */
  readonly startTurn: (target: StartTurnTarget) => Promise<StartTurnResult>;
  /**
   * The draft and target as they are at this moment, so it must not read them from the render the
   * send came from. Runs right before the dispatch, after any approval dialog.
   */
  readonly revalidate: () => LaunchRevalidation | Promise<LaunchRevalidation>;
  readonly ensureLayoutApproved?: typeof ensureWorktreeLayoutApproved;
  readonly createThreadId?: () => ThreadId;
  readonly createMessageId?: () => MessageId;
  readonly nowIso?: () => string;
}

const STALE_REASON = "The launch settings changed. Review them and send again.";

/** What the user agreed to run. A local thread only records its branch, so that may move on. */
const launchIdentity = (target: ResolvedLaunchTarget) =>
  JSON.stringify([
    target.environmentId,
    target.projectId,
    target.workspaceRoot,
    target.modelSelection.instanceId,
    target.modelSelection.model,
    target.modelSelection.options ?? [],
    target.runtimeMode,
    target.interactionMode,
    target.envMode,
    ...(target.envMode === "worktree"
      ? [
          target.startFromOrigin,
          target.branch,
          target.plainProjectBaseBranch ?? null,
          target.repositories?.map((repository) => repository.path) ?? null,
          target.isGitRepo ?? null,
        ]
      : []),
  ]);

const planFirstTurn = (target: ResolvedLaunchTarget, messageText: string) =>
  planComposerTurn({
    messageText,
    sendQueuesBehindSetup: false,
    isServerThread: false,
    activeMessageCount: 0,
    sendEnvMode: target.envMode,
    worktreePath: null,
    activeThreadBranch: target.branch,
    projectIsGitRepo: target.isGitRepo,
    plainProjectBaseBranch: target.plainProjectBaseBranch,
    isScratchProject: target.isScratchProject,
    resumeCompactionTokens: null,
    keepFullHistory: false,
    phase: "disconnected",
    dispatchMode: "auto",
    freshContext: false,
  });

/** Everything before the dispatch: the target to send, or why nothing is sent. */
async function confirmTarget(
  input: LaunchCombNewThreadInput,
): Promise<ResolvedLaunchTarget | Extract<LaunchCombNewThreadResult, { ok: false }>> {
  const { target, revalidate, ensureLayoutApproved = ensureWorktreeLayoutApproved } = input;
  if (target.envMode === "worktree") {
    const approval = await ensureLayoutApproved({
      environmentId: target.environmentId,
      projectId: target.projectId,
      projectTitle: target.projectTitle,
    });
    if (approval.status === "cancelled") return { ok: false, kind: "cancelled" };
    if (approval.status === "blocked") {
      return { ok: false, kind: "blocked", reason: approval.message };
    }
  }
  const current = await revalidate();
  if (current.status === "blocked") return { ok: false, kind: "blocked", reason: current.reason };
  if (current.status !== "ready") return { ok: false, kind: "stale", reason: current.reason };
  return launchIdentity(current.target) === launchIdentity(target)
    ? current.target
    : { ok: false, kind: "stale", reason: STALE_REASON };
}

/**
 * Starts a new thread as the app's composer does for a draft's first message. It takes no lock, so
 * the caller keeps a second press from launching twice, and it keeps the draft until `ok`.
 */
export async function launchCombNewThread(
  input: LaunchCombNewThreadInput,
): Promise<LaunchCombNewThreadResult> {
  const { messages } = input;
  const snapshot = snapshotComposerSend({
    prompt: input.prompt,
    images: [],
    files: [],
    terminalContexts: [],
    sendableTerminalContexts: [],
    previewAnnotations: [],
    reviewComments: [],
    threadContexts: [],
    environmentContexts: [],
    replyTo: null,
  });
  const text = snapshot.messageText;
  if (text.length === 0) return { ok: false, kind: "blocked", reason: "Write a message first." };
  const firstPlan = planFirstTurn(input.target, text);
  if (
    firstPlan.missingWorktreeBaseBranch ||
    // Without a base to prepare, this would run in the project folder.
    (input.target.envMode === "worktree" && firstPlan.baseBranchForWorktree === null)
  ) {
    return {
      ok: false,
      kind: "blocked",
      reason: "Choose a base branch for the new worktree.",
    };
  }

  let confirmed: Awaited<ReturnType<typeof confirmTarget>>;
  try {
    confirmed = await confirmTarget(input);
  } catch (error) {
    return {
      ok: false,
      kind: "failed",
      reason: thrownErrorMessage(error, messages) ?? "Could not prepare the thread.",
    };
  }
  if ("ok" in confirmed) return confirmed;
  const target = confirmed;

  const { baseBranchForWorktree } = planFirstTurn(target, text);
  const title = deriveComposerSendTitle(snapshot, messages);
  const threadRef = scopeThreadRef(target.environmentId, (input.createThreadId ?? newThreadId)());
  const threadKey = scopedThreadKey(threadRef);
  const createdAt = (input.nowIso ?? (() => new Date().toISOString()))();
  const { modelSelection, runtimeMode, interactionMode } = target;
  let sent = false;
  const settled = await settlePromise(() =>
    input.startTurn({
      environmentId: target.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: {
          messageId: (input.createMessageId ?? newMessageId)(),
          role: "user",
          text,
          attachments: [],
        },
        modelSelection,
        titleSeed: title,
        runtimeMode,
        interactionMode,
        bootstrap: {
          createThread: {
            projectId: target.projectId,
            title,
            modelSelection,
            runtimeMode,
            interactionMode,
            branch: target.branch,
            worktreePath: null,
            createdAt,
          },
          ...(baseBranchForWorktree === null
            ? {}
            : {
                prepareWorktree: {
                  projectCwd: target.workspaceRoot,
                  ...(baseBranchForWorktree === undefined
                    ? target.plainProjectBaseBranch && {
                        plainProjectBaseBranch: target.plainProjectBaseBranch,
                      }
                    : { baseBranch: baseBranchForWorktree }),
                  ...(target.startFromOrigin ? { startFromOrigin: true } : {}),
                  ...(target.repositories ? { repositories: target.repositories } : {}),
                },
                runSetupScript: true,
              }),
        },
        createdAt,
        waitForSession: true,
        onSent: () => {
          sent = true;
        },
      },
    }),
  );
  const result = settled._tag === "Success" ? settled.value : settled;
  if (result._tag === "Success") return { ok: true, threadKey, threadRef };
  // Before it was sent, a lost connection means that no thread was made.
  if (sent && isAtomCommandOutcomeUnknown(result)) {
    return {
      ok: false,
      kind: "uncertain",
      reason: "The thread may have started. Check the list before you send again.",
      threadKey,
    };
  }
  return {
    ok: false,
    kind: "failed",
    reason: isAtomCommandInterrupted(result)
      ? "The message was not sent."
      : atomCommandFailureMessage(result, messages),
  };
}
