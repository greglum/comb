import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { CommandId, EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2ThreadLaunchError } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { DraftId } from "../../composerDraftStore";
import { toastManager } from "../../components/ui/toast";
import { runtimeModeOptions } from "../../components/chat/runtimeModeConfig";
import { mergeEnvironmentSettings } from "../../hooks/useSettings";
import type { FullDraftHandoffInput, FullDraftHandoffResult } from "../draftOverrides";
import {
  launchCombNewThread,
  type LaunchCombNewThreadInput,
  type LaunchCombNewThreadResult,
} from "./launchCombNewThread";
import {
  editNewThreadText,
  EMPTY_NEW_THREAD_DRAFT,
  type LiveLaunchState,
  type NewThreadDraftState,
  readNewThreadDraft,
  releaseNewThreadDispatch,
  replaceNewThreadText,
  resetNewThreadDraftStore,
  restoreNewThreadDraft,
  revalidateNewThreadLaunch,
  selectNewThreadBaseBranch,
  selectNewThreadEnvMode,
  selectNewThreadProject,
  settleSentLaunch,
  tryAcquireNewThreadDispatch,
  updateNewThreadDraft,
} from "./newThreadDrafts";
import type { LaunchWorkspace, ResolvedLaunchTarget } from "./resolveLaunchTarget";
import {
  handoffNewThreadDraft,
  launchNewThreadDraft,
  type LaunchNewThreadDraftInput,
  prefillNewThread,
} from "./useCombNewThread";

const ENV = EnvironmentId.make("env-1");
const APP = ProjectId.make("app");
const CODEX = ProviderInstanceId.make("codex");
const PROJECT = {
  environmentId: ENV,
  id: APP,
  title: "App",
  workspaceRoot: "/repos/app",
  archivedAt: null,
} as EnvironmentProject;
const PROVIDER = {
  instanceId: CODEX,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-30T00:00:00.000Z",
  models: ["gpt-x", "gpt-y"].map((slug) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities: null,
  })),
  slashCommands: [],
  skills: [],
  showInteractionModeToggle: true,
} as unknown as ServerProvider;
const SETTINGS: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  defaultThreadEnvMode: "local",
  defaultModelSelection: { instanceId: CODEX, model: "gpt-x" },
};
const LIVE: LiveLaunchState = {
  project: PROJECT,
  canOperate: true,
  connected: true,
  serverConfig: { settings: SETTINGS, providers: [PROVIDER] } as unknown as ServerConfig,
  clientSettings: DEFAULT_CLIENT_SETTINGS,
  runtimeModeLimits: () => [],
  now: Date.parse("2026-12-30T00:00:00.000Z"),
};
const WORKSPACE: LaunchWorkspace = {
  projectKey: "env-1:app",
  connected: true,
  canOperate: true,
  permissionPending: false,
  serverConfig: LIVE.serverConfig,
  unifiedSettings: mergeEnvironmentSettings(SETTINGS, DEFAULT_CLIENT_SETTINGS),
  projectFile: null,
  projectFileLoading: false,
  projectHasThreads: true,
  isGitRepo: true,
  gitStatusPending: false,
  currentBranch: "feature",
  defaultBaseBranch: "main",
  branchesLoading: false,
  plainProjectBaseBranch: "",
  repositoryChoices: [],
  tracksGitRepositories: false,
  rememberedRepositoryPaths: undefined,
  runtimeModeLimits: [],
};
const TARGET: ResolvedLaunchTarget = {
  environmentId: ENV,
  projectId: APP,
  projectKey: "env-1:app",
  projectTitle: "App",
  workspaceRoot: "/repos/app",
  modelSelection: { instanceId: CODEX, model: "gpt-x" },
  runtimeMode: SETTINGS.defaultRuntimeMode,
  interactionMode: "default",
  envMode: "local",
  startFromOrigin: false,
  branch: "feature",
  isGitRepo: true,
  isScratchProject: false,
  providerSupportsPlan: true,
};
const THREAD_KEY = "env-1:thread-1";
const STARTED: LaunchCombNewThreadResult = { ok: true };
const SENT = { threadKey: THREAD_KEY, text: "go", choices: "", dismissed: false };

