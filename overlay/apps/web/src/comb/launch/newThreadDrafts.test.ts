import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
} from "@t3tools/contracts/settings";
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
  clearNewThreadIfRevision,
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
  selectNewThreadModel,
  selectNewThreadProject,
  setUncertainThreadKey,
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

const SCOPE = "env-1";
const ENV = EnvironmentId.make(SCOPE);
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
const STARTED: LaunchCombNewThreadResult = {
  ok: true,
  threadKey: THREAD_KEY,
  threadRef: { environmentId: ENV, threadId: ThreadId.make("thread-1") },
};

const typed = (text: string) => editNewThreadText(EMPTY_NEW_THREAD_DRAFT, text);
const store = (change: (current: NewThreadDraftState) => NewThreadDraftState) =>
  updateNewThreadDraft(SCOPE, change);

beforeEach(() => {
  resetNewThreadDraftStore();
});

describe("new thread draft", () => {
  it("counts a revision for each edit, suggestion and restore", () => {
    const mine = typed("mine");
    const first = replaceNewThreadText(mine, "chip one");
    const second = replaceNewThreadText(first, "chip two");
    expect(second).toMatchObject({ text: "chip two", replaced: "mine", revision: 3 });
    expect(restoreNewThreadDraft(second)).toMatchObject({
      text: "mine",
      replaced: null,
      revision: 4,
    });
    expect(editNewThreadText(second, "chip two, edited").replaced).toBeNull();
    expect(replaceNewThreadText(typed("  "), "chip").replaced).toBeNull();
  });

  it("clears only the revision that was sent", () => {
    const sent = typed("sent");
    expect(clearNewThreadIfRevision(sent, sent.revision)).toMatchObject({ text: "", revision: 2 });
    const edited = editNewThreadText(sent, "sent, and more");
    expect(clearNewThreadIfRevision(edited, sent.revision)).toBe(edited);
  });

  it("drops the workspace with the project and keeps the message", () => {
    const draft = selectNewThreadBaseBranch(
      selectNewThreadEnvMode(selectNewThreadProject(typed("mine"), "env-1:app"), "worktree"),
      "main",
    );
    expect(selectNewThreadProject(draft, "env-1:api")).toMatchObject({
      text: "mine",
      revision: draft.revision,
      projectKey: "env-1:api",
      envMode: null,
      baseBranch: null,
    });
    expect(selectNewThreadProject(draft, "env-1:app")).toBe(draft);
  });

  it("lets one send at a time through per key", () => {
    expect(tryAcquireNewThreadDispatch(SCOPE)).toBe(true);
    expect(tryAcquireNewThreadDispatch(SCOPE)).toBe(false);
    expect(tryAcquireNewThreadDispatch("env-2")).toBe(true);
    releaseNewThreadDispatch(SCOPE);
    expect(tryAcquireNewThreadDispatch(SCOPE)).toBe(true);
  });
});

