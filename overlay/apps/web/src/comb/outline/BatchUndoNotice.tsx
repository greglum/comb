/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { XIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { outlineFocusTarget, outlinePaneTarget } from "./outlineFocusTarget";
import type { BatchSettleReceipt, BulkSettle } from "./useBulkSettle";

function summaryOf({ settled }: BatchSettleReceipt): string {
  if (settled.length === 0) return "No threads settled";
  return `Settled ${settled.length} ${settled.length === 1 ? "thread" : "threads"}`;
}

function detailOf({ skippedCount, failures, undoFailures }: BatchSettleReceipt): string {
  return [
    [skippedCount, "skipped"],
    [failures.length, "failed"],
    [undoFailures.length, "not undone"],
  ]
    .filter(([count]) => count !== 0)
    .map(([count, what]) => ` · ${count} ${what}`)
    .join("");
}

/** How far the running batch is. */
export function BatchProgress({
  running: { kind, completed, total },
  className,
}: {
  readonly running: NonNullable<BulkSettle["running"]>;
  readonly className?: string;
}) {
  return (
    <p
      role="progressbar"
      aria-label={kind === "settle" ? "Settling threads" : "Undoing"}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={completed}
      className={cn("tabular-nums", className)}
    >
      {kind === "settle" ? "Settling" : "Undoing"} {completed} of {total}…
    </p>
  );
}

/**
 * What each batch did, until the user undoes or dismisses it. Undo is only on its button: the
 * shortcut belongs to the app's own notice, which covers the last single action.
 */
export function BatchUndoNotice({ bulkSettle }: { readonly bulkSettle: BulkSettle }) {
  const { receipts, running } = bulkSettle;
  const latest = receipts.at(-1);
  return (
    <>
      {/* Always there, since a live region that mounts already filled is not read out. */}
      <p role="status" className="sr-only">
        {latest === undefined ? null : `${summaryOf(latest)}${detailOf(latest)}`}
      </p>
      {/* A batch goes on once its review is closed, and this is then all that shows it. */}
      {running === null ? null : (
        <BatchProgress
          running={running}
          className="shrink-0 border-t border-sidebar-border/60 px-3 py-1.5 text-xs text-sidebar-muted-foreground"
        />
      )}
      {receipts.length === 0 ? null : (
        <ul
          aria-label="Settled batches"
          className="max-h-48 shrink-0 divide-y divide-sidebar-border/60 overflow-y-auto overscroll-contain border-t border-sidebar-border/60"
        >
          {receipts.map((receipt) => (
            <Receipt key={receipt.id} receipt={receipt} bulkSettle={bulkSettle} />
          ))}
        </ul>
      )}
    </>
  );
}

function Receipt({
  receipt,
  bulkSettle,
}: {
  readonly receipt: BatchSettleReceipt;
  readonly bulkSettle: BulkSettle;
}) {
  const [showsFailures, setShowsFailures] = useState(false);
  const failuresId = useId();
  const { id, settled, undoing, undoFailures } = receipt;
  const busy = bulkSettle.running !== null;
  const failures = [...undoFailures, ...receipt.failures];
  /** Before a batch disables these buttons or the receipt goes, or a chat would get the focus. */
  const leave = () => outlineFocusTarget()?.focus({ preventScroll: true });
  const undo = () => {
    leave();
    void bulkSettle.undoReceipt(id);
  };
  const dismiss = () => {
    leave();
    bulkSettle.dismissReceipt(id);
  };
  /** The undo came last, so where both failed it is the one to finish. */
  const retry = () => {
    if (undoFailures.length > 0) return undo();
    // Settling the last visible thread unmounts the tree, so keep focus on the persistent pane.
    outlinePaneTarget()?.focus({ preventScroll: true });
    void bulkSettle.retryFailedSettle(id);
  };
  return (
    <li className="px-3 py-1.5 text-xs">
      <div className="flex items-center gap-1">
        <p className="min-w-0 flex-1">
          {undoing ? (
            "Undoing…"
          ) : (
            <>
              {summaryOf(receipt)}
              <span className="text-sidebar-muted-foreground">{detailOf(receipt)}</span>
            </>
          )}
        </p>
        {settled.length > 0 ? (
          <Button size="xs" variant="ghost" disabled={busy} onClick={undo}>
            Undo
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Dismiss"
          disabled={busy}
          onClick={dismiss}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      {failures.length > 0 ? (
        <>
          <div className="-ms-2 flex flex-wrap items-center gap-1">
            <Button size="xs" variant="ghost" disabled={busy} onClick={retry}>
              Retry failed
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              aria-expanded={showsFailures}
              aria-controls={showsFailures ? failuresId : undefined}
              onClick={() => setShowsFailures((shown) => !shown)}
            >
              {showsFailures ? "Hide failures" : "View failures"}
            </Button>
          </div>
          {showsFailures ? (
            <ul id={failuresId} className="space-y-1 pt-1">
              {failures.map(({ key, title, error }) => (
                <li key={key}>
                  <bdi className="block truncate">{title}</bdi>
                  <span className="text-sidebar-muted-foreground">{error}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </li>
  );
}
