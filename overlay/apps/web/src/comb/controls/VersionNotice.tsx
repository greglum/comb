/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { XIcon } from "lucide-react";
import { useState } from "react";

import { APP_VERSION } from "../../branding";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useRunningAppVersion } from "../../state/desktopUpdate";
import { outlineFocusTarget } from "../outline/outlineFocusTarget";

// Outlives the page, which goes away whenever Comb closes.
let dismissedVersion: string | null = null;

/**
 * Says when the app has moved on from the version this frontend was built from. It names `status`,
 * which prints the safe next command: a plain `sync` could undo a deliberate rollback.
 */
export function VersionNotice() {
  const current = useRunningAppVersion();
  const [dismissed, setDismissed] = useState(() => dismissedVersion);
  if (current === APP_VERSION || current === dismissed) return null;
  const versions = `Running T3 Code ${current}; Comb was built for ${APP_VERSION}.`;
  return (
    // On the whole row, so that hovering the text and focusing Dismiss both show the versions.
    <SharedTooltipTrigger
      label={versions}
      render={
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 ps-2.5 text-xs text-sidebar-muted-foreground"
        />
      }
    >
      <p className="min-w-0 flex-1">
        T3 version changed. Run <code className="font-mono whitespace-nowrap">bin/comb status</code>
        .
      </p>
      <span className="sr-only">{versions}</span>
      <Button
        variant="ghost-muted"
        size="icon-micro"
        aria-label="Dismiss"
        onClick={() => {
          dismissedVersion = current;
          // This button goes away with the notice, and the focus must not go with it.
          outlineFocusTarget()?.focus({ preventScroll: true });
          setDismissed(current);
        }}
      >
        <XIcon aria-hidden />
      </Button>
    </SharedTooltipTrigger>
  );
}
