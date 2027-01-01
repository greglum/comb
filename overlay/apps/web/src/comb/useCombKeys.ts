import { useEffect, useEffectEvent, type RefObject } from "react";

import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../components/chat/composerFocusRedirect";
import { isEditableFocused } from "../lib/editableFocus";
import type { CombData } from "./host";
import {
  cursorIndex,
  moveInOutline,
  OUTLINE_KEYS,
  type OutlineRow,
  type ThreadRow,
} from "./outline/rows";
import type { CombSpot, CombThread } from "./types";
import type { CombActions } from "./useCombActions";

export type CombPane = "outline" | "detail";

/** Elements that keep every key they get. */
const KEEPS_KEYS =
  "[role=menu], [role=dialog], [role=alertdialog], [role=combobox], [data-comb-chat]";
/** Elements that keep Enter and Space. */
const PRESSABLE =
  "button, a[href], summary, [role=button], [role=tab], [role=switch], [role=checkbox], [role=radio]";
/** Vim-style row keys, which move like the arrows. */
const VIM_KEYS: Readonly<Record<string, (typeof OUTLINE_KEYS)[number]>> = {
  j: "ArrowDown",
  k: "ArrowUp",
};
/** Keys that act on one thread, which Pulse rows already offer as their own buttons. */
const THREAD_KEYS = new Set(["e", "s", "p", "u", "o"]);

/** The browser scrolls only what is around the focus, and the chat scrolls inside it. */
function scrollChat(pane: Element, key: string) {
  const box = pane.querySelector(".messages-timeline-scroll");
  if (box === null) return;
  const { clientHeight: page, scrollHeight: all } = box;
  const top = { ArrowUp: -40, ArrowDown: 40, PageUp: -page, PageDown: page, Home: -all, End: all }[
    key
  ];
  if (top !== undefined) box.scrollBy({ top });
}

export interface CombKeysOptions {
  readonly root: RefObject<HTMLDivElement | null>;
  readonly data: CombData;
  /** What the keys move through and where they stand. */
  readonly outline: {
    readonly rows: ReadonlyArray<OutlineRow>;
    readonly cursor: string | null;
    readonly setCursor: (key: string) => void;
    readonly lastSeen: { readonly thread: string | null; readonly index: number };
    /** Opens a closed group or closes an open one. */
    readonly flip: (groupKey: string) => void;
    /** Keeps search results in place once the keys go through them. */
    readonly lockOrder?: (() => void) | undefined;
  };
  readonly layout: {
    readonly focused: boolean;
    readonly narrow: boolean;
    readonly narrowPulse: boolean;
    readonly leavePulse: () => void;
  };
  readonly nav: {
    /** Where the router is going, which can be ahead of what is drawn. */
    readonly current: () => { readonly cut: string; readonly spot: CombSpot };
    readonly openThread: (key: string | null) => void;
    /** Goes into a row on Enter, with Find where a search found it. Moving past one never does. */
    readonly enterRow: (row: ThreadRow) => void;
    readonly closeThread: () => void;
    readonly toggleFocus: () => void;
    readonly focusPane: (pane: CombPane) => void;
    readonly hasPane: (pane: CombPane) => boolean;
    readonly clearState: () => void;
    readonly search: () => void;
    readonly openDisplayMenu: () => void;
    /** Flips the outline between its urgency and project groupings. */
    readonly toggleView?: (() => void) | undefined;
    /** Puts the keys in the composer of the Comb home. */
    readonly focusNewThread: () => void;
  };
  readonly act: {
    readonly actions: CombActions;
    /**
     * Starts a new thread for where the user is. `outlineOwnsFocus` says the keys are on the
     * outline; elsewhere its row is only where they last were.
     */
    readonly composeFromContext: (outlineOwnsFocus: boolean) => void;
    readonly settle: (thread: CombThread) => void;
    readonly snooze: (thread: CombThread) => void;
  };
}

