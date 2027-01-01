/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useRef, useState } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useStableCallback } from "../hooks/useStableCallback";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { type StoredSnapshot, storeSnapshotRead } from "./detail/githubProfile";
import { resolveCombProject } from "./fleetProviders";
import type { CombData } from "./host";

const FILE_READ_TIMEOUT_MS = 1_500;
/** Sooner than a poll, since a read often fails only while the app starts or reconnects. */
const RETRY_INTERVAL_MS = 15_000;

export interface FleetFileRead {
  readonly ok: boolean;
  readonly file: {
    readonly contents: string;
    readonly truncated: boolean;
  } | null;
}

async function readFleetFile(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  signal?: AbortSignal,
): Promise<FleetFileRead> {
  const timeout = AbortSignal.timeout(FILE_READ_TIMEOUT_MS);
  const result = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.readFile({
      environmentId,
      input: { cwd, relativePath, allowMissing: true },
    }),
    {
      label: `Read ${relativePath}`,
      reportFailure: false,
      refresh: true,
      signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
    },
  );
  if (result._tag !== "Success") return { ok: false, file: null };
  if (result.value.exists === false) return { ok: true, file: null };
  const { contents, truncated } = result.value;
  return { ok: true, file: { contents, truncated } };
}

const NOTHING_STORED: StoredSnapshot<never> = { scope: null, snapshot: null, failed: false };

/** Where one environment and project keep the snapshot, or a null scope when it cannot be read. */
export interface SnapshotFileSource {
  readonly scope: string | null;
  /** Asked again right before each read, since a permission can end between two renders. */
  readonly mayRead: () => boolean;
  readonly readFile: (signal: AbortSignal) => Promise<FleetFileRead>;
  readonly onRefreshFailed: () => void;
}

const UNREADABLE: SnapshotFileSource = {
  scope: null,
  mayRead: () => false,
  readFile: async () => ({ ok: false, file: null }),
  onRefreshFailed: () => {},
};

export function useSnapshotFileSource(
  projects: CombData["projects"],
  path: string,
): SnapshotFileSource {
  const environmentId = usePrimaryEnvironmentId();
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const workspaceRoot = resolveCombProject(projects, environmentId)?.workspaceRoot ?? null;
  if (environmentId === null || workspaceRoot === null || !canReadFiles) return UNREADABLE;
  return {
    scope: `${environmentId}:${workspaceRoot}`,
    mayRead: () => readEnvironmentScope(environmentId, AuthFilesystemReadScope),
    readFile: (signal) => readFleetFile(environmentId, workspaceRoot, path, signal),
    onRefreshFailed: () =>
      void toastManager.add(
        stackedThreadToast({
          type: "error",
          title: `Could not read ${path}`,
          description: "Showing the last loaded copy.",
        }),
      ),
  };
}

/** A missing file reads as null. A failed or unreadable one is undefined, which keeps the last. */
function snapshotIn<T>(
  read: FleetFileRead,
  parse: (contents: string) => T | null,
): T | null | undefined {
  if (!read.ok) return undefined;
  if (read.file === null) return null;
  if (read.file.truncated) return undefined;
  return parse(read.file.contents) ?? undefined;
}

export function useSnapshotFile<T>(
  { scope, mayRead, readFile, onRefreshFailed }: SnapshotFileSource,
  parse: (contents: string) => T | null,
  pollIntervalMs: number,
  active: boolean,
) {
  const [stored, setStored] = useState<StoredSnapshot<T>>(NOTHING_STORED);
  const [refreshingScope, setRefreshingScope] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  // Dropped at once, so a permission that comes back never shows what was read before it went.
  if (stored !== NOTHING_STORED && stored.scope !== scope) setStored(NOTHING_STORED);

  /** False only when this read failed and nothing newer has taken its place. */
  const load = useStableCallback(async (): Promise<boolean> => {
    if (scope === null || !mayRead()) return true;
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    const snapshot = snapshotIn(await readFile(request.signal), parse);
    if (requestRef.current !== request) return true;
    setStored((current) => storeSnapshotRead(current, scope, snapshot));
    return snapshot !== undefined;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the file while visible and cancels reads when hidden or the source changes
  useEffect(() => {
    if (scope === null || !active) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const loadOrRetry = async () => {
      clearTimeout(retry);
      // A read that was cancelled does not count as failed, so nothing is retried while hidden.
      if (!(await load())) retry = setTimeout(() => void loadOrRetry(), RETRY_INTERVAL_MS);
    };
    const loadAndPoll = () => {
      clearInterval(timer);
      clearTimeout(retry);
      if (document.visibilityState !== "visible") {
        requestRef.current?.abort();
        requestRef.current = null;
        return;
      }
      void loadOrRetry();
      timer = setInterval(() => void loadOrRetry(), pollIntervalMs);
    };
    loadAndPoll();
    document.addEventListener("visibilitychange", loadAndPoll);
    return () => {
      document.removeEventListener("visibilitychange", loadAndPoll);
      clearInterval(timer);
      clearTimeout(retry);
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [scope, active, load, pollIntervalMs]);

  const refreshing = scope !== null && refreshingScope === scope;
  const refresh = async (): Promise<void> => {
    if (scope === null || refreshing) return;
    setRefreshingScope(scope);
    const loaded = await load();
    setRefreshingScope((current) => (current === scope ? null : current));
    if (!loaded) onRefreshFailed();
  };

  return { stored, scope, refreshing, refresh };
}
