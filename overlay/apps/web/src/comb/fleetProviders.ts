import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings, UnifiedSettings } from "@t3tools/contracts/settings";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";

import { getDisplayModelName } from "../components/chat/providerIconUtils";
import { type AppModelOption, getAppModelOptionsForInstance } from "../modelSelection";
import {
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
  type ProviderInstanceEntry,
} from "../providerInstances";
import { isRuntimeModelDefaultAlias } from "../providerModels";
import type { CombData } from "./host";

/** Cursor models permitted on Comb sends; pooled/auto/other Cursor models are blocked. */
export const ALLOWED_CURSOR_MODELS: ReadonlySet<string> = new Set([
  "grok-4.7",
  "grok-4.6",
  "composer-2.5",
]);

const CURSOR_DRIVER_KIND = "cursor";

const DISALLOWED_PLACEHOLDER_SLUGS: ReadonlySet<string> = new Set(["auto", "default"]);

const repoEnv = import.meta.env as {
  readonly VITE_T3_COMB_REPO?: string;
};
export const COMB_REPO_PATH = repoEnv.VITE_T3_COMB_REPO?.trim() || null;

/** The slice of server config Comb provider resolution reads; never includes live telemetry. */
export interface FleetServerConfig {
  readonly settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;
}

interface FleetModelOption {
  readonly slug: string;
  readonly label: string;
}

export interface FleetProvider {
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly driverKind: ProviderInstanceEntry["driverKind"];
  readonly accentColor: ProviderInstanceEntry["accentColor"];
  readonly acpRegistryAgentId: ProviderInstanceEntry["acpRegistryAgentId"];
  readonly acpRegistryIconUrl: ProviderInstanceEntry["acpRegistryIconUrl"];
  readonly models: ReadonlyArray<FleetModelOption>;
  /** Model slugs whose usage window is confirmed exhausted; unknown capacity stays eligible. */
  readonly exhaustedModels: ReadonlySet<string>;
}

export interface FleetSelectedModel {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly modelLabel: string;
  readonly accountLabel: string;
  readonly provider: FleetProvider;
}

export function resolveCombProject(
  projects: ReadonlyArray<EnvironmentProject>,
  environmentId: EnvironmentId | null,
  combRepoPath: string | null = COMB_REPO_PATH,
): EnvironmentProject | null {
  if (environmentId === null || combRepoPath === null) return null;
  const trimmed = combRepoPath.trim();
  if (trimmed.length === 0) return null;
  const target = normalizeProjectPathForComparison(trimmed);
  return (
    projects.find(
      (project) =>
        project.environmentId === environmentId &&
        project.archivedAt == null &&
        normalizeProjectPathForComparison(project.workspaceRoot) === target,
    ) ?? null
  );
}

function isAllowedCombModelSlug(driverKind: ProviderDriverKind, slug: string): boolean {
  const normalized = slug.trim();
  if (normalized.length === 0 || normalized !== slug) return false;
  if (DISALLOWED_PLACEHOLDER_SLUGS.has(normalized.toLowerCase())) return false;
  if (isRuntimeModelDefaultAlias(driverKind, normalized)) return false;
  if ((driverKind as string) === CURSOR_DRIVER_KIND) {
    return ALLOWED_CURSOR_MODELS.has(normalized);
  }
  return true;
}

function isAllowedProviderModelOption(
  driverKind: ProviderDriverKind,
  option: AppModelOption,
  advertisedSlugs: ReadonlySet<string>,
): boolean {
  if (option.isUnavailable || option.isCustom) return false;
  if (!advertisedSlugs.has(option.slug)) return false;
  return isAllowedCombModelSlug(driverKind, option.slug);
}

export function resolveProviderModels(
  entry: ProviderInstanceEntry,
  unifiedSettings: UnifiedSettings,
): ReadonlyArray<FleetModelOption> {
  const advertisedSlugs = new Set(
    entry.models.filter((model) => !model.isCustom).map((model) => model.slug),
  );
  const seenSlugs = new Set<string>();
  const candidates: Array<{ readonly slug: string; readonly baseLabel: string }> = [];

  for (const option of getAppModelOptionsForInstance(unifiedSettings, entry)) {
    if (
      seenSlugs.has(option.slug) ||
      !isAllowedProviderModelOption(entry.driverKind, option, advertisedSlugs)
    ) {
      continue;
    }
    seenSlugs.add(option.slug);
    candidates.push({
      slug: option.slug,
      baseLabel: getDisplayModelName(option),
    });
  }

  const labelCounts = new Map<string, number>();
  for (const candidate of candidates) {
    const key = candidate.baseLabel.toLowerCase();
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
  }

  return candidates.map((candidate) => ({
    slug: candidate.slug,
    label:
      (labelCounts.get(candidate.baseLabel.toLowerCase()) ?? 0) > 1
        ? `${candidate.baseLabel} (${candidate.slug})`
        : candidate.baseLabel,
  }));
}

export function resolveReadyProviders(input: {
  readonly data: Pick<CombData, "providers" | "now">;
  readonly environmentId: EnvironmentId | null;
  readonly serverConfig: FleetServerConfig | null;
  readonly unifiedSettings: UnifiedSettings;
  readonly projectId: ProjectId | null;
}): ReadonlyArray<FleetProvider> {
  if (input.environmentId === null) return [];
  const envProviders = input.data.providers.get(input.environmentId);
  if (envProviders === undefined) return [];
  let entries: ReadonlyArray<ProviderInstanceEntry>;
  if (input.serverConfig !== null) {
    const snapshots = [...envProviders.values()].map((entry) => entry.snapshot);
    entries = providerInstanceEntriesFor(snapshots, input.serverConfig.settings, input.projectId);
  } else {
    entries = [...envProviders.values()];
  }
  return entries.flatMap((entry): ReadonlyArray<FleetProvider> => {
    if (!isProviderInstancePickerReady(entry)) return [];
    const models = resolveProviderModels(entry, input.unifiedSettings);
    if (models.length === 0) return [];
    const exhaustedModels = new Set(
      models
        .filter(
          (model) => exhaustedUsageWindow(entry.snapshot, input.data.now, model.slug) !== undefined,
        )
        .map((model) => model.slug),
    );
    return [
      {
        instanceId: entry.instanceId,
        displayName: entry.displayName,
        driverKind: entry.driverKind,
        accentColor: entry.accentColor,
        acpRegistryAgentId: entry.acpRegistryAgentId,
        acpRegistryIconUrl: entry.acpRegistryIconUrl,
        models,
        exhaustedModels,
      },
    ];
  });
}
