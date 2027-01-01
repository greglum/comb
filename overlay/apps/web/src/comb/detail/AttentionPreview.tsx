/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { useAtomValue } from "@effect/atom-react";
import {
  PUSH_HOOKS_APPROVAL_QUESTION,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";

import { ApprovalText } from "../../components/chat/ApprovalText";
import { PushHooksApprovalDetails } from "../../components/chat/PushHooksApprovalDetails";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import {
  useChildThreadInputs,
  useThreadError,
  useThreadShell,
  useThreadStatus,
} from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import type { CombThread } from "../types";

const APPROVAL_LABELS = {
  command: "Command approval",
  "file-change": "File change approval",
  "file-read": "File read approval",
  permission: "App permission approval",
  "mcp-elicitation": "App access approval",
} satisfies Record<ThreadPendingApproval["requestKind"], string>;

/** Brings the whole row into view once its request has loaded and the panel has its full height. */
const showWhole = (node: HTMLElement | null) =>
  node?.closest("[data-attention-preview]")?.scrollIntoView({ block: "nearest" });

const previewId = (thread: CombThread) => `attention-preview-${encodeURIComponent(thread.key)}`;

/** Guest messages and steps outside the app have no question or approval to show. */
const canPreview = ({ attentionReason }: CombThread) =>
  attentionReason === "approval" || attentionReason === "question";

/** The row's disclosure button. A row with nothing to preview keeps its width, so labels line up. */
export function AttentionPreviewToggle({
  thread,
  open,
  onOpenChange,
}: {
  readonly thread: CombThread;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  if (!canPreview(thread)) return <span className="w-7 shrink-0 sm:w-6" />;
  const what = thread.attentionReason === "approval" ? "approval" : "question";
  return (
    <SharedTooltipTrigger
      label={open ? `Hide ${what}` : `Show ${what}`}
      side="left"
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={`Preview ${what}: ${thread.title}`}
          aria-expanded={open}
          aria-controls={open ? previewId(thread) : undefined}
          onClick={() => onOpenChange(!open)}
        />
      }
    >
      <ChevronDownIcon aria-hidden className={cn(open && "rotate-180")} />
    </SharedTooltipTrigger>
  );
}

/** Mounted only while open: mounting the body is what subscribes to the thread's detail. */
export function AttentionPreviewPanel({
  thread,
  onOpen,
}: {
  readonly thread: CombThread;
  readonly onOpen: (thread: CombThread) => void;
}) {
  if (!canPreview(thread)) return null;
  return (
    <div
      id={previewId(thread)}
      role="group"
      aria-label={`Waiting on you: ${thread.title}`}
      className="ms-7 me-2 mb-2 flex min-w-0 flex-col gap-2 rounded-md border border-border bg-background p-2.5 text-xs"
    >
      <PreviewSource thread={thread} />
      <Button size="xs" variant="outline" className="self-start" onClick={() => onOpen(thread)}>
        Open thread to respond
      </Button>
    </div>
  );
}

/** A thread can wait only through a subagent, whose own detail then holds the request. */
function PreviewSource({ thread }: { readonly thread: CombThread }) {
  const shell = useThreadShell(thread.ref);
  const children = useChildThreadInputs(thread.ref);
  const asksItself = shell?.hasPendingApprovals === true || shell?.hasPendingUserInput === true;
  const child = asksItself ? undefined : children[0];
  const source: ScopedThreadRef =
    child === undefined ? thread.ref : { environmentId: child.environmentId, threadId: child.id };
  return (
    <>
      {child === undefined ? null : (
        <p className="text-muted-foreground wrap-anywhere">
          From <bdi className="text-foreground">{child.title}</bdi>
        </p>
      )}
      <PreviewRequest
        source={source}
        otherThreads={child === undefined ? children.length : children.length - 1}
      />
    </>
  );
}

function PreviewRequest({
  source,
  otherThreads,
}: {
  readonly source: ScopedThreadRef;
  readonly otherThreads: number;
}) {
  const requests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(source));
  const status = useThreadStatus(source);
  const error = useThreadError(source);
  const m = useMessages();
  const approval = requests?.approvals[0];
  const question = approval === undefined ? requests?.userInputs[0] : undefined;
  const request = approval ?? question;

  if (request === undefined) {
    if (error !== null) {
      return (
        <p role="alert" className="text-destructive-foreground wrap-anywhere">
          {threadErrorText(error, m)}
        </p>
      );
    }
    return (
      <p role="status" className="text-muted-foreground">
        {status === "live" || status === "deleted"
          ? "No preview for this request."
          : "Loading request…"}
      </p>
    );
  }

  const more =
    (requests?.approvals.length ?? 0) + (requests?.userInputs.length ?? 0) - 1 + otherThreads;
  return (
    <>
      {approval === undefined ? null : <ApprovalPreview approval={approval} />}
      {question === undefined ? null : <QuestionPreview request={question} />}
      {request.responseCapability === "not_resumable" ? (
        <p className="text-warning-foreground">
          Provider process is gone. Interrupt or restart the run to respond.
        </p>
      ) : null}
      {status === "live" ? null : (
        <p className="text-muted-foreground">
          {error === null
            ? "Saved copy, checking for changes…"
            : "Saved copy. It may be out of date."}
        </p>
      )}
      {more > 0 ? (
        <p className="text-muted-foreground">{more} more waiting in this thread</p>
      ) : null}
    </>
  );
}

function ApprovalPreview({ approval }: { readonly approval: ThreadPendingApproval }) {
  const m = useMessages();
  const label = APPROVAL_LABELS[approval.requestKind];
  return (
    <>
      <p ref={showWhole} className="font-medium text-foreground wrap-anywhere">
        {approval.pushHooks ? m(PUSH_HOOKS_APPROVAL_QUESTION) : label}
        {approval.appName ? (
          <span className="font-normal text-muted-foreground"> · {approval.appName}</span>
        ) : null}
      </p>
      {approval.pushHooks ? (
        <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
      ) : approval.detail ? (
        <div className="min-w-0">
          <ApprovalText text={approval.detail} label={label} />
        </div>
      ) : (
        <p className="text-muted-foreground">The provider sent no details.</p>
      )}
      {approval.reason ? (
        <p dir="auto" className="text-muted-foreground select-text wrap-anywhere">
          {approval.reason}
        </p>
      ) : null}
    </>
  );
}

function QuestionPreview({ request }: { readonly request: ThreadPendingUserInput }) {
  return (
    <div
      ref={showWhole}
      role="region"
      aria-label="Question"
      // Long questions scroll here, which a keyboard can only do from a focused box.
      tabIndex={0}
      className="flex max-h-72 min-w-0 flex-col gap-3 overflow-y-auto rounded-sm outline-none select-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {request.questions.map((question) => (
        <div key={question.id} className="flex min-w-0 flex-col gap-1">
          <p
            dir="auto"
            className="text-sm font-medium whitespace-pre-wrap text-foreground wrap-anywhere"
          >
            {question.question}
          </p>
          {question.options.length === 0 ? null : (
            <>
              <p className="text-muted-foreground">
                {question.multiSelect ? "Choices, pick any:" : "Choices:"}
              </p>
              <ul className="flex list-disc flex-col gap-0.5 ps-4">
                {question.options.map((option) => (
                  <li key={option.value ?? option.label} dir="auto" className="wrap-anywhere">
                    <span className="text-foreground">{option.label}</span>
                    {option.description === option.label ? null : (
                      <span className="text-muted-foreground"> · {option.description}</span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