const typed = (text: string) => editNewThreadText(EMPTY_NEW_THREAD_DRAFT, text);
const store = (change: (current: NewThreadDraftState) => NewThreadDraftState) =>
  updateNewThreadDraft(change);

const stored = new Map<string, string>();
beforeEach(() => {
  stored.clear();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  resetNewThreadDraftStore();
});

/** A launch whose result the test decides, with everything it called back. */
function start(patch: Partial<LaunchNewThreadDraftInput> = {}) {
  const { promise, resolve } = Promise.withResolvers<LaunchCombNewThreadResult>();
  const launchThread = vi.fn((_input: LaunchCombNewThreadInput) => promise);
  const opened: string[] = [];
  const refocus = vi.fn();
  const send = () =>
    launchNewThreadDraft({
      mode: "foreground",
      resolution: { status: "ready", target: TARGET },
      workspace: WORKSPACE,
      readWorkspace: () => WORKSPACE,
      messages: mSource,
      startTurn: async () => AsyncResult.success(undefined),
      isStillOnHome: () => true,
      onOpenLaunchedThread: (key) => opened.push(key),
      onRefocusComposer: refocus,
      launchThread,
      readLive: () => LIVE,
      ...patch,
    });
  const launched = () => `env-1:${launchThread.mock.lastCall![0].threadId}`;
  return { send, finish: resolve, launchThread, launched, opened, refocus };
}

describe("new thread draft", () => {
  it("gives back everything the user typed once a suggestion took its place", () => {
    const second = replaceNewThreadText(replaceNewThreadText(typed("mine"), "one"), "two");
    expect(restoreNewThreadDraft(second)).toMatchObject({ text: "mine", replaced: null });
    // Also once the suggestion was edited, replaced again, or sent.
    const edited = editNewThreadText(second, "two, edited");
    expect(restoreNewThreadDraft(edited).text).toBe("mine\n\ntwo, edited");
    const third = replaceNewThreadText(edited, "three");
    expect(restoreNewThreadDraft(third).text).toBe("mine\n\ntwo, edited");
    expect(restoreNewThreadDraft(editNewThreadText(second, "")).text).toBe("mine");
    expect(replaceNewThreadText(typed("  "), "chip").replaced).toBeNull();
  });

  it("keeps text with the project it was typed for, until it is gone", () => {
    const APP_KEY = "env-1:app";
    const API_KEY = "env-1:api";
    const app = editNewThreadText(EMPTY_NEW_THREAD_DRAFT, "g", APP_KEY);
    // The list is filtered to another project between two key presses.
    expect(editNewThreadText(app, "go", API_KEY).projectKey).toBe(APP_KEY);
    expect(editNewThreadText(app, "", API_KEY).projectKey).toBeNull();
    const picked = selectNewThreadProject(app, APP_KEY);
    expect(editNewThreadText(picked, "", API_KEY).projectKey).toBe(APP_KEY);
    const replaced = replaceNewThreadText(app, "chip", API_KEY);
    expect(editNewThreadText(replaced, "").projectKey).toBe(APP_KEY);
  });

  /** What a window reads once it has loaded again. */
  const reload = async () => {
    vi.resetModules();
    return (await import("./newThreadDrafts")).readNewThreadDraft();
  };

  it("survives a reload, and leaves nothing behind once it is sent", async () => {
    store((draft) => ({ ...editNewThreadText(draft, "go", "env-1:app"), sent: SENT }));
    // Another key would drop what open windows have saved.
    expect([...stored.keys()]).toEqual(["t3comb:new-thread:v1:default"]);
    expect(await reload()).toEqual(readNewThreadDraft());
    store((draft) => settleSentLaunch(draft, "go"));
    expect(stored.size).toBe(0);
    // Nor once a launch that was dismissed is cleared.
    store((draft) => ({
      ...editNewThreadText(draft, "go", "env-1:app"),
      sent: { ...SENT, dismissed: true },
    }));
    store((draft) => editNewThreadText(draft, ""));
    expect(stored.size).toBe(0);
    expect(await reload()).toEqual(EMPTY_NEW_THREAD_DRAFT);
  });

  it("offers no sent text again when storage is full", async () => {
    store((draft) => editNewThreadText(draft, "go"));
    sessionStorage.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    store((draft) => ({ ...draft, sent: SENT }));
    expect(readNewThreadDraft()).toMatchObject({ text: "go", sent: SENT });
    expect((await reload()).text).toBe("");
  });

  it("drops the workspace with the project and keeps the message", () => {
    const draft = selectNewThreadBaseBranch(
      selectNewThreadEnvMode(selectNewThreadProject(typed("mine"), "env-1:app"), "worktree"),
      "main",
    );
    expect(selectNewThreadProject(draft, "env-1:api")).toMatchObject({
      text: "mine",
      projectKey: "env-1:api",
      envMode: null,
      baseBranch: null,
    });
    expect(selectNewThreadProject(draft, "env-1:app")).toBe(draft);
  });

  it("lets one send at a time through", () => {
    expect(tryAcquireNewThreadDispatch()).toBe(true);
    expect(tryAcquireNewThreadDispatch()).toBe(false);
    releaseNewThreadDispatch();
    expect(tryAcquireNewThreadDispatch()).toBe(true);
  });
});

