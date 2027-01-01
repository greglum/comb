/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import { useNavigateToMainApp } from "../components/sidebar/mainAppLocation";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../components/chat/composerFocusRedirect";
import { Kbd } from "../components/ui/kbd";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../components/ui/sidebar";
import { CombIcon } from "./CombIcon";
import { useCombCounts } from "./host";
import { STATE_LABELS } from "./labels";
import { StateMark } from "./marks";
import { useCombNotificationsObserver } from "./useCombNotifications";
import { isCombPath, isCombShortcut, combShortcutLabel, useCombSidebar } from "./useCombSidebar";

/** The phone sidebar is a layer too, but opening Comb closes it. */
const OPEN_LAYER = `:is(${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR}):not([data-slot="sidebar"])`;

/** The way into Comb from every page, with what waits there. */
export function CombSidebarEntry() {
  const navigate = useNavigate();
  const router = useRouter();
  const leave = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  useCombSidebar();
  // Here and not on the Comb page, so events are recorded on every route.
  useCombNotificationsObserver();
  const counts = useCombCounts();
  const open = useEffectEvent(() => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/comb" });
  });
  const toggle = useEffectEvent(() => {
    if (isCombPath(router.latestLocation.pathname)) void leave();
    else open();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for Comb's window-wide shortcut
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented || !isCombShortcut(event)) return;
      if (document.querySelector(OPEN_LAYER) !== null) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const shown = (["needsYou", "failed", "unread", "working"] as const).filter(
    (state) => counts[state] > 0,
  );
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={() => open()}>
          <CombIcon />
          <span>Comb</span>
          <span className="ml-auto flex items-center gap-2 text-2xs tabular-nums text-muted-foreground">
            {shown.length === 0 ? <Kbd>{combShortcutLabel()}</Kbd> : null}
            {shown.map((state) => (
              <span key={state} className="flex items-center gap-1">
                <StateMark state={state} />
                {counts[state]}
                <span className="sr-only">{STATE_LABELS[state]}</span>
              </span>
            ))}
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
