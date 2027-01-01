import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { subscribe, request, type EnvironmentRpcInput } from "@t3tools/client-runtime/rpc";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { hiddenThreadKeys } from "@t3tools/client-runtime/state/threads";
import { ORCHESTRATION_V2_WS_METHODS as methods } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { combThreads, type CombData } from "../host";

// Like T3's Wrapped reader, take just the initial untrimmed snapshot. Never subscribe to 20k chats.
const compact = { compactShell: true, compactIds: true };
const historyQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "comb:history",
  idleTtlMs: 0,
  staleTimeMs: 0,
  execute: Effect.fn("Comb.history")(function* (_: null) {
    const live = yield* subscribe(methods.subscribeShell, compact).pipe(
      Stream.filter((event) => event.kind === "snapshot"),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
    );
    const archive = yield* request(methods.getArchivedShellSnapshot, compact).pipe(
      Effect.timeout("20 seconds"),
      Effect.orElseSucceed(() => null),
    );
    return {
      incomplete: archive === null,
      threads: [...live.snapshot.threads, ...(archive?.threads ?? [])],
      projects: [...live.snapshot.projects, ...(archive?.projects ?? [])],
    };
  }, Effect.timeout("60 seconds")),
});

/** Bumped by Refresh, so open run details and timelines reload with the thread list. */
export const historyRefreshAtom = Atom.make(0).pipe(Atom.keepAlive);

const sources = Atom.make((get) =>
  [...get(liveShellEnvironmentIdsAtom)].map((environmentId) => ({
    environmentId,
    query: historyQuery({ environmentId, input: null }),
  })),
);
/** Each copy a moved thread left behind, with the key it continues as on another machine. */
export function movedThreads(
  shells: ReadonlyMap<string, Pick<EnvironmentThreadShell, "handoff" | "movedFrom">>,
): Map<string, string> {
  const moved = new Map<string, string>();
  // Never in a circle, as after a move back. Every chain ends at a listed thread, so none is lost.
  const link = (copy: string, next: string) => {
    if (moved.get(copy) === next) return;
    let end = next;
    while (end !== copy && moved.has(end)) end = moved.get(end)!;
    if (end !== copy) moved.set(copy, next);
  };
  for (const [key, shell] of shells)
    if (shell.movedFrom) link(scopedThreadKey(shell.movedFrom), key);
  for (const [key, shell] of shells) {
    if (shell.handoff?.state !== "departed") continue;
    const next = scopedThreadKey(shell.handoff);
    // After two moves only the last copy may name the middle one, whose machine can be offline.
    if (shells.has(next) || moved.has(next)) link(key, next);
  }
  return moved;
}

/** What the connected machines sent, with moved threads merged. Exported so a test can fill it. */
export const historyAtom = Atom.make((get) => {
  const inputs = get(sources);
  let loading = false,
    failed = false;
  const environments = inputs.map(({ environmentId, query }) => {
    const result = get(query);
    loading ||= AsyncResult.isInitial(result) || result.waiting;
    failed ||= AsyncResult.isFailure(result);
    const snapshot = AsyncResult.getOrElse(result, () => null);
    failed ||= snapshot?.incomplete === true;
    return {
      environmentId,
      threads: snapshot?.threads ?? [],
      projects: snapshot?.projects ?? [],
      hiddenTags: get(serverEnvironment.hiddenThreadTagsAtom(environmentId)),
    };
  });
  const hidden = hiddenThreadKeys(
    environments,
    undefined,
    undefined,
    get(environmentThreadShells.anyEnvironmentHidingAtom),
  );
  const shells = new Map<string, ReturnType<typeof presentThreadShell>>();
  const titles = new Map<string, string>();
  for (const { environmentId, threads, projects } of environments) {
    for (const project of projects) titles.set(environmentId + ":" + project.id, project.title);
    for (const row of threads) {
      const ref = { environmentId, threadId: row.id };
      if (hidden.has(threadKey(ref))) continue;
      const key = scopedThreadKey(ref);
      if (!shells.has(key)) shells.set(key, presentThreadShell(environmentId, row));
    }
  }
  const moved = movedThreads(shells);
  for (const key of moved.keys()) shells.delete(key);
  return { shells, moved, titles, loading, failed, inputs };
});

export function useHistory(data: CombData) {
  const { shells, moved, titles, loading, failed, inputs } = useAtomValue(historyAtom);
  const delegated = new Set<string>();
  for (const [key, shell] of shells)
    if (
      shell.delegatedFrom &&
      (shells.has(scopedThreadKey(shell.delegatedFrom)) ||
        moved.has(scopedThreadKey(shell.delegatedFrom)))
    )
      delegated.add(key);
  const rows = combThreads({
    shells: [...shells.values()],
    delegated,
    providers: data.providers,
    projects: data.projectsByKey,
    environmentLabels: new Map([...(data.machines ?? [])].map(([key, m]) => [key, m.label])),
    now: new Date(data.now).toISOString(),
  });
  const threads = rows.map((row) => {
    const shell = shells.get(row.key)!;
    const parent = shell.lineage.parentThreadId;
    let parentKey =
      row.parentKey ??
      (parent ? scopedThreadKey({ environmentId: shell.environmentId, threadId: parent }) : null);
    for (let i = 0; parentKey && i < moved.size && moved.has(parentKey); i++)
      parentKey = moved.get(parentKey)!;
    const request = shell.source.pendingRuntimeRequest;
    const project = titles.get(row.project.key);
    return {
      ...row,
      createdAt: Date.parse(shell.createdAt),
      ...(row.state === "needsYou" && !shell.archivedAt && request && request.blocking !== false
        ? { waitingSince: DateTime.toEpochMillis(request.createdAt) }
        : {}),
      project: project ? { key: row.project.key, label: project } : row.project,
      archived: shell.archivedAt !== null,
      state: shell.archivedAt !== null ? ("settled" as const) : row.state,
      parentKey,
    };
  });
  return {
    threads,
    loading,
    failed,
    connected: inputs.length,
    refresh: () => {
      for (const { query } of inputs) appAtomRegistry.refresh(query);
      appAtomRegistry.update(historyRefreshAtom, (count) => count + 1);
    },
  };
}

export const runsQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "comb:history:runs",
  idleTtlMs: 0,
  staleTimeMs: 0,
  refreshTrigger: () => historyRefreshAtom,
  execute: (input: EnvironmentRpcInput<typeof methods.getThreadProjection>) =>
    request(methods.getThreadProjection, input).pipe(Effect.timeout("20 seconds")),
});