describe("revalidateNewThreadLaunch", () => {
  const check = (draft: NewThreadDraftState, live: Partial<LiveLaunchState> = {}, text = "go") =>
    revalidateNewThreadLaunch({
      draft,
      text,
      target: TARGET,
      workspace: WORKSPACE,
      live: { ...LIVE, ...live },
    });
  const withProviders = (providers: ReadonlyArray<ServerProvider>) => ({
    serverConfig: { ...LIVE.serverConfig!, providers },
  });

  it("resolves the same target while nothing changed", () => {
    expect(check(typed("go"))).toEqual({ status: "ready", target: TARGET });
  });

  it("reads the choices as they are now, and refuses another text or project", () => {
    expect(check({ ...typed("go"), model: { instanceId: "codex", model: "gpt-y" } })).toMatchObject(
      {
        target: { modelSelection: { model: "gpt-y" } },
      },
    );
    expect(check(typed("go, now"))).toMatchObject({ status: "stale" });
    expect(check(selectNewThreadProject(typed("go"), "env-1:api"))).toMatchObject({
      status: "stale",
    });
  });

  it.each<[string, Partial<LiveLaunchState>, string]>([
    ["archived", { project: { ...PROJECT, archivedAt: "2026-12-30" } }, "no-project"],
    ["deleted", { project: null }, "no-project"],
    ["read-only", { canOperate: false }, "no-permission"],
    ["offline", { connected: false }, "offline"],
    ["model gone", withProviders([{ ...PROVIDER, models: [] }]), "no-provider"],
  ])("blocks when the target is no longer usable: %s", (_name, live, code) => {
    expect(check(typed("go"), live)).toMatchObject({ status: "blocked", code });
  });
});

