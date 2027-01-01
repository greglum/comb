/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ArrowUpRightIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { useMergedSettings } from "../../hooks/useSettings";
import { useServerConfigs } from "../../state/entities";
import type { CombData } from "../host";
import { FleetMapProjectGithubSummary } from "./FleetMapGithubInfo";
import { computeProjectPeerRecommendation, type MixEntry } from "./fleetMapPeer";
import type { CapacityOf, FleetMapWorkflow, ProjectGithubSummary } from "./fleetMapTypes";

function MixLine({ label, mix }: { readonly label: string; readonly mix: readonly MixEntry[] }) {
  if (mix.length === 0) return null;
  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      <span className="sr-only">{label}: </span>
      {mix.map((entry) => `${entry.count} ${entry.label}`).join(" · ")}
    </p>
  );
}

/** What a picked project runs on, its GitHub state, and a peer on another provider. */
export function FleetMapProjectInsights({
  projectKey,
  data,
  capacityOf,
  githubSummary,
  workflow,
}: {
  readonly projectKey: string;
  readonly data: CombData;
  readonly capacityOf: CapacityOf;
  readonly githubSummary?: ProjectGithubSummary | undefined;
  readonly workflow?: FleetMapWorkflow | undefined;
}) {
  const project = data.projectsByKey.get(projectKey);
  const serverConfigs = useServerConfigs();
  const serverConfig =
    project === undefined ? null : (serverConfigs.get(project.environmentId) ?? null);
  const unifiedSettings = useMergedSettings(serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS);
  const peer = computeProjectPeerRecommendation({
    projectKey,
    data,
    capacityOf,
    config: { serverConfig, unifiedSettings },
  });
  const candidate = peer?.candidate ?? null;
  const onNewThread = workflow?.onNewThread;
  const hasMix = peer !== null && peer.activeTotal > 0;
  const hasPeer = candidate !== null && onNewThread !== undefined;
  if (!hasMix && !hasPeer && githubSummary === undefined) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {hasMix ? (
        <div className="flex min-w-0 flex-col gap-1">
          <MixLine label="Active providers" mix={peer.providerMix} />
          <MixLine label="Active models" mix={peer.modelMix} />
        </div>
      ) : null}
      {githubSummary === undefined ? null : (
        <FleetMapProjectGithubSummary summary={githubSummary} />
      )}
      {hasPeer ? (
        <div className="flex min-w-0 flex-col items-start gap-2 pt-1">
          <p className="max-w-full text-xs break-words text-muted-foreground tabular-nums">
            <bdi>{candidate.account.label}</bdi> · {Math.round(candidate.remainingPct)}% left
          </p>
          <Button
            size="xs"
            variant="secondary"
            onClick={(event) =>
              onNewThread(
                {
                  kind: "explicit-project",
                  projectKey,
                  accountKey: candidate.account.key,
                  manualEnvironment: true,
                },
                event.currentTarget,
              )
            }
          >
            Spawn peer with {candidate.account.provider.label}
            <ArrowUpRightIcon aria-hidden />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
