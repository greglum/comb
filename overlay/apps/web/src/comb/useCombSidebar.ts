import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";

import { useSidebar } from "../components/ui/sidebar";
import { isMacPlatform } from "../lib/utils";

const COMB_RESTORE_SIDEBAR_STORAGE_KEY = "t3comb:restore-sidebar";

/**
 * Whether leaving Comb opens the sidebar in this window. Session storage is this window's own and
 * outlives a reload and the new sidebar that phone width mounts. Local storage is shared by all
 * windows, so it counts only for a window without an answer of its own, as after a quit in Comb.
 */
function restoresSidebar(): boolean {
  const own = sessionStorage.getItem(COMB_RESTORE_SIDEBAR_STORAGE_KEY);
  return own === null
    ? localStorage.getItem(COMB_RESTORE_SIDEBAR_STORAGE_KEY) !== null
    : own === "1";
}

const keepRestoresSidebar = (restores: boolean) =>
  sessionStorage.setItem(COMB_RESTORE_SIDEBAR_STORAGE_KEY, restores ? "1" : "0");

export const isCombPath = (pathname: string) => /^\/comb\/?$/.test(pathname);

/** The shortcut that opens and closes Comb from anywhere, as this platform writes it. */
export const combShortcutLabel = () => (isMacPlatform(navigator.platform) ? "⇧⌘U" : "Ctrl+Shift+U");

export function isCombShortcut(event: KeyboardEvent): boolean {
  const hasModifier = isMacPlatform(navigator.platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  return hasModifier && event.shiftKey && !event.altKey && event.key.toLowerCase() === "u";
}

/**
 * Hides the app sidebar while Comb is open and brings it back after. The app remembers a hidden
 * sidebar, so the wish to restore it is stored too: a reload or a quit in Comb skips cleanup.
 */
export function useCombSidebar(): void {
  const sidebar = useSidebar();
  const inComb = useLocation({ select: ({ pathname }) => isCombPath(pathname) });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the address, which changes without this component
  useEffect(() => {
    if (!inComb) {
      // Also while the window is phone-sized, so widening it later finds the sidebar back.
      const restore = restoresSidebar();
      keepRestoresSidebar(false);
      if (!restore) return;
      localStorage.removeItem(COMB_RESTORE_SIDEBAR_STORAGE_KEY);
      sidebar.setOpen(true);
      return;
    }
    const closes = !sidebar.isMobile && sidebar.open;
    keepRestoresSidebar(closes || restoresSidebar());
    if (!closes) return;
    localStorage.setItem(COMB_RESTORE_SIDEBAR_STORAGE_KEY, "1");
    // A collapsing sidebar hands its focus to its toggle button, where Comb's keys do nothing.
    const focus = document.activeElement;
    if (focus instanceof HTMLElement && focus.closest('[data-slot="sidebar"]')) focus.blur();
    sidebar.setOpen(false);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per visit, so the sidebar can still be opened by hand in Comb
  }, [inComb]);
}