describe("launchNewThreadDraft", () => {
  it("sends once for a double Enter, then clears the text and opens the thread", async () => {
    store((draft) => editNewThreadText(draft, "go"));
    const { send, finish, launchThread, launched, opened } = start();
    const first = send();
    expect(await send()).toBe(false);
    finish(STARTED);
    expect(await first).toBe(true);
    // From the same old render, after the lock is free.
    expect(await send()).toBe(false);
    expect(launchThread).toHaveBeenCalledTimes(1);
    expect(opened).toEqual([launched()]);
    expect(readNewThreadDraft().text).toBe("");
  });

  it("keeps text typed during the launch, and offers Open instead once Home is gone", async () => {
    using toast = vi.spyOn(toastManager, "add");
    store((draft) => editNewThreadText(draft, "go"));
    const { send, finish, launched, opened, refocus } = start({ isStillOnHome: () => false });
    const sending = send();
    store((draft) => editNewThreadText(draft, "next idea"));
    finish(STARTED);
    expect(await sending).toBe(true);
    expect(readNewThreadDraft().text).toBe("next idea");
    expect(opened).toEqual([]);
    expect(refocus).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: "Started in App" }),
    );
    toast.mock.lastCall![0].actionProps!.onClick!({} as never);
    expect(opened).toEqual([launched()]);
  });

  it("stays on Home with the same choices after a background launch", async () => {
    store((draft) => ({
      ...editNewThreadText(draft, "go"),
      model: { instanceId: "codex", model: "gpt-x" },
    }));
    const { send, finish, opened, refocus } = start({ mode: "background" });
    finish(STARTED);
    expect(await send()).toBe(true);
    expect(opened).toEqual([]);
    expect(refocus).toHaveBeenCalledTimes(1);
    expect(readNewThreadDraft()).toMatchObject({ text: "", model: { model: "gpt-x" } });
  });

  it("holds back a resend after an uncertain launch, then sends it to the same thread", async () => {
    const dismiss = () =>
      store((draft) => ({ ...draft, sent: { ...draft.sent!, dismissed: true } }));
    const ids: string[] = [];
    const held: (string | undefined)[] = [];
    let target = TARGET;
    const { send } = start({
      get resolution() {
        return { status: "ready" as const, target };
      },
      launchThread: launchCombNewThread,
      startTurn: async ({ input }) => {
        input.onSent?.();
        ids.push(input.threadId);
        // A reload from here on has to know that the message left.
        held.push(readNewThreadDraft().sent?.threadKey);
        return AsyncResult.failure(Cause.interrupt());
      },
    });
    store((draft) => editNewThreadText(draft, "go"));
    expect(await send()).toBe(false);
    await send();
    expect(ids).toHaveLength(1);
    expect(readNewThreadDraft().text).toBe("go");
    dismiss();
    store((draft) => editNewThreadText(draft, "go \n"));
    await send();
    expect(ids[1]).toBe(ids[0]);
    // Another message or another model is another thread, or the server would answer with the first.
    dismiss();
    store((draft) => editNewThreadText(draft, "go on"));
    await send();
    dismiss();
    const model = { ...TARGET.modelSelection, model: "gpt-y" };
    store((draft) => ({ ...draft, model }));
    target = { ...TARGET, modelSelection: model };
    await send();
    expect(new Set(ids.slice(1)).size).toBe(3);
    expect(ids).toHaveLength(4);
    expect(held).toEqual(ids.map((id) => `env-1:${id}`));
  });

  it("keeps the hold of an earlier launch when a resend does not go out", async () => {
    const sent = { ...SENT, dismissed: true };
    store((draft) => ({ ...editNewThreadText(draft, "go"), sent }));
    const { send, finish } = start();
    finish({ ok: false, kind: "failed", reason: "Not sent" });
    await send();
    expect(readNewThreadDraft()).toMatchObject({ text: "go", sent });
  });

  it("repeats a refused launch under the same thread once, since the server may have made it", async () => {
    const ids: string[] = [];
    const refusal = new OrchestrationV2ThreadLaunchError({
      commandId: CommandId.make("command-1"),
      projectId: APP,
      message: "Failed to launch thread",
    });
    const { send } = start({
      launchThread: launchCombNewThread,
      startTurn: async ({ input }) => {
        input.onSent?.();
        ids.push(input.threadId);
        return AsyncResult.failure(Cause.fail(refusal));
      },
    });
    store((draft) => editNewThreadText(draft, "go"));
    await send();
    await send();
    expect(ids[1]).toBe(ids[0]);
    // The server can have spent the id on the refusal, so it does not hold back a third try.
    await send();
    expect(ids).toHaveLength(3);
    expect(ids[2]).not.toBe(ids[0]);
  });

  describe("while the worktree approval is open", () => {
    const mode = SETTINGS.defaultRuntimeMode;
    const limits = [{ mode, reason: "user-settings" as const }];
    const other = runtimeModeOptions.find((each) => each !== mode)!;
    const provider = { ...PROVIDER, supportedRuntimeModes: [other] };

    it.each<[string, Partial<LiveLaunchState>, Partial<LaunchWorkspace>, number]>([
      ["nothing changes", {}, {}, 1],
      ["the folder's limits forbid the mode", { runtimeModeLimits: () => limits }, {}, 0],
      [
        "the limits arrive with the workspace",
        { runtimeModeLimits: () => null },
        { runtimeModeLimits: limits },
        0,
      ],
      [
        "the provider drops the mode",
        { serverConfig: { ...LIVE.serverConfig!, providers: [provider] } },
        {},
        0,
      ],
      ["the repository goes away", {}, { isGitRepo: false }, 0],
      ["the list moves to another project", {}, { projectKey: "env-1:api" }, 0],
    ])("sends only what still may run: %s", async (_what, livePatch, workspacePatch, sends) => {
      store((draft) => selectNewThreadEnvMode(editNewThreadText(draft, "go"), "worktree"));
      const approval = Promise.withResolvers<{ status: "proceed" }>();
      const startTurn = vi.fn(async () => AsyncResult.success(undefined));
      let live = LIVE;
      let latest = WORKSPACE;
      const sending = start({
        resolution: {
          status: "ready",
          target: {
            ...TARGET,
            envMode: "worktree",
            branch: "main",
            startFromOrigin: SETTINGS.newWorktreesStartFromOrigin,
          },
        },
        startTurn,
        launchThread: (input) =>
          launchCombNewThread({ ...input, ensureLayoutApproved: () => approval.promise }),
        readLive: () => live,
        readWorkspace: () => latest,
      }).send();
      live = { ...LIVE, ...livePatch };
      latest = { ...WORKSPACE, ...workspacePatch };
      approval.resolve({ status: "proceed" });
      expect(await sending).toBe(sends === 1);
      expect(startTurn).toHaveBeenCalledTimes(sends);
      expect(readNewThreadDraft().text).toBe(sends === 1 ? "" : "go");
      expect(tryAcquireNewThreadDispatch()).toBe(true);
    });
  });

  it("frees the lock and keeps the text when the launch throws", async () => {
    store((draft) => editNewThreadText(draft, "go"));
    const launchThread = () => Promise.reject(new Error("boom"));
    await expect(start({ launchThread }).send()).rejects.toThrow("boom");
    expect(readNewThreadDraft().text).toBe("go");
    expect(tryAcquireNewThreadDispatch()).toBe(true);
  });
});