/** Comb's keyboard: window keys that reach it while nothing in it keeps them. */
export function useCombKeys({ root, data, outline, layout, nav, act }: CombKeysOptions) {
  const { rows, cursor, setCursor, lastSeen, flip, lockOrder } = outline;
  const { focused, narrow, narrowPulse, leavePulse } = layout;
  const { current, openThread, closeThread, toggleFocus, focusPane, hasPane, clearState } = nav;

  /** What a plain key was pressed on, or null when it is not Comb's to take. */
  const targetOf = (event: KeyboardEvent): Element | null => {
    if (event.defaultPrevented || event.isComposing) return null;
    if (event.metaKey || event.ctrlKey || event.altKey) return null;
    const { target } = event;
    if (!(target instanceof Element) || isEditableFocused(target)) return null;
    if (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null) return null;
    if (target === document.body) return target;
    return root.current?.contains(target) && target.closest(KEEPS_KEYS) === null ? target : null;
  };

  const onPageKey = useEffectEvent((event: KeyboardEvent) => {
    const target = targetOf(event);
    if (target === null) return;
    if (event.key === "/") {
      // The map and History have a search of their own, and on a narrow page the queue's would
      // close them. Their handler only hears keys from inside, so one pressed beside them is sent in.
      if (target.closest("[data-comb-own-search]") !== null) return;
      event.preventDefault();
      const panel = narrowPulse ? root.current?.querySelector("[data-comb-own-search]") : null;
      if (panel) {
        panel.dispatchEvent(
          new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }),
        );
        return;
      }
      nav.search();
      return;
    }
    // Keep digits from reaching a pending chat question while the queue or Pulse owns focus.
    if (/^[1-9]$/u.test(event.key)) {
      event.stopPropagation();
    }
  });

  /** Goes back one step: focus, thread, status. False when there is none left. */
  const stepBack = (): boolean => {
    const here = current();
    if (focused) toggleFocus();
    else if (here.spot.thread !== null) closeThread();
    else if (narrow && narrowPulse) {
      leavePulse();
      focusPane("outline");
    } else if (here.spot.state !== null) clearState();
    else return false;
    return true;
  };

  /** Goes into the thread the keys are on, without leaving Comb. `picked` says it was with Enter. */
  const enter = (picked: boolean) => {
    const row = rows[cursorIndex(rows, cursor, current().spot.thread)];
    if (picked && row?.kind === "thread") return nav.enterRow(row);
    if (row?.kind === "thread") openThread(row.thread.key);
    focusPane("detail");
  };

  const moveRow = (event: KeyboardEvent, key: (typeof OUTLINE_KEYS)[number]) => {
    const here = current().spot.thread;
    // In focus mode only the thread is in sight, so the keys go from thread to thread.
    const isReachable = (row: OutlineRow) => !focused || row.kind === "thread";
    const reachable = rows.filter(isReachable);
    const move = moveInOutline(
      key,
      reachable,
      cursorIndex(reachable, cursor, here),
      lastSeen.thread === here && lastSeen.index >= 0
        ? rows.slice(0, lastSeen.index).filter(isReachable).length
        : null,
    );
    if (move === null) return;
    event.preventDefault();
    if (move.to === "flip") return flip(move.group);
    if (move.to === "detail") return enter(false);
    lockOrder?.();
    setCursor(move.row.key);
    if (move.row.kind === "thread" && !narrow) openThread(move.row.thread.key);
    // Asking for an outline that is not on its way would take the focus much later.
    if (hasPane("outline")) focusPane("outline");
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const target = targetOf(event);
    if (target === null || (!data.ready && rows.length === 0)) return;
    const pressing = event.key === "Enter" || event.key === " ";
    if (pressing && target.closest(PRESSABLE) !== null) return;
    if (event.key === "Escape") {
      if (stepBack()) event.preventDefault();
      return;
    }

    const lower = event.key.toLowerCase();
    const vimKey = event.shiftKey ? undefined : VIM_KEYS[lower];
    const moveKey = vimKey ?? OUTLINE_KEYS.find((key) => key === event.key);
    // The map scrolls with these and notifications have rows of their own, so neither must ever
    // open whatever thread the outline stands on.
    if (
      (moveKey !== undefined || event.key === "Enter") &&
      target.closest("[data-comb-panel]") !== null
    ) {
      return;
    }
    const inPulse = layout.narrowPulse || target.closest("[data-comb-pulse]") !== null;
    // Pulse rows act on their own threads; queue keys for one thread would hit another.
    if (inPulse) {
      if (THREAD_KEYS.has(lower)) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        focusPane("outline");
        return;
      }
    }

    const detail = focused || inPulse ? null : target.closest('[data-comb-column="detail"]');
    if (detail !== null && detail === target) {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        if (narrow) closeThread();
        else focusPane("outline");
        return;
      }
      if (moveKey !== undefined && vimKey !== undefined) event.preventDefault();
      scrollChat(detail, moveKey ?? event.key);
    }
    if (moveKey !== undefined) {
      if (detail !== null) return;
      if (focused && (moveKey === "ArrowLeft" || moveKey === "ArrowRight")) return;
      moveRow(event, moveKey);
      return;
    }

    if (event.repeat) return;
    if (lower === "n") {
      event.preventDefault();
      if (event.shiftKey) {
        act.actions.openProjectPicker();
        return;
      }
      // A press on a blank part of the Comb home focuses the pane around it.
      const onHome = inPulse || target.matches('[data-comb-column="detail"]');
      if (onHome && current().spot.thread === null) {
        nav.focusNewThread();
        return;
      }
      act.composeFromContext(
        !focused &&
          !layout.narrowPulse &&
          (target === document.body
            ? hasPane("outline")
            : target.closest('[data-comb-column="outline"]') !== null),
      );
      return;
    }
    if (lower === "g" && !event.shiftKey) {
      event.preventDefault();
      nav.openDisplayMenu();
      return;
    }
    if (lower === "v" && !event.shiftKey) {
      event.preventDefault();
      nav.toggleView?.();
      return;
    }
    const row = rows[cursorIndex(rows, cursor, current().spot.thread)];
    // Enter and Space in Pulse never fold an outline group the user is not looking at.
    if (row?.kind === "group" && detail === null && !focused && !inPulse) {
      if (!pressing) return;
      event.preventDefault();
      flip(row.key);
      return;
    }
    if (event.key === " ") {
      event.preventDefault();
      toggleFocus();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      enter(detail === null && !focused && !inPulse);
      return;
    }
    const key = row?.kind === "thread" ? row.thread.key : current().spot.thread;
    const on = data.threads.find((each) => each.key === key);
    if (on === undefined) return;
    const { actions } = act;
    const run = {
      e: act.settle,
      s: act.snooze,
      p: actions.togglePinned,
      u: on.unread ? actions.markRead : actions.markUnread,
      o: actions.open,
    }[lower];
    if (run === undefined) return;
    event.preventDefault();
    run(on);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keys, which reach Comb while nothing in it has focus; search and digit guards go first, before an open chat takes them
  useEffect(() => {
    const first = (event: KeyboardEvent) => onPageKey(event);
    const then = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", first, { capture: true });
    window.addEventListener("keydown", then);
    return () => {
      window.removeEventListener("keydown", first, { capture: true });
      window.removeEventListener("keydown", then);
    };
  }, []);
}
