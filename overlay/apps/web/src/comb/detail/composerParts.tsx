/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ArrowUpIcon, LayersPlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { isMacPlatform } from "../../lib/utils";
import type { LaunchTargetResolution } from "../launch/resolveLaunchTarget";

export interface ComposerSendButtonsProps {
  readonly disabled: boolean;
  /** Whether there is also a button to start the thread without opening it. */
  readonly showBackground: boolean;
  readonly onSend: (background: boolean) => void;
}

/** Starts the thread and opens it, or starts it in the background. */
export function ComposerSendButtons({
  disabled,
  showBackground,
  onSend,
}: ComposerSendButtonsProps) {
  const backgroundKeys = isMacPlatform(navigator.platform) ? "⌘Enter" : "Ctrl+Enter";
  return (
    <div className="flex shrink-0 items-center gap-1">
      {!showBackground ? null : (
        <SharedTooltipTrigger
          label={`Start in the background (${backgroundKeys})`}
          side="top"
          render={
            <Button
              size="icon-sm-pill"
              variant="ghost-muted"
              aria-label="Start in the background"
              disabled={disabled}
              onClick={() => onSend(true)}
            />
          }
        >
          <LayersPlusIcon aria-hidden />
        </SharedTooltipTrigger>
      )}
      <SharedTooltipTrigger
        label={`Send (Enter) · Background (${backgroundKeys})`}
        side="top"
        render={
          <Button
            size="icon-sm-pill"
            variant={disabled ? "secondary" : "default"}
            aria-label="Start thread"
            disabled={disabled}
            onClick={() => onSend(false)}
          />
        }
      >
        <ArrowUpIcon aria-hidden />
      </SharedTooltipTrigger>
    </div>
  );
}

export interface NewThreadNotice {
  readonly text: string;
  readonly busy: boolean;
  readonly resolution: LaunchTargetResolution;
  /** Whether a suggestion took the place of typed text, which `restoreDraft` brings back. */
  readonly replaced: boolean;
  readonly restoreDraft: () => void;
  /** The thread of a launch that may or may not have gone through. */
  readonly uncertainThreadKey: string | null;
  readonly onOpenUncertainThread: (threadKey: string) => void;
  readonly onDismissUncertain: () => void;
}

function Notice({
  children,
  actions,
}: {
  readonly children: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex min-w-0 items-center justify-between gap-2 px-1 py-1 text-xs text-(--comb-capacity-ink)"
    >
      <span className="min-w-0">{children}</span>
      {actions === undefined ? null : (
        <span className="flex shrink-0 items-center gap-1">{actions}</span>
      )}
    </div>
  );
}

/** What stands in the way of a launch, or can be taken back. */
export function NewThreadNotices({
  newThread,
  focusComposer,
}: {
  readonly newThread: NewThreadNotice;
  readonly focusComposer: () => void;
}) {
  const { resolution, uncertainThreadKey, text } = newThread;
  const blocked = resolution.status === "blocked" ? resolution : null;
  // The project button already asks for one, so an untouched composer need not.
  const workspaceNotice =
    resolution.status === "ready"
      ? resolution.workspaceWarning
      : blocked !== null && (blocked.code !== "no-project" || text.length > 0)
        ? blocked.reason
        : undefined;
  return (
    <>
      {uncertainThreadKey === null ? null : (
        <Notice
          actions={
            <>
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => newThread.onOpenUncertainThread(uncertainThreadKey)}
              >
                Open thread
              </Button>
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => {
                  focusComposer();
                  newThread.onDismissUncertain();
                }}
              >
                Dismiss
              </Button>
            </>
          }
        >
          The last thread may have started
        </Notice>
      )}
      {newThread.replaced ? (
        <Notice
          actions={
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={newThread.busy}
              onClick={() => {
                focusComposer();
                newThread.restoreDraft();
              }}
            >
              Restore draft
            </Button>
          }
        >
          Suggestion replaced your draft
        </Notice>
      ) : null}
      {workspaceNotice === undefined ? null : <Notice>{workspaceNotice}</Notice>}
    </>
  );
}