describe("prefillNewThread", () => {
  const API = { ...PROJECT, id: ProjectId.make("api"), title: "Api" };
  const prefill = (
    over: Partial<Parameters<typeof prefillNewThread>[0]> = {},
    project: EnvironmentProject = API,
  ) =>
    prefillNewThread({
      projectKey: "env-1:api",
      prompt: "Review it.",
      data: {
        projectsByKey: new Map([
          ["env-1:app", PROJECT],
          ["env-1:api", project],
        ]),
        ready: true,
      },
      readLive: () => ({ ...LIVE, project }),
      ...over,
    });
  const chosen = (text: string) => (draft: NewThreadDraftState) =>
    selectNewThreadBaseBranch(
      selectNewThreadEnvMode(
        selectNewThreadProject(editNewThreadText(draft, text), "env-1:app"),
        "worktree",
      ),
      "main",
    );

  it("moves an empty draft to the project with the prompt, and keeps the model", () => {
    store((draft) => ({ ...chosen("")(draft), model: { instanceId: "codex", model: "gpt-y" } }));
    expect(prefill()).toBe("drafted");
    expect(readNewThreadDraft()).toEqual({
      ...EMPTY_NEW_THREAD_DRAFT,
      text: "Review it.",
      projectKey: "env-1:api",
      projectFromText: true,
      model: { instanceId: "codex", model: "gpt-y" },
    });
    // The lock is free, so nothing was sent, and a second prompt does not replace the first.
    const drafted = readNewThreadDraft();
    expect(prefill({ prompt: "Another." })).toBe("occupied");
    expect(readNewThreadDraft()).toBe(drafted);
    expect(tryAcquireNewThreadDispatch()).toBe(true);
  });

  it.each<[string, (draft: NewThreadDraftState) => NewThreadDraftState]>([
    ["typed text", chosen("  mine\n")],
    ["only spaces", chosen(" \n")],
    ["text to restore", (draft) => replaceNewThreadText(chosen("mine")(draft), "")],
    ["an uncertain launch", (draft) => ({ ...chosen("")(draft), sent: SENT })],
  ])("leaves the draft and its project alone with %s", (_name, change) => {
    store(change);
    const before = readNewThreadDraft();
    const copy = structuredClone(before);
    expect(prefill()).toBe("occupied");
    expect(readNewThreadDraft()).toBe(before);
    expect(before).toEqual(copy);
  });

  it("waits for a launch in flight", () => {
    store(chosen(""));
    const before = readNewThreadDraft();
    tryAcquireNewThreadDispatch();
    expect(prefill()).toBe("occupied");
    expect(readNewThreadDraft()).toBe(before);
    releaseNewThreadDispatch();
    expect(prefill()).toBe("drafted");
  });

  it("needs a project that can launch now", () => {
    store(chosen(""));
    const before = readNewThreadDraft();
    const archived = { ...API, archivedAt: "2026-12-30T00:00:00.000Z" } as EnvironmentProject;
    expect(prefill({ projectKey: "env-1:gone" })).toBe("unavailable");
    expect(prefill({ projectKey: "api" })).toBe("unavailable");
    expect(prefill({}, archived)).toBe("unavailable");
    for (const live of [
      { project: null },
      { project: archived },
      { connected: false },
      { canOperate: false },
    ]) {
      expect(prefill({ readLive: () => ({ ...LIVE, project: API, ...live }) })).toBe("unavailable");
    }
    expect(readNewThreadDraft()).toBe(before);
  });
});

