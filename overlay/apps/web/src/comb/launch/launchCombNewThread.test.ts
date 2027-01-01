import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  launchCombNewThread,
  type LaunchCombNewThreadInput,
  type StartTurnResult,
  type StartTurnTarget,
} from "./launchCombNewThread";
import type { ResolvedLaunchTarget } from "./resolveLaunchTarget";

const LOCAL: ResolvedLaunchTarget = {
  environmentId: EnvironmentId.make("env-1"),
  projectId: ProjectId.make("app"),
  projectKey: "env-1:app",
  projectTitle: "App",
  workspaceRoot: "/repos/app",
  modelSelection: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-x",
    options: [{ id: "reasoningEffort", value: "high" }],
  },
  runtimeMode: "approval-required",
  interactionMode: "plan",
  envMode: "local",
  startFromOrigin: false,
  branch: "feature",
  isGitRepo: true,
  isScratchProject: false,
  providerSupportsPlan: true,
};
const WORKTREE: ResolvedLaunchTarget = {
  ...LOCAL,
  envMode: "worktree",
  startFromOrigin: true,
  branch: "main",
  repositories: [{ path: "/repos/app/api" }],
};

/** Records the order of the steps, and what was dispatched. */
async function launch(target: ResolvedLaunchTarget, patch: Partial<LaunchCombNewThreadInput> = {}) {
  const steps: string[] = [];
  const sent: StartTurnTarget[] = [];
  const onSent = vi.fn();
  const {
    ensureLayoutApproved = async () => ({ status: "proceed" as const }),
    revalidate = () => ({ status: "ready" as const, target }),
    startTurn = async (): Promise<StartTurnResult> => AsyncResult.success(undefined),
    ...rest
  } = patch;
  const result = await launchCombNewThread({
    target,
    prompt: "  Fix the login bug  ",
    messages: mSource,
    threadId: ThreadId.make("thread-1"),
    onSent,
    ...rest,
    ensureLayoutApproved: (input) => {
      steps.push("approve");
      return ensureLayoutApproved(input);
    },
    revalidate: () => {
      steps.push("revalidate");
      return revalidate();
    },
    startTurn: (turn) => {
      steps.push("dispatch");
      sent.push(turn);
      return startTurn(turn);
    },
  });
  return { result, steps, onSent, input: sent[0]?.input };
}

describe("launchCombNewThread", () => {
  it("approves, revalidates, then dispatches a worktree launch in full", async () => {
    const { result, steps, input } = await launch(WORKTREE);
    expect(steps).toEqual(["approve", "revalidate", "dispatch"]);
    expect(result).toEqual({ ok: true });
    const settings = {
      modelSelection: WORKTREE.modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "plan",
    };
    expect(input).toMatchObject({
      ...settings,
      // The server runs a repeated command once, so both stay the same for one thread.
      threadId: "thread-1",
      commandId: "comb-launch:thread-1",
      message: { text: "Fix the login bug", role: "user" },
      titleSeed: "Fix the login bug",
      waitForSession: true,
      bootstrap: {
        createThread: {
          ...settings,
          projectId: "app",
          title: "Fix the login bug",
          branch: "main",
          worktreePath: null,
        },
        prepareWorktree: {
          projectCwd: "/repos/app",
          baseBranch: "main",
          startFromOrigin: true,
          repositories: [{ path: "/repos/app/api" }],
        },
        runSetupScript: true,
      },
    });
  });

  it("asks for no approval and prepares no worktree for a local launch", async () => {
    // The checkout moved on since the send; a local thread only records it.
    const { steps, input } = await launch(LOCAL, {
      revalidate: () => ({ status: "ready", target: { ...LOCAL, branch: "next" } }),
    });
    expect(steps).toEqual(["revalidate", "dispatch"]);
    expect(input).toMatchObject({
      titleSeed: "Fix the login bug",
      bootstrap: { createThread: { branch: "next" } },
    });
    expect(input?.bootstrap).not.toHaveProperty("prepareWorktree");
    expect(input?.bootstrap).not.toHaveProperty("runSetupScript");
  });

  it("dispatches nothing when the setup commands are cancelled or blocked", async () => {
    const cancelled = await launch(WORKTREE, {
      ensureLayoutApproved: async () => ({ status: "cancelled" }),
    });
    expect(cancelled).toMatchObject({ result: { ok: false, kind: "cancelled" } });
    expect(cancelled.steps).toEqual(["approve"]);
    const refused = await launch(WORKTREE, {
      ensureLayoutApproved: async () => ({ status: "blocked", message: "Not from here" }),
    });
    expect(refused.result).toEqual({ ok: false, kind: "blocked", reason: "Not from here" });
    expect(refused.steps).toEqual(["approve"]);
  });

  it("dispatches nothing when the draft, target or permission changed meanwhile", async () => {
    const edited = await launch(WORKTREE, {
      revalidate: () => ({ status: "stale", reason: "Draft changed" }),
    });
    expect(edited.result).toMatchObject({ kind: "stale", reason: "Draft changed" });
    const widened = await launch(WORKTREE, {
      revalidate: () => ({
        status: "ready",
        target: { ...WORKTREE, runtimeMode: "full-access" },
      }),
    });
    expect(widened.result).toMatchObject({ kind: "stale" });
    const revoked = await launch(WORKTREE, {
      revalidate: () => ({ status: "blocked", code: "no-permission", reason: "Revoked" }),
    });
    expect(revoked.result).toMatchObject({ kind: "blocked", reason: "Revoked" });
    expect([edited, widened, revoked].flatMap(({ steps }) => steps)).not.toContain("dispatch");
  });

  it("blocks a worktree with no base branch before it asks for anything", async () => {
    const { result, steps } = await launch({ ...WORKTREE, branch: null });
    expect(result).toMatchObject({ ok: false, kind: "blocked" });
    expect(steps).toEqual([]);
  });

  it("starts a plain folder from its own base", async () => {
    const base = { ...WORKTREE, branch: null, plainProjectBaseBranch: "develop" };
    const plain = await launch({ ...base, isGitRepo: false });
    expect(plain.input?.bootstrap?.prepareWorktree).toMatchObject({ baseBranch: "develop" });
  });

  it("reports a refusal as failed, with its reason", async () => {
    const { result } = await launch(LOCAL, {
      startTurn: async (turn) => {
        turn.input.onSent?.();
        return AsyncResult.failure(Cause.fail(new Error("Refused")));
      },
    });
    expect(result).toEqual({ ok: false, kind: "failed", reason: "Refused" });
  });

  it("is uncertain only once the message left", async () => {
    const lost = AsyncResult.failure(Cause.interrupt());
    const after = await launch(LOCAL, {
      startTurn: async (turn) => {
        turn.input.onSent?.();
        return lost;
      },
    });
    expect(after.result).toMatchObject({ kind: "uncertain" });
    expect(after.onSent).toHaveBeenCalledOnce();
    const before = await launch(LOCAL, { startTurn: async () => lost });
    expect(before.result).toMatchObject({ kind: "failed", reason: "The message was not sent." });
    expect(before.onSent).not.toHaveBeenCalled();
    const thrown = await launch(LOCAL, {
      startTurn: () => {
        throw new Error("Broken");
      },
    });
    expect(thrown.result).toEqual({ ok: false, kind: "failed", reason: "Broken" });
  });
});
