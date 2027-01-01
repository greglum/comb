import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { AnyRouter } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type DraftId,
} from "../composerDraftStore";
import { createNewThreadHandler } from "../hooks/useHandleNewThread";
import {
  createComposeSerializer,
  createCombDraftOverrideTracker,
  executeFullDraftHandoff,
  type FullDraftHandoffInput,
} from "./draftOverrides";

const ref = (env: string, id: string) => ({
  environmentId: EnvironmentId.make(env),
  projectId: ProjectId.make(id),
});

// Runs the app's own store and handler, since the tracker depends on what they write and when.
describe("the draft override tracker", () => {
  const store = useComposerDraftStore;
  const APP = ref("laptop", "app");
  const work = { instanceId: ProviderInstanceId.make("codex_work"), model: "gpt-b" };
  const home = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-a" };
  const pending = new Set<DraftId>();
  const hasContent = (draftId: DraftId) =>
    pending.has(draftId) || composerDraftHasUserContent(store.getState().getComposerDraft(draftId));
  const tracker = createCombDraftOverrideTracker({ store, hasContent });
  let params: Record<string, string> = {};
  /** What the user does in the draft before its page has finished opening. */
  let whileOpening: ((draftId: DraftId) => void) | null = null;
  let pendingNav: Promise<void> | null = null;
  const router = {
    state: {
      get matches() {
        return [{ params }];
      },
    },
    navigate: vi.fn(async (request: { params: Record<string, string> }) => {
      params = request.params;
      whileOpening?.(request.params.draftId as DraftId);
      const gate = pendingNav;
      pendingNav = null;
      if (gate !== null) await gate;
    }),
  };
  const handleNewThread = createNewThreadHandler(router as unknown as AnyRouter);

  /** `selection` opens it for an account; without one it is an ordinary new thread. */
  async function open(
    selection: typeof work | null,
    {
      fromComb = true,
      projectRef = APP,
      meanwhile = null,
    }: {
      fromComb?: boolean;
      projectRef?: typeof APP;
      meanwhile?: ((draftId: DraftId) => void) | null;
    } = {},
  ) {
    if (fromComb) params = {};
    whileOpening = meanwhile && ((draftId) => queueMicrotask(() => meanwhile(draftId)));
    const before = tracker.snapshot();
    const opening = handleNewThread(
      projectRef,
      selection ? { environmentSelection: "manual" } : {},
    );
    const written = store.getState();
    const { draftId } = (await opening)!;
    const applied = selection
      ? tracker.claim({ draftId, projectRef, before, written, selection })
      : tracker.release({ draftId, projectRef, before, written });
    return { draftId, applied };
  }
  const machine = (draftId: DraftId) =>
    store.getState().getDraftSession(draftId)?.environmentSelection;
  const picked = (draftId: DraftId) => {
    const draft = store.getState().getComposerDraft(draftId);
    const selection = draft?.activeProvider
      ? draft.modelSelectionByProvider[draft.activeProvider]
      : undefined;
    return { model: selection?.model, explicit: draft?.modelSelectionExplicit === true };
  };

  beforeEach(() => {
    store.setState(store.getInitialState(), true);
    store.getState().setStickyModelSelection(home);
    tracker.reset();
    pending.clear();
  });

  it("gives an empty draft back to automatic routing and the usual model", async () => {
    const { draftId, applied } = await open(work);
    expect(applied).toBe(true);
    expect([machine(draftId), picked(draftId)]).toEqual([
      "manual",
      { model: "gpt-b", explicit: true },
    ]);
    // Asked for twice, it is still Comb's.
    await open(work);
    expect(tracker.get(draftId)?.introducedManualEnv).toBe(true);
    expect((await open(null)).draftId).toBe(draftId);
    expect([machine(draftId), picked(draftId)]).toEqual([
      "auto",
      { model: "gpt-a", explicit: false },
    ]);
    expect(tracker.get(draftId)).toBeUndefined();
  });

  it("takes back its model while the draft is still open, but not the same one picked again", async () => {
    const { draftId } = await open(work);
    await open(null, { fromComb: false });
    expect(picked(draftId)).toEqual({ model: "gpt-a", explicit: false });

    await open(work);
    store.getState().setModelSelection(draftId, { ...work }, { explicit: true });
    await open(null, { fromComb: false });
    expect(picked(draftId)).toEqual({ model: "gpt-b", explicit: true });
  });

  it("leaves a machine the user chose before or after", async () => {
    const { draftId } = await open(null);
    store.getState().setDraftThreadContext(draftId, { environmentSelection: "manual" });
    await open(work);
    expect(tracker.get(draftId)?.introducedManualEnv).toBe(false);
    await open(null);
    expect(machine(draftId)).toBe("manual");

    store.getState().setDraftThreadContext(draftId, { environmentSelection: "auto" });
    await open(work);
    store.getState().setDraftThreadContext(draftId, {
      environmentSelection: "manual",
      projectRef: ref("server", "app"),
    });
    await open(null);
    expect(machine(draftId)).toBe("manual");
  });

  it("leaves a branch the user chose in the open draft", async () => {
    const { draftId } = await open(work);
    store.getState().setDraftThreadContext(draftId, { branch: "feature" });
    await open(null, { fromComb: false });
    expect(machine(draftId)).toBe("manual");
    expect(store.getState().getDraftSession(draftId)?.branch).toBe("feature");
  });

  it("never changes a draft that has text or a pending upload", async () => {
    const { draftId } = await open(work);
    const later = tracker.snapshot();
    const at = { draftId, projectRef: APP, before: later, written: store.getState() };
    pending.add(draftId);
    tracker.release(at);
    expect([machine(draftId), picked(draftId).model]).toEqual(["manual", "gpt-b"]);
    expect(tracker.claim({ ...at, selection: home })).toBe(false);
    expect(picked(draftId).model).toBe("gpt-b");
    pending.clear();

    await open(work);
    store.getState().setPrompt(draftId, "Mine");
    const next = await open(null);
    expect(next.draftId).not.toBe(draftId);
    expect(machine(draftId)).toBe("manual");
    expect(tracker.get(draftId)).toBeUndefined();
  });

  it("applies nothing to a draft that ended up on another machine", async () => {
    const { draftId } = await open(null);
    const before = tracker.snapshot();
    const written = store.getState();
    const projectRef = ref("server", "app");
    expect(tracker.claim({ draftId, projectRef, before, written, selection: work })).toBe(false);
    expect(picked(draftId).model).toBe("gpt-a");
  });

  it("keeps a model the user picks while the draft opens, even the one it had", async () => {
    for (const model of ["gpt-c", "gpt-a"]) {
      const { draftId, applied } = await open(work, {
        meanwhile: (id) =>
          store.getState().setModelSelection(id, { ...home, model }, { explicit: true }),
      });
      expect(applied).toBe(false);
      expect(picked(draftId)).toEqual({ model, explicit: true });
      // Comb still chose the machine, so the next ordinary draft gives that back.
      await open(null);
      expect(machine(draftId)).toBe("auto");
    }
  });

  describe.each([
    { to: "another project on the machine", projectRef: ref("laptop", "zeta") },
    { to: "another machine", projectRef: ref("server", "app") },
  ])("while the user moves the opening draft to $to", ({ projectRef }) => {
    const move = (id: DraftId) =>
      store.getState().setDraftThreadContext(id, { projectRef, environmentSelection: "manual" });

    it("applies no account to it", async () => {
      const { draftId, applied } = await open(work, { meanwhile: move });
      expect(applied).toBe(false);
      expect(store.getState().getDraftSession(draftId)).toMatchObject(projectRef);
      expect(picked(draftId)).toEqual({ model: "gpt-a", explicit: false });
      expect(tracker.get(draftId)).toBeUndefined();
    });

    it("does not give it back to automatic routing", async () => {
      const { draftId } = await open(work);
      expect(tracker.get(draftId)?.introducedManualEnv).toBe(true);
      expect((await open(null, { meanwhile: move })).draftId).toBe(draftId);
      expect(store.getState().getDraftSession(draftId)).toMatchObject(projectRef);
      expect(machine(draftId)).toBe("manual");
      expect(tracker.get(draftId)).toBeUndefined();
    });
  });

  it("gives back a machine when the app itself reuses the draft on another", async () => {
    const { draftId } = await open(work);
    const before = tracker.snapshot();
    // As `handleNewThread` does for a project that is on both machines.
    const projectRef = ref("server", "app");
    store.getState().setDraftThreadContext(draftId, { projectRef });
    expect(machine(draftId)).toBe("manual");
    tracker.release({ draftId, projectRef, before, written: store.getState() });
    expect(machine(draftId)).toBe("auto");
  });

  it("keeps machine ownership when only the model changes while an ordinary compose opens", async () => {
    const { draftId } = await open(work);
    expect(machine(draftId)).toBe("manual");
    await open(null, {
      meanwhile: (id) =>
        store.getState().setModelSelection(id, { ...home, model: "gpt-c" }, { explicit: true }),
    });
    expect(picked(draftId)).toEqual({ model: "gpt-c", explicit: true });
    expect(machine(draftId)).toBe("manual");
    expect(tracker.get(draftId)).toEqual({
      environmentId: "laptop",
      projectId: "app",
      introducedManualEnv: true,
    });
    // The following ordinary compose restores automatic routing and clears the override.
    await open(null);
    expect(machine(draftId)).toBe("auto");
    expect(tracker.get(draftId)).toBeUndefined();
  });

  it("serializes overlapping manual then ordinary composes so the machine pin is claimed and released", async () => {
    const serialize = createComposeSerializer();
    let finishNav!: () => void;
    pendingNav = new Promise<void>((resolve) => {
      finishNav = resolve;
    });

    const first = serialize(() => open(work));
    const second = serialize(() => open(null));

    // Flush microtasks so the first call reaches its paused navigation before releasing it.
    await Promise.resolve();
    await Promise.resolve();
    finishNav();

    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.applied).toBe(true);
    expect(secondResult.draftId).toBe(firstResult.draftId);
    expect(machine(firstResult.draftId)).toBe("auto");
    expect(tracker.get(firstResult.draftId)).toBeUndefined();
  });

  describe("handing a message to the full draft", () => {
    const withOptions = { ...work, options: [{ id: "reasoningEffort", value: "high" }] };
    const input: FullDraftHandoffInput = {
      projectRef: APP,
      modelSelection: withOptions,
      envMode: "worktree",
      branch: "main",
      startFromOrigin: true,
      prompt: "From Comb",
    };
    const handOff = (
      patch: Partial<FullDraftHandoffInput> = {},
      meanwhile: ((draftId: DraftId) => void) | null = null,
      readProblem: () => string | null = () => null,
    ) => {
      params = {};
      whileOpening = meanwhile && ((draftId) => queueMicrotask(() => meanwhile(draftId)));
      return executeFullDraftHandoff(
        { store, tracker, hasContent, handleNewThread, readProblem },
        { ...input, ...patch },
      );
    };
    const opened = () => params.draftId as DraftId;
    const prompt = (draftId: DraftId) => store.getState().getComposerDraft(draftId)?.prompt ?? "";

    it.each(["a fresh", "a reused empty"])(
      "keeps the account, options, project, workspace and text in %s draft",
      async (kind) => {
        const earlier = kind === "a fresh" ? null : (await open(null)).draftId;
        const result = await handOff();
        const draftId = opened();
        expect(result).toEqual({ ok: true, draftId });
        if (earlier !== null) expect(draftId).toBe(earlier);
        expect(store.getState().getDraftSession(draftId)).toMatchObject({
          ...APP,
          environmentSelection: "manual",
          envMode: "worktree",
          branch: "main",
          startFromOrigin: true,
          worktreePath: null,
        });
        const draft = store.getState().getComposerDraft(draftId);
        expect(draft).toMatchObject({ prompt: "From Comb", activeProvider: work.instanceId });
        expect(draft?.modelSelectionByProvider[work.instanceId]).toEqual(withOptions);
      },
    );

    it("leaves a draft with text alone and opens another", async () => {
      const { draftId } = await open(null);
      store.getState().setPrompt(draftId, "Mine");
      const session = store.getState().getDraftSession(draftId);
      const draft = store.getState().getComposerDraft(draftId);
      expect(await handOff()).toMatchObject({ ok: true });
      expect(opened()).not.toBe(draftId);
      expect(store.getState().getDraftSession(draftId)).toEqual(session);
      expect(store.getState().getComposerDraft(draftId)).toBe(draft);
    });

    it.each<[string, (id: DraftId) => void, string]>([
      ["types", (id) => store.getState().setPrompt(id, "Mine"), "Mine"],
      ["adds an image or key", (id) => void pending.add(id), ""],
      [
        "picks a model",
        (id) => store.getState().setModelSelection(id, { ...home }, { explicit: true }),
        "",
      ],
      [
        "moves the project",
        (id) =>
          store.getState().setDraftThreadContext(id, {
            projectRef: ref("laptop", "zeta"),
            environmentSelection: "manual",
          }),
        "",
      ],
      [
        "picks another base branch",
        (id) => store.getState().setDraftThreadContext(id, { branch: "other" }),
        "",
      ],
      [
        "switches to the local checkout",
        (id) => store.getState().setDraftThreadContext(id, { envMode: "local" }),
        "",
      ],
      [
        "turns on Plan mode",
        (id) => store.getState().setDraftThreadContext(id, { interactionMode: "plan" }),
        "",
      ],
    ])("writes nothing when the user %s while it opens", async (what, change, kept) => {
      let changed: unknown;
      let changedDraft: unknown;
      // Always the mode the draft is not in, so writing it would show.
      const interactionMode = what === "turns on Plan mode" ? "default" : "plan";
      const result = await handOff({ interactionMode }, (id) => {
        change(id);
        changed = store.getState().getDraftSession(id);
        changedDraft = store.getState().getComposerDraft(id);
      });
      expect(result).toEqual({
        ok: false,
        reason: "The draft changed while it opened",
        keptText: true,
      });
      expect(prompt(opened())).toBe(kept);
      expect(store.getState().getDraftSession(opened())).toEqual(changed);
      expect(store.getState().getComposerDraft(opened())).toEqual(changedDraft);
    });

    const changes: Array<[string, (id: DraftId) => void]> = [
      [
        "turns on Plan mode",
        (id) => store.getState().setDraftThreadContext(id, { interactionMode: "plan" }),
      ],
      [
        "switches to the local checkout",
        (id) => store.getState().setDraftThreadContext(id, { envMode: "local" }),
      ],
      ["types", (id) => store.getState().setPrompt(id, "Mine")],
    ];

    it.each(changes)(
      "gives its machine back after the user %s while it opens",
      async (_, change) => {
        expect((await handOff({}, change)).ok).toBe(false);
        const draftId = opened();
        expect(picked(draftId)).toEqual({ model: "gpt-a", explicit: false });
        expect(tracker.get(draftId)).toEqual({
          environmentId: "laptop",
          projectId: "app",
          introducedManualEnv: true,
        });
        store.getState().setPrompt(draftId, "");
        // While its page is open the draft keeps its workspace, and so its machine.
        await open(null, { fromComb: false });
        expect(machine(draftId)).toBe("manual");
        expect((await open(null)).draftId).toBe(draftId);
        expect(machine(draftId)).toBe("auto");
        expect(tracker.get(draftId)).toBeUndefined();
      },
    );

    it.each(changes)(
      "leaves a machine the user chose before, when the user %s while it opens",
      async (_, change) => {
        const { draftId } = await open(null);
        store.getState().setDraftThreadContext(draftId, { environmentSelection: "manual" });
        expect((await handOff({}, change)).ok).toBe(false);
        expect(opened()).toBe(draftId);
        expect(tracker.get(draftId)).toBeUndefined();
        store.getState().setPrompt(draftId, "");
        expect((await open(null)).draftId).toBe(draftId);
        expect(machine(draftId)).toBe("manual");
      },
    );

    it("still takes back the account of an earlier compose after a refusal", async () => {
      const { draftId } = await open(work);
      await handOff({}, changes[0]![1]);
      expect(opened()).toBe(draftId);
      await open(null);
      expect([machine(draftId), picked(draftId)]).toEqual([
        "auto",
        { model: "gpt-a", explicit: false },
      ]);
    });

    it("does not own the machine of a draft the user moved while it opens", async () => {
      const { draftId } = await open(work);
      await handOff({}, (id) =>
        store.getState().setDraftThreadContext(id, {
          projectRef: ref("server", "app"),
          environmentSelection: "manual",
        }),
      );
      expect(opened()).toBe(draftId);
      expect(tracker.get(draftId)).toBeUndefined();
      expect(machine(draftId)).toBe("manual");
    });

    it("accepts the base branch that the open page fills in", async () => {
      const result = await handOff({ branch: null }, (id) =>
        store.getState().setDraftThreadContext(id, { branch: "main" }),
      );
      expect(result.ok).toBe(true);
      expect(prompt(opened())).toBe("From Comb");
    });

    it("says to check Plan mode, and does not leave it on for the next draft", async () => {
      const mode = () => store.getState().getDraftSession(opened())?.interactionMode;
      expect(await handOff({ interactionMode: "plan" })).toMatchObject({
        ok: true,
        planNotice: "Opened in full draft. Verify Plan mode before sending",
      });
      expect(mode()).toBe("plan");
      store.getState().setPrompt(opened(), "");
      expect(await handOff({ interactionMode: "default" })).not.toHaveProperty("planNotice");
      expect(mode()).toBe("default");
    });

    it("keeps the text when nothing can open", async () => {
      const sessions = store.getState().draftThreadsByThreadKey;
      expect(await handOff({}, null, () => "This project is not available")).toEqual({
        ok: false,
        reason: "This project is not available",
        keptText: true,
      });
      expect(store.getState().draftThreadsByThreadKey).toBe(sessions);
      router.navigate.mockRejectedValueOnce(new Error("offline"));
      expect(await handOff()).toMatchObject({ ok: false, keptText: true });
    });
  });
});
