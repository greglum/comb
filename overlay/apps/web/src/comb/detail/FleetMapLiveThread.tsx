/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { RenderErrorBoundary } from "../../components/RenderErrorBoundary";
import { Button } from "../../components/ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
// Never lazy: React can delay committing a suspended tree, and the composer's editor destroys
// itself unless it is committed right after its first render.
import WorkflowThreadPane from "../../components/workflows/WorkflowThreadPane";
import type { CombThread } from "../types";

/** The picked thread's own chat, composer included. One that cannot be drawn takes nothing else with it. */
export function FleetMapLiveThread({
  thread,
  onOpenFull,
}: {
  readonly thread: CombThread;
  readonly onOpenFull: (thread: CombThread) => void;
}) {
  return (
    <RenderErrorBoundary
      resetKeys={[thread.key]}
      fallback={
        <Empty size="compact">
          <EmptyHeader role="alert">
            <EmptyTitle>This thread could not be shown here</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={() => onOpenFull(thread)}>
              Open full thread
            </Button>
          </EmptyContent>
        </Empty>
      }
    >
      {/* Takes the focus from a click on a blank part, so letters typed after it stay out of Comb. */}
      <div
        data-comb-chat
        tabIndex={-1}
        className="flex min-h-0 min-w-0 flex-1 flex-col outline-none select-text"
      >
        <WorkflowThreadPane
          key={thread.key}
          viaEnvironmentId={thread.ref.environmentId}
          threadRef={thread.ref}
        />
      </div>
    </RenderErrorBoundary>
  );
}