describe("revalidateNewThreadLaunch", () => {
  const check = (draft: NewThreadDraftState, live: Partial<LiveLaunchState> = {}, revision = 1) =>
    revalidateNewThreadLaunch({
      draft,
      revision,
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

  it("reads the choices as they are now, which do not count as a revision", () => {
    expect(check(selectNewThreadModel(typed("go"), "codex", "gpt-y"))).toMatchObject({
      target: { modelSelection: { model: "gpt-y" } },
    });
    expect(check(typed("go"), {}, 0)).toMatchObject({ status: "stale" });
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
  /** A launch whose result the test decides, with everything it called back. */
  function start(patch: Partial<LaunchNewThreadDraftInput> = {}) {
    const { promise, resolve } = Promise.withResolvers<LaunchCombNewThreadResult>();
    const launchThread = vi.fn((_input: LaunchCombNewThreadInput) => promise);
    const opened: string[] = [];
    const refocus = vi.fn();
    const send = () =>
      launchNewThreadDraft({
        mode: "foreground",
        scopeKey: SCOPE,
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
    return { send, finish: resolve, launchThread, opened, refocus };
  }

  it("sends once for a double Enter, then clears the text and opens the thread", async () => {
    store((draft) => editNewThreadText(draft, "go"));
    const { send, finish, launchThread, opened } = start();
    const first = send();
    expect(await send()).toBe(false);
    finish(STARTED);
    expect(await first).toBe(true);
    // From the same old render, after the lock is free.
    expect(await send()).toBe(false);
    expect(launchThread).toHaveBeenCalledTimes(1);
    expect(opened).toEqual([THREAD_KEY]);
    expect(readNewThreadDraft(SCOPE).text).toBe("");
  });

  it("keeps text typed during the launch, and offers Open instead once Home is gone", async () => {
    using toast = vi.spyOn(toastManager, "add");
    store((draft) => editNewThreadText(draft, "go"));
    const { send, finish, opened, refocus } = start({ isStillOnHome: () => false });
    const sending = send();
    store((draft) => editNewThreadText(draft, "next idea"));
    finish(STARTED);
    expect(await sending).toBe(true);
    expect(readNewThreadDraft(SCOPE).text).toBe("next idea");
    expect(opened).toEqual([]);
    expect(refocus).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: "Started in App" }),
    );
    toast.mock.lastCall![0].actionProps!.onClick!({} as never);
    expect(opened).toEqual([THREAD_KEY]);
  });

  it("stays on Home with the same choices after a background launch", async () => {
    store((draft) => selectNewThreadModel(editNewThreadText(draft, "go"), "codex", "gpt-x"));
    const { send, finish, opened, refocus } = start({ mode: "background" });
    finish(STARTED);
    expect(await send()).toBe(true);
    expect(opened).toEqual([]);
    expect(refocus).toHaveBeenCalledTimes(1);
    expect(readNewThreadDraft(SCOPE)).toMatchObject({ text: "", model: { model: "gpt-x" } });
  });

  it("holds back a resend after an uncertain launch until it is cleared", async () => {
    store((draft) => editNewThreadText(draft, "go"));
    const { send, finish, launchThread } = start();
    finish({ ok: false, kind: "uncertain", threadKey: THREAD_KEY });
    expect(await send()).toBe(false);
    expect(readNewThreadDraft(SCOPE)).toMatchObject({ text: "go", uncertainThreadKey: THREAD_KEY });
    await send();
    expect(launchThread).toHaveBeenCalledTimes(1);
    store((draft) => setUncertainThreadKey(draft, null));
    await send();
    expect(launchThread).toHaveBeenCalledTimes(2);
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
      expect(readNewThreadDraft(SCOPE).text).toBe(sends === 1 ? "" : "go");
      expect(tryAcquireNewThreadDispatch(SCOPE)).toBe(true);
    });
  });

  it("frees the lock and keeps the text when the launch throws", async () => {
    store((draft) => editNewThreadText(draft, "go"));
    const launchThread = () => Promise.reject(new Error("boom"));
    await expect(start({ launchThread }).send()).rejects.toThrow("boom");
    expect(readNewThreadDraft(SCOPE).text).toBe("go");
    expect(tryAcquireNewThreadDispatch(SCOPE)).toBe(true);
  });
});

describe("prefillNewThread", () => {
  const API = { ...PROJECT, id: ProjectId.make("api"), title: "Api" };
  const prefill = (
    over: Partial<Parameters<typeof prefillNewThread>[0]> = {},
    project: EnvironmentProject = API,
  ) =>
    prefillNewThread({
      scopeKey: SCOPE,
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
    store((draft) => selectNewThreadModel(chosen("")(draft), "codex", "gpt-y"));
    expect(prefill()).toBe("drafted");
    expect(readNewThreadDraft(SCOPE)).toEqual({
      ...EMPTY_NEW_THREAD_DRAFT,
      text: "Review it.",
      revision: 1,
      projectKey: "env-1:api",
      model: { instanceId: "codex", model: "gpt-y" },
    });
    // The lock is free, so nothing was sent, and a second prompt does not replace the first.
    const drafted = readNewThreadDraft(SCOPE);
    expect(prefill({ prompt: "Another." })).toBe("occupied");
    expect(readNewThreadDraft(SCOPE)).toBe(drafted);
    expect(tryAcquireNewThreadDispatch(SCOPE)).toBe(true);
  });

  it.each<[string, (draft: NewThreadDraftState) => NewThreadDraftState]>([
    ["typed text", chosen("  mine\n")],
    ["only spaces", chosen(" \n")],
    ["text to restore", (draft) => replaceNewThreadText(chosen("mine")(draft), "")],
    ["an uncertain launch", (draft) => setUncertainThreadKey(chosen("")(draft), THREAD_KEY)],
  ])("leaves the draft and its project alone with %s", (_name, change) => {
    store(change);
    const before = readNewThreadDraft(SCOPE);
    const copy = structuredClone(before);
    expect(prefill()).toBe("occupied");
    expect(readNewThreadDraft(SCOPE)).toBe(before);
    expect(before).toEqual(copy);
  });

  it("waits for a launch in flight", () => {
    store(chosen(""));
    const before = readNewThreadDraft(SCOPE);
    tryAcquireNewThreadDispatch(SCOPE);
    expect(prefill()).toBe("occupied");
    expect(readNewThreadDraft(SCOPE)).toBe(before);
    releaseNewThreadDispatch(SCOPE);
    expect(prefill()).toBe("drafted");
  });

  it("needs a project that can launch now", () => {
    store(chosen(""));
    const before = readNewThreadDraft(SCOPE);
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
    expect(readNewThreadDraft(SCOPE)).toBe(before);
  });
});

describe("handoffNewThreadDraft", () => {
  const handoff = async (result: FullDraftHandoffResult) => {
    const inputs: FullDraftHandoffInput[] = [];
    const moved = await handoffNewThreadDraft({
      scopeKey: SCOPE,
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
    expect(readNewThreadDraft(SCOPE).text).toBe("");
  });

  it("keeps the text when the full draft refused it", async () => {
    store((draft) => editNewThreadText(draft, "go"));
    const { moved } = await handoff({ ok: false, reason: "It changed", keptText: true });
    expect(moved).toBe(false);
    expect(readNewThreadDraft(SCOPE).text).toBe("go");
  });
});
