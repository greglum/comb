/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Radio, RadioGroup } from "../../components/ui/radio-group";
import { textDirection } from "../../textDirection";
import { BatchProgress } from "./BatchUndoNotice";
import {
  BULK_SETTLE_COHORTS,
  type BulkSettleCandidate,
  type BulkSettleCohortId,
} from "./bulkSettle";
import { outlineFocusTarget } from "./outlineFocusTarget";
import { shortAge } from "./OutlineThreadRow";
import type { BulkSettle } from "./useBulkSettle";

const countThreads = (count: number) => `${count} ${count === 1 ? "thread" : "threads"}`;

/** Lists what a batch would settle, and settles only what is still ticked. */
export function BulkSettleDialog({ bulkSettle }: { readonly bulkSettle: BulkSettle }) {
  // Settled threads leave the live list one by one, so the list stands still while they do.
  const [submitted, setSubmitted] = useState<BulkSettle | null>(null);
  const cohorts = useRef<HTMLDivElement>(null);
  const { openScope, scopeSize, cohort, counts, candidates, selectedKeys, failures, now } =
    submitted ?? bulkSettle;
  const { running } = bulkSettle;
  const settling = submitted !== null;
  const selectedCount = selectedKeys.size;
  const allSelected = selectedCount === candidates.length;
  const errorByKey = new Map(failures.map(({ key, error }) => [key, error]));

  const settle = () => {
    setSubmitted(bulkSettle);
    void bulkSettle.confirm().finally(() => setSubmitted(null));
  };
  /** Also while it settles, which goes on without the review. The next review starts afresh. */
  const close = () => {
    setSubmitted(null);
    bulkSettle.closeReview();
  };
  const toggle = (key: string, checked: boolean) => {
    const next = new Set(selectedKeys);
    if (checked) next.add(key);
    else next.delete(key);
    bulkSettle.setSelectedKeys(next);
  };

  return (
    <Dialog
      open={bulkSettle.openScope !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup
        initialFocus={() =>
          cohorts.current?.querySelector<HTMLElement>('[role=radio][aria-checked="true"]') ?? true
        }
        // The menu item that opened the review is gone by now.
        finalFocus={() => outlineFocusTarget() ?? true}
      >
        <DialogHeader>
          <DialogTitle>Review threads to settle</DialogTitle>
          <DialogDescription>
            <bdi className="wrap-anywhere">{openScope?.label}</bdi> · {countThreads(scopeSize)}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <RadioGroup
            ref={cohorts}
            aria-label="Which threads"
            value={cohort}
            disabled={settling}
            onValueChange={(next: BulkSettleCohortId) => bulkSettle.setCohort(next)}
          >
            {BULK_SETTLE_COHORTS.map(({ id, label }) => (
              <label
                key={id}
                className="flex cursor-pointer items-center gap-2 text-sm has-data-disabled:cursor-default"
              >
                <Radio value={id} />
                <span className="tabular-nums">
                  {label} ({counts[id]})
                </span>
              </label>
            ))}
          </RadioGroup>
          <p className="text-xs text-muted-foreground">
            Pinned, unread, snoozed, active, plan-ready, and open-PR threads are excluded.
          </p>
          {failures.length > 0 && !settling ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {countThreads(failures.length)} could not be settled.
            </p>
          ) : null}
          {candidates.length === 0 ? (
            <p role="status" className="py-6 text-center text-sm text-muted-foreground">
              No eligible threads in this cohort
            </p>
          ) : (
            <div>
              <label className="flex cursor-pointer items-center gap-2 border-b px-2 pb-2 text-sm font-medium has-data-disabled:cursor-default">
                <Checkbox
                  checked={allSelected}
                  indeterminate={selectedCount > 0 && !allSelected}
                  disabled={settling}
                  onCheckedChange={() =>
                    bulkSettle.setSelectedKeys(
                      new Set(allSelected ? [] : candidates.map(({ key }) => key)),
                    )
                  }
                />
                Select all {candidates.length}
              </label>
              <ul
                aria-label="Threads to settle"
                className="max-h-[min(48dvh,22rem)] overflow-y-auto overscroll-contain pt-1"
              >
                {candidates.map((candidate) => (
                  <Candidate
                    key={candidate.key}
                    candidate={candidate}
                    age={shortAge(now - candidate.activityAt)}
                    error={errorByKey.get(candidate.key)}
                    checked={selectedKeys.has(candidate.key)}
                    disabled={settling}
                    onCheckedChange={(checked) => toggle(candidate.key, checked)}
                  />
                ))}
              </ul>
            </div>
          )}
        </DialogPanel>
        <DialogFooter className="sm:items-center">
          {running === null ? null : (
            <BatchProgress running={running} className="text-sm text-muted-foreground sm:me-auto" />
          )}
          <Button variant="outline" onClick={close}>
            {settling ? "Close" : "Cancel"}
          </Button>
          <Button disabled={selectedCount === 0 || settling || running !== null} onClick={settle}>
            Settle {countThreads(selectedCount)}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function Candidate({
  candidate: { thread, isOpenThread },
  age,
  error,
  checked,
  disabled,
  onCheckedChange,
}: {
  readonly candidate: BulkSettleCandidate;
  readonly age: string;
  readonly error: string | undefined;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    // Rows out of sight are not laid out, since a view can offer thousands of threads.
    <li className="[contain-intrinsic-size:auto_2rem] [content-visibility:auto]">
      <label className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-accent/50 has-data-disabled:cursor-default">
        <Checkbox checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span dir={textDirection(thread.title)} className="truncate">
            {thread.title}
          </span>
          {error === undefined ? null : (
            <span className="text-xs text-destructive-foreground">{error}</span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          {isOpenThread ? <span>Open</span> : null}
          <bdi className="max-w-32 truncate">{thread.project.label}</bdi>
          <span className="w-7 text-end tabular-nums">{age}</span>
        </span>
      </label>
    </li>
  );
}
