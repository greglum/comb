/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ChevronLeftIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";

export interface PaneBack {
  readonly label: string;
  readonly shortLabel?: string;
  readonly onBack: () => void;
}

/** A pane's part of the title bar. The leftmost one leaves room for the window buttons. */
export function PaneHeader({
  leftmost,
  back = null,
  children,
}: {
  leftmost: boolean;
  back?: PaneBack | null;
  children?: ReactNode;
}) {
  const content = (
    <>
      {back === null ? null : (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-label={`Back to ${back.label}`}
          onClick={back.onBack}
        >
          <ChevronLeftIcon aria-hidden />
          <span>{back.shortLabel ?? back.label}</span>
        </Button>
      )}
      {children}
    </>
  );
  if (leftmost) {
    return (
      <WorkspacePageHeader electron={isElectron} className="gap-2 pr-3">
        {content}
      </WorkspacePageHeader>
    );
  }
  return (
    <header
      className={cn(
        "flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 ps-4 pe-3",
        isElectron && "drag-region",
      )}
    >
      {content}
    </header>
  );
}
