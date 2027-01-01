import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../providerInstances";
import { ALLOWED_CURSOR_MODELS, resolveCombProject, resolveReadyProviders } from "./fleetProviders";

const ENV_ID = EnvironmentId.make("env-1");
const PROJECT_ID = ProjectId.make("proj-comb");
const COMB_REPO = "/workspace/t3-comb";

const UNIFIED_SETTINGS = {
  ...DEFAULT_SERVER_SETTINGS,
  ...DEFAULT_CLIENT_SETTINGS,
};

function makeModel(
  slug: string,
  name: string,
  extra: Partial<ServerProviderModel> = {},
): ServerProviderModel {
  return {
    slug,
    name,
    isCustom: false,
    capabilities: { optionDescriptors: [] },
    ...extra,
  };
}

function makeProviderEntry(input: {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName: string;
  readonly models: ReadonlyArray<ServerProviderModel>;
}): ProviderInstanceEntry {
  const instanceId = ProviderInstanceId.make(input.instanceId);
  const driverKind = ProviderDriverKind.make(input.driver);
  const snapshot = {
    instanceId,
    driver: driverKind,
    displayName: input.displayName,
    enabled: true,
    installed: true,
    status: "ready" as const,
    availability: "available" as const,
    models: input.models,
    checkedAt: "2026-12-29T00:00:00.000Z",
  } as unknown as ProviderInstanceEntry["snapshot"];

  return {
    instanceId,
    driverKind,
    displayName: input.displayName,
    enabled: true,
    installed: true,
    status: "ready",
    isDefault: input.instanceId === input.driver,
    isAvailable: true,
    snapshot,
    models: input.models,
  };
}

const PROVIDERS = new Map(
  [
    makeProviderEntry({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      models: [
        makeModel("gemini-4-neon", "Gemini 4 Neon"),
        makeModel("default", "Default"),
        makeModel("auto", "Auto"),
      ],
    }),
    makeProviderEntry({
      instanceId: "cursor",
      driver: "cursor",
      displayName: "Cursor",
      models: [
        makeModel("grok-4.7", "Grok 4.7", { aliases: ["grok"] }),
        makeModel("grok-4.6", "Grok 4.6"),
        makeModel("composer-2.5", "Composer 2.5"),
        makeModel("claude-4-sonnet", "Claude 4 Sonnet"),
        makeModel("gpt-5", "GPT-5"),
        makeModel("auto", "Auto"),
        makeModel("default", "Default"),
        makeModel("grok-custom", "Grok Custom", { isCustom: true }),
      ],
    }),
  ].map((entry) => [entry.instanceId as string, entry]),
);

function makeProject(id: ProjectId = PROJECT_ID): EnvironmentProject {
  return {
    environmentId: ENV_ID,
    id,
    title: "t3-comb",
    workspaceRoot: COMB_REPO,
    archivedAt: null,
  } as unknown as EnvironmentProject;
}

describe("resolveReadyProviders", () => {
  it("filters Cursor to ALLOWED_CURSOR_MODELS and strips auto, default, and custom models", () => {
    const providers = resolveReadyProviders({
      data: {
        providers: new Map([[ENV_ID, PROVIDERS]]),
        now: Date.parse("2026-12-29T12:00:00.000Z"),
      },
      environmentId: ENV_ID,
      serverConfig: null,
      unifiedSettings: UNIFIED_SETTINGS,
      projectId: PROJECT_ID,
    });

    const cursor = providers.find((provider) => provider.instanceId === "cursor");
    expect(cursor?.models.map((model) => model.slug)).toEqual([
      "grok-4.7",
      "grok-4.6",
      "composer-2.5",
    ]);
    for (const slug of cursor?.models.map((model) => model.slug) ?? []) {
      expect(ALLOWED_CURSOR_MODELS.has(slug)).toBe(true);
    }

    const antigravity = providers.find((provider) => provider.instanceId === "antigravity");
    expect(antigravity?.models.map((model) => model.slug)).toEqual(["gemini-4-neon"]);
  });
});

describe("resolveCombProject", () => {
  it("matches Comb project across trailing separators and Windows path case", () => {
    const posix = { ...makeProject(), workspaceRoot: "/workspace/t3-comb/" };
    expect(resolveCombProject([posix], ENV_ID, COMB_REPO)?.id).toBe(PROJECT_ID);

    const windows = { ...makeProject(), workspaceRoot: "C:\\Repos\\T3-Comb\\" };
    expect(resolveCombProject([windows], ENV_ID, "c:/repos/t3-comb")?.id).toBe(PROJECT_ID);
  });
});
