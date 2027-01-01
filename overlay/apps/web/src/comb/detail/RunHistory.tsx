/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { useAtomValue } from "@effect/atom-react";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useState, type ReactNode } from "react";
import { Button } from "../../components/ui/button";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { runsQuery } from "../rpc/history";
import type { CombThread } from "../types";
import { completedCompactions, contextFullness, runMetrics } from "./runMetrics";

interface Props {
  readonly thread: CombThread;
  readonly accounts: ReadonlyMap<string, string>;
}

// Adding `turnItems` or `messages` here would make the server return only a recent window.
const COMPLETE_FIELDS = ["runs", "attempts", "providerThreads", "providerTurns"] as const;
const WINDOWED_FIELDS = ["turnItems"] as const;
const focusOnMount = (node: HTMLElement | null) => node?.focus({ preventScroll: true });
const notRequested = Atom.make(AsyncResult.initial());

export function RunHistory(props: Props) {
  const [show, setShow] = useState(false);
  return (
    <>
      <Button size="xs" variant="ghost-muted" aria-expanded={show} onClick={() => setShow(!show)}>
        Run details {show ? "−" : "+"}
      </Button>
      {show ? <Inspector {...props} /> : null}
    </>
  );
}

function Inspector({ thread, accounts }: Props) {
  const { threadId, environmentId } = thread.ref;
  const [checkCompactions, setCheckCompactions] = useState(false);
  const result = useAtomValue(
    runsQuery({ environmentId, input: { threadId, fields: COMPLETE_FIELDS } }),
  );
  const recent = useAtomValue(
    checkCompactions
      ? runsQuery({ environmentId, input: { threadId, fields: WINDOWED_FIELDS } })
      : notRequested,
  );
  if (result._tag !== "Success")
    return (
      <p>
        {result._tag === "Failure" && !result.waiting ? "Run details unavailable" : "Loading runs…"}
      </p>
    );
  const metrics = runMetrics(result.value);
  if (!metrics.runs) return <p>No recorded runs</p>;
  const context = contextFullness(
    result.value,
    recent._tag === "Success" ? recent.value.turnItems : undefined,
  );
  const unfinished = metrics.started - metrics.finished;
  return (
    <>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 py-1 tabular-nums">
        <Row label="Runs">
          {metrics.runs}
          {metrics.started < metrics.runs ? ` · ${metrics.runs - metrics.started} not started` : ""}
          {unfinished ? ` · ${unfinished} unfinished` : ""}
        </Row>
        {metrics.finished ? (
          <Row label="Run time">
            {formatDuration(metrics.totalMs)}
            {metrics.finished > 1 ? ` · longest ${formatDuration(metrics.longestMs)}` : ""}
          </Row>
        ) : null}
        {/* The server does not write these reasons today, so a zero would be misleading. */}
        {metrics.retries ? <Row label="Recorded retries">{metrics.retries}</Row> : null}
        {metrics.recoveries ? <Row label="Recorded recoveries">{metrics.recoveries}</Row> : null}
        <Row label="Continuations">{metrics.continuations}</Row>
        <Row label="Switches">
          {metrics.modelSwitches} model · {metrics.accountSwitches} account
        </Row>
        <Row label="Last reported context">
          {context === null
            ? "Not reported"
            : context.usedPercentage === null
              ? `${formatContextWindowTokens(context.usedTokens, undefined)} tokens`
              : `${Math.round(context.usedPercentage)}% of ${formatContextWindowTokens(context.maxTokens ?? null, undefined)}`}
        </Row>
        <Row label="Compactions">
          {!checkCompactions ? (
            <button
              type="button"
              className="hover:underline"
              onClick={() => setCheckCompactions(true)}
            >
              Check recent
            </button>
          ) : (
            <span
              role="status"
              tabIndex={-1}
              // It takes the place of the pressed button.
              ref={focusOnMount}
              className="outline-none"
            >
              {recent._tag === "Success"
                ? `${completedCompactions(recent.value.turnItems) || "None"} in recent history · older ones not counted`
                : recent._tag === "Failure" && !recent.waiting
                  ? "Unavailable"
                  : "Checking…"}
            </span>
          )}
        </Row>
      </dl>
      <ol className="max-h-36 overflow-y-auto" aria-label="Model and account history">
        {metrics.changes.map((run) => (
          <li key={run.id} className="py-1 wrap-anywhere">
            {DateTime.toDateUtc(run.startedAt ?? run.requestedAt).toLocaleDateString()} ·{" "}
            {accounts.get(environmentId + ":" + run.providerInstanceId) ?? run.providerInstanceId}
            <div className="text-foreground">{run.modelSelection.model}</div>
          </li>
        ))}
      </ol>
    </>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className="text-right text-foreground wrap-anywhere">{children}</dd>
    </>
  );
}