describe("handoffNewThreadDraft", () => {
  const handoff = async (result: FullDraftHandoffResult) => {
    const inputs: FullDraftHandoffInput[] = [];
    const moved = await handoffNewThreadDraft({
      project: { status: "ready", project: PROJECT },
      resolution: { status: "blocked", code: "missing-base-branch", reason: "Choose a base." },
      actions: {
        openFullDraft: async (input) => {
          inputs.push(input);
          return result;
        },
        openProjectPicker: () => undefined,
      },
    });
    return { moved, inputs };
  };

  it("moves a message that Comb cannot launch, with the choices made so far", async () => {
    store((draft) => selectNewThreadEnvMode(editNewThreadText(draft, "go"), "worktree"));
    const { moved, inputs } = await handoff({ ok: true, draftId: "draft-1" as DraftId });
    expect(moved).toBe(true);
    expect(inputs).toEqual([
      {
        projectRef: { environmentId: ENV, projectId: APP },
        modelSelection: null,
        envMode: "worktree",
        interactionMode: "default",
        prompt: "go",
      },
    ]);
    expect(readNewThreadDraft().text).toBe("");
  });

  it("moves nothing while the message may already have started a thread", async () => {
    store((draft) => ({ ...editNewThreadText(draft, "go"), sent: SENT }));
    const { moved, inputs } = await handoff({ ok: true, draftId: "draft-1" as DraftId });
    expect([moved, inputs]).toEqual([false, []]);
  });

  it("keeps the text when the full draft refused it", async () => {
    store((draft) => editNewThreadText(draft, "go"));
    const { moved } = await handoff({ ok: false, reason: "It changed", keptText: true });
    expect(moved).toBe(false);
    expect(readNewThreadDraft().text).toBe("go");
  });
});
