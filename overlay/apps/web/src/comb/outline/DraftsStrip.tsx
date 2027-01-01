/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { ChevronRightIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import {
  draftTerminalLabel,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "../../components/sidebar/SidebarDraftBlock";
import { Button } from "../../components/ui/button";
import {
  useComposerDraftStore,
  type ComposerThreadDraftState,
  type DraftId,
} from "../../composerDraftStore";
import { discardComposerDraft } from "../../lib/discardComposerDraft";
import { composerDraftPreview } from "../../lib/terminalContext";
import { cn } from "../../lib/utils";
import { markdownProseDirection } from "../../textDirection";
import { NO_PROJECT_LABEL } from "../labels";

const SHOWN_AT_FIRST = 3;
const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function attachmentLabel(composer: ComposerThreadDraftState): string | null {
  const count =
    // `images` fills from the persisted list after a reload, so the two overlap.
    Math.max(composer.images.length, composer.persistedAttachments.length) +
    composer.files.length +
    composer.terminalContexts.length +
    composer.previewAnnotations.length +
    composer.reviewComments.length;
  if (count === 0) return null;
  return count === 1 ? "1 attachment" : `${count} attachments`;
}

/** The unsent drafts, newest first, folded into one line. Stands above the tree, not in it. */
export function DraftsStrip({
  projectsByKey,
}: {
  /** By `${environmentId}:${projectId}`, as in `CombData`. */
  projectsByKey: ReadonlyMap<string, EnvironmentProject>;
}) {
  const m = useMessages();
  const navigate = useNavigate();
  const listId = useId();
  const summary = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [showsAll, setShowsAll] = useState(false);
  const terminalLabels = useDraftTerminalLabels();
  // No draft is open while Comb is, so none has to hold still.
  const { draftIds } = useSidebarDrafts(null, null, terminalLabels);
  const sessions = useComposerDraftStore(
    useShallow((store) => draftIds.map((draftId) => store.draftThreadsByThreadKey[draftId])),
  );
  const composers = useComposerDraftStore(
    useShallow((store) => draftIds.map((draftId) => store.draftsByThreadKey[draftId])),
  );

  const drafts = draftIds.flatMap((draftId, index) => {
    const session = sessions[index];
    if (session === undefined) return [];
    const composer = composers[index];
    const project = projectsByKey.get(`${session.environmentId}:${session.projectId}`) ?? null;
    const title =
      (composer && (composerDraftPreview(composer, m) || attachmentLabel(composer))) ||
      draftTerminalLabel(session, terminalLabels) ||
      "Unsent draft";
    return [{ draftId, project, projectLabel: project?.title ?? NO_PROJECT_LABEL, title }];
  });
  const newest = drafts[0];
  if (newest === undefined) return null;
  const shown = showsAll ? drafts : drafts.slice(0, SHOWN_AT_FIRST);

  const discard = (draftId: DraftId) => {
    // The button goes away with its row, and would leave the keys with nothing to act on.
    if (drafts.length > 1) summary.current?.focus({ preventScroll: true });
    discardComposerDraft(draftId);
  };

  return (
    <section aria-label="Drafts" className="shrink-0 px-1.5 text-sidebar-foreground">
      <button
        ref={summary}
        type="button"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-start text-xs hover:bg-sidebar-row-hover/60",
          FOCUS_RING,
        )}
      >
        <SquarePenIcon aria-hidden className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
        <span className="shrink-0 font-medium">Drafts</span>
        <span className="shrink-0 rounded-sm bg-sidebar-row-hover px-1 text-2xs text-sidebar-muted-foreground tabular-nums">
          {drafts.length}
        </span>
        <span
          className="min-w-0 flex-1 truncate text-sidebar-muted-foreground"
          dir={open ? undefined : markdownProseDirection(newest.title)}
        >
          {open ? null : newest.title}
        </span>
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-sidebar-muted-foreground",
            open ? "rotate-90" : "rtl:rotate-180",
          )}
        />
      </button>
      {open ? (
        <div id={listId} className="pb-1">
          <ul className={cn(showsAll && "max-h-56 overflow-y-auto")}>
            {shown.map(({ draftId, project, projectLabel, title }) => (
              <li
                key={draftId}
                className="group/draft relative flex h-7 items-center rounded-md hover:bg-sidebar-row-hover/60"
              >
                <button
                  type="button"
                  onClick={() => void navigate({ to: "/draft/$draftId", params: { draftId } })}
                  className={cn(
                    "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md ps-1.5 pe-8 text-start text-xs",
                    FOCUS_RING,
                  )}
                >
                  {project ? (
                    <ProjectFavicon project={project} className="size-3.5 shrink-0" />
                  ) : null}
                  <span className="max-w-24 shrink-0 truncate text-sidebar-muted-foreground">
                    {projectLabel}
                  </span>
                  <span className="min-w-0 flex-1 truncate" dir={markdownProseDirection(title)}>
                    {title}
                  </span>
                </button>
                <span className="absolute end-1.5 flex opacity-0 group-focus-within/draft:opacity-100 group-hover/draft:opacity-100 pointer-coarse:opacity-100">
                  <Button
                    variant="ghost-muted"
                    size="icon-micro"
                    aria-label={`Discard draft: ${title}`}
                    onClick={() => discard(draftId)}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </span>
              </li>
            ))}
          </ul>
          {drafts.length > SHOWN_AT_FIRST ? (
            <button
              type="button"
              aria-expanded={showsAll}
              onClick={() => setShowsAll(!showsAll)}
              className={cn(
                "h-7 w-full cursor-pointer rounded-md px-1.5 text-start text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover/60 hover:text-sidebar-foreground",
                FOCUS_RING,
              )}
            >
              {showsAll ? "Show fewer" : `Show all ${drafts.length}`}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
