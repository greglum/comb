import { useNavigate, useSearch } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useState } from "react";

import { APP_DISPLAY_NAME } from "../branding";
import { SidebarInset } from "../components/ui/sidebar";
import { useClientSettings } from "../hooks/useSettings";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { holdRead } from "./cuts";
import "./comb.css";
import { useCombSearch } from "./search/useCombSearch";
import { CombPanes } from "./CombPanes";
import { combSearch, combSearchFromUrl, combSpotFromSearch } from "./combSearch";
import { useCombSettings } from "./combSettings";
import { useCombData } from "./host";
import type { CombSpot, CombThread } from "./types";
import { useCombActions } from "./useCombActions";

const NONE: ReadonlySet<string> = new Set();

/**
 * The unread threads opened in this list, which keep their place once they are read. Closing the
 * thread ends the round, and the read ones go where they belong.
 */
function useHeldRead(scope: string, threads: ReadonlyArray<CombThread>, open: string | null) {
  const [held, setHeld] = useState({ scope, keys: NONE });
  const kept = held.scope === scope && open !== null ? held.keys : NONE;
  const opens =
    open !== null &&
    !kept.has(open) &&
    threads.some((thread) => thread.key === open && thread.state === "unread");
  const keys = opens ? new Set([...kept, open]) : kept;
  if (held.scope !== scope || keys !== held.keys) setHeld({ scope, keys });
  return { keys, release: () => setHeld({ scope, keys: NONE }) };
}

export function CombPage() {
  const search = useSearch({ from: "/_chat/comb" });
  const navigate = useNavigate();
  const broadcastMode = useClientSettings((settings) => settings.broadcastMode);
  const live = useCombData();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs document.title with the Comb route while keeping the upstream seam at 2 files
  useEffect(() => {
    if (broadcastMode) return;
    const apply = () => {
      const current = document.title;
      if (current === "Comb" || current.startsWith("Comb - ")) return;
      document.title = current.length > 0 ? `Comb - ${current}` : "Comb";
    };
    apply();
    // Setting the title above creates the element when the page had none.
    const titleEl = document.querySelector("title");
    const observer = new MutationObserver(apply);
    if (titleEl !== null) observer.observe(titleEl, { childList: true });
    return () => {
      observer.disconnect();
      const current = document.title;
      if (current === "Comb") document.title = APP_DISPLAY_NAME;
      else if (current.startsWith("Comb - ")) document.title = current.slice("Comb - ".length);
    };
  }, [broadcastMode]);
  const settings = useCombSettings(search.cut ?? null);
  const actions = useCombActions();
  const spot = combSpotFromSearch(search);
  const query = search.q ?? "";
  // Typing stays ahead of regrouping every thread.
  const shownQuery = useDeferredValue(query);
  const { cut } = settings;
  const held = useHeldRead(
    JSON.stringify([cut.id, cut.groupBy[0], cut.filters, spot.state]),
    live.threads,
    spot.thread,
  );
  const threads = holdRead(live.threads, held.keys);
  // Keeping `live` itself when nothing is held lets every pane skip the copy.
  const data = threads === live.threads ? live : { ...live, threads };
  const slice = useCombSearch({ query: shownQuery, cut, state: spot.state, data });

  return (
    <SidebarInset
      {...workspaceAreaProps("comb", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 bg-background" data-comb>
        <CombPanes
          settings={settings}
          slice={slice}
          spot={spot}
          data={data}
          actions={actions}
          query={query}
          // Arrowing through rows would otherwise bury the page Comb was opened from under
          // Back stops. The search is read late, since Undo can call this long after the render.
          onQuery={(text) =>
            void navigate({
              to: "/comb",
              search: (prev) => {
                const here = combSearchFromUrl(prev);
                return combSearch(here.cut ?? cut.id, combSpotFromSearch(here), text);
              },
              replace: true,
            })
          }
          // One navigation for a cut, spot and search change, so none of them clobbers another.
          // Returned, so a caller can wait for the thread before it opens find there.
          onGo={(id: string, next: CombSpot, nextQuery?: string) =>
            navigate({
              to: "/comb",
              search: ({ q }) => combSearch(id, next, nextQuery ?? q ?? ""),
              replace: true,
            })
          }
          onMarkAllRead={() => {
            // Search results reach past the view, so nothing acts on all of them at once.
            if (slice.search !== undefined) return;
            held.release();
            actions.markAllRead(slice.threads.filter((thread) => thread.unread));
          }}
        />
      </div>
    </SidebarInset>
  );
}
