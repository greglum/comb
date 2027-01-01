/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState, type ReactNode } from "react";

import { useOpenThreadFamily } from "../../components/ThreadRouteView";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../components/ui/empty";
import { Spinner } from "../../components/ui/spinner";
import { useDelayedStatus } from "../../hooks/useDelayedStatus";
import { useHiddenThreadKeys } from "../../state/entities";
import { useEnvironmentConnection } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { threadFamilies } from "../../state/threads";
import type { CombData } from "../host";
import { PaneHeader, type PaneBack } from "../panes/PaneHeader";
import type { CombThread } from "../types";
import type { CombActions } from "../useCombActions";
import { FleetMapLiveThread } from "./FleetMapLiveThread";
import { ThreadHeader } from "./ThreadHeader";
import { useRested } from "./useRested";

/** Whether the machine is connected or on its first try, so what it has not sent is still coming. */
function useReachable(environmentId: EnvironmentId | null, ready: boolean): boolean {
  const { isReady, connection } = useEnvironmentConnection(environmentId);
  // Not tried yet, or off. `ready` turns false again whenever any machine retries, so it decides
  // nothing for a machine that has an answer of its own.
  if (connection?.phase === "available") return !ready;
  if (connection === null) return !isReady || !ready;
  return connection.phase === "connected" || connection.phase === "connecting";
}

/** Why a picked thread is not in the list. */
type AbsentReason = "loading" | "missing" | "hidden" | "failed" | "unreachable";

/**
 * Thread lists leave finished agents out; a held family brings them in. One hold serves every
 * thread of the family, since changing it drops their rows until the next read lands. Returns
 * what it means when the picked thread is still not listed.
 */
function useHeldFamily(picked: string | null, rested: boolean, ready: boolean): AbsentReason {
  const [heldKey, setHeldKey] = useState<string | null>(null);
  const held = heldKey === null ? null : parseScopedThreadKey(heldKey);
  const ref = picked === null ? null : parseScopedThreadKey(picked);
  const family = useEnvironmentQuery(
    held === null ? null : threadFamilies.familyAtom(held.environmentId, held.threadId),
  );
  const holdsPicked =
    held !== null &&
    held.environmentId === ref?.environmentId &&
    // A reconnect reads the family again, and until then it cannot tell who is in it.
    (heldKey === picked ||
      family.isPending ||
      family.data?.threads.some((thread) => thread.id === ref.threadId) === true);
  const nextKey = ref === null ? null : rested && !holdsPicked ? picked : heldKey;
  if (nextKey !== heldKey) setHeldKey(nextKey);
  useOpenThreadFamily(held, true);
  const reachable = useReachable(ref?.environmentId ?? null, ready);
  const hiddenKeys = useHiddenThreadKeys();
  if (ref === null) return "missing";
  if (hiddenKeys.has(threadKey(ref))) return "hidden";
  if (!reachable) return "unreachable";
  if (!rested || family.isPending) return "loading";
  return family.error === null ? "missing" : "failed";
}

export function DetailPane({
  thread,
  overview,
  picked,
  clicked,
  data,
  actions,
  alerts,
  leftmost,
  back,
  focused,
  onFocus,
  onSettle,
  onSnooze,
  onOpenThread,
}: {
  thread: CombThread | null;
  /** What to show while no thread is open. */
  overview: ReactNode;
  picked: string | null;
  /** The thread last picked with the pointer, which opens at once. */
  clicked: string | null;
  data: CombData;
  actions: CombActions;
  alerts: ReactNode;
  leftmost: boolean;
  back: PaneBack | null;
  focused: boolean;
  onFocus: (() => void) | null;
  onSettle: (thread: CombThread) => void;
  onSnooze: (thread: CombThread) => void;
  onOpenThread: (key: string) => void;
}) {
  const rested = useRested(picked, clicked);
  const reason = useHeldFamily(picked, rested, data.ready);
  // Delayed, so neither a fast load nor a row that is about to arrive flashes a message.
  const absent = useDelayedStatus(picked ?? "", picked !== null && thread === null ? reason : null);
  if (thread === null) {
    return (
      <>
        {picked === null ? (
          <>
            {/* No line under it: the overview draws one below its own tabs. */}
            {leftmost ? <PaneHeader leftmost={leftmost} back={back} /> : null}
            {overview}
          </>
        ) : (
          <>
            <div className="relative shrink-0">
              <PaneHeader leftmost={leftmost} back={back} />
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-0 bottom-0 border-b border-border/40"
              />
            </div>
            <AbsentThread reason={absent} onHome={back?.onBack ?? null} />
          </>
        )}
      </>
    );
  }
  return (
    <>
      <ThreadHeader
        thread={thread}
        data={data}
        actions={actions}
        alerts={alerts}
        leftmost={leftmost}
        back={back}
        focused={focused}
        onFocus={onFocus}
        onSettle={onSettle}
        onSnooze={onSnooze}
        onOpenThread={onOpenThread}
      />
      {rested ? <FleetMapLiveThread thread={thread} onOpenFull={actions.open} /> : null}
    </>
  );
}

const ABSENT: Readonly<
  Record<Exclude<AbsentReason, "loading">, { readonly title: string; readonly description: string }>
> = {
  missing: {
    title: "This thread is not here",
    description: "It may have been archived or deleted.",
  },
  // T3 Code has no switch for this on any screen.
  hidden: {
    title: "A tag filter hides this thread",
    description:
      'To see it, set "hideTaggedThreads" to false in userdata/settings.json on its machine. If it stays hidden, do the same on your other machines.',
  },
  failed: {
    title: "This thread could not be loaded",
    description: "Go home and open it again to retry.",
  },
  unreachable: {
    title: "This environment is not connected",
    description: "The thread is in an environment that Comb cannot reach right now.",
  },
};

/** In place of a picked thread. Stays blank until there is a `reason` to show. */
function AbsentThread({
  reason,
  onHome,
}: {
  readonly reason: AbsentReason | null;
  readonly onHome: (() => void) | null;
}) {
  const notice = reason === null || reason === "loading" ? null : ABSENT[reason];
  return (
    <Empty size="compact">
      <EmptyHeader role="status">
        {reason === "loading" ? (
          <EmptyDescription>
            <span className="flex items-center gap-2">
              <Spinner size="sm" aria-hidden />
              Loading the thread
            </span>
          </EmptyDescription>
        ) : null}
        {notice === null ? null : (
          <>
            <EmptyTitle>{notice.title}</EmptyTitle>
            <EmptyDescription>{notice.description}</EmptyDescription>
          </>
        )}
      </EmptyHeader>
      {notice === null || onHome === null ? null : (
        <EmptyContent>
          <Button size="sm" variant="outline" onClick={onHome}>
            Go home
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}
