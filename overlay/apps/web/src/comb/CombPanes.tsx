/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { useEffect, useRef, useState, type FocusEvent } from "react";

import { useNavigateToMainApp } from "../components/sidebar/mainAppLocation";
import { toastManager } from "../components/ui/toast";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { nextQuickGroupBy } from "./cuts";
import { narrowToState, parseQuery, queriedStates } from "./query";
import { useFleetMapTab } from "./detail/fleetMapView";
import { CombOverview } from "./detail/CombOverview";
import { useCombFindActivation } from "./search/useCombFindActivation";
import { HOME_CUT_ID, OUTLINE_WIDTH, type CombSettings } from "./combSettings";
import { DetailPane } from "./detail/DetailPane";
import type { CombData } from "./host";
import {
  accountProjectTarget,
  resolveNewThreadTarget,
  type ComposeTriggerSource,
  type ResolvedComposeTarget,
} from "./newThreadTarget";
import type { OutlineMenuAnchor } from "./outline/OutlineContextMenus";
import {
  cursorIndex,
  findRowKeyForThread,
  rowAfter,
  threadAfter,
  type GroupRow,
  type OutlineRow,
  type ThreadRow,
} from "./outline/rows";
import {
  groupSource,
  CombOutlineOverlays,
  CombOutlinePane,
  UndoNotice,
  type OutlineMenu,
  type ProjectPicker,
} from "./outline/CombOutlinePane";
import { StatusCounts } from "./outline/StatusCounts";
import { guardActionsWhileBatchBusy, useBulkSettle } from "./outline/useBulkSettle";
import { useOutlineExpansion } from "./outline/useOutlineExpansion";
import { ColumnResizer } from "./panes/ColumnResizer";
import type {
  LiveState,
  PulseState,
  CombDimension,
  CombSlice,
  CombSpot,
  CombState,
  CombThread,
} from "./types";
import { useCombKeys, type CombPane } from "./useCombKeys";
import { type CombActions, useThreadCommands } from "./useCombActions";
import { useGithubInbox } from "./useGithubInbox";
import { useGithubProfile } from "./useGithubProfile";
import { withFocusTransition } from "./withFocusTransition";

/** Below this the window shows the outline or the thread, not both. */
const NARROW_WIDTH = 640;
/** Minimum usable width reserved for the right pane in split view. */
const MIN_DETAIL_WIDTH = 360;

/** What a thread that has the window to itself still says about the others. */
const ALERTS = ["needsYou", "failed"] as const;

export interface CombPanesProps {
  readonly settings: CombSettings;
  readonly slice: CombSlice;
  readonly spot: CombSpot;
  readonly data: CombData;
  readonly actions: CombActions;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  /** Omitting `nextQuery` keeps the search; a string replaces it in the same navigation. */
  readonly onGo: (cut: string, spot: CombSpot, nextQuery?: string) => Promise<void> | void;
  readonly onMarkAllRead: () => void;
}

export function CombPanes({
  settings,
  slice,
  spot,
  data,
  actions,
  query,
  onQuery,
  onGo,
  onMarkAllRead,
}: CombPanesProps) {
  const { cut } = settings;
  const leave = useNavigateToMainApp();
  const root = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const openKeyRef = useRef<string | null>(spot.thread);
  const [containerWidth, setContainerWidth] = useState<number | null>(null);
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const [wantsFocus, setWantsFocus] = useState(false);
  const [narrowPulse, setNarrowPulse] = useState(false);
  const [clicked, setClicked] = useState<string | null>(null);
  const arriving = useRef<CombPane | "search" | null>(null);
  /** Set until the composer of the Comb home is drawn, once the open thread has closed. */
  const composerWanted = useRef(false);
  const homeComposer = useRef<HTMLTextAreaElement | null>(null);
  /** Closes the chat beside the map, which hides the composer. Null without one. */
  const closeMapChat = useRef<(() => void) | null>(null);

  const narrow = containerWidth !== null && containerWidth < NARROW_WIDTH;

  // Groups closed while a search, filter or status narrows the outline are closed for that round only.
  const narrowed = query !== "" || spot.state !== null || cut.filters.length > 0;
  const {
    rows,
    hasCustomExpansion,
    standing,
    cursor,
    setCursor,
    index,
    activeRow,
    lastSeen,
    toggleGroup,
    setAllOpen,
    resetExpansion,
  } = useOutlineExpansion({ settings, slice, spot, query, narrowed });

  const thread = data.threads.find((each) => each.key === spot.thread) ?? null;
  // The last thread of a list can be settled in focus, which leaves nothing to focus on.
  if (wantsFocus && spot.thread === null) setWantsFocus(false);
  const focused = wantsFocus && spot.thread !== null && !narrow;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the latest open thread across a launch, so one that ends late never hijacks navigation
  useEffect(() => {
    openKeyRef.current = spot.thread;
  }, [spot.thread]);

  const finder = useCombFindActivation({ cutId: cut.id, slice, spot, query });
  const { current, activate, cancel, isOnComb } = finder;
  /** Goes nowhere when the router is already on its way there, unless `force` is set. */
  const go = (id: string, next: CombSpot, nextQuery?: string, force = false) => {
    cancel();
    openKeyRef.current = next.thread;
    const here = current();
    const requery = nextQuery !== undefined && nextQuery !== here.query;
    if (
      force ||
      requery ||
      here.cut !== id ||
      here.spot.state !== next.state ||
      here.spot.thread !== next.thread
    ) {
      return onGo(id, next, nextQuery);
    }
  };
  const openThread = (key: string | null, force = false) => {
    if (key !== null) {
      setNarrowPulse(false);
      composerWanted.current = false;
    }
    const here = current();
    return go(here.cut, { ...here.spot, thread: key }, undefined, force);
  };
  const pickRow = (row: ThreadRow) => {
    slice.search?.lockOrder?.();
    setCursor(row.key);
    setClicked(row.thread.key);
    void activate(row.thread, openThread);
  };
  const openFleetThread = (key: string) => {
    setClicked(key);
    // Null for a thread the outline does not show yet; closing it puts the keys on its row.
    setCursor(findRowKeyForThread(rows, key));
    openThread(key);
  };
  /** The composer is gone in the narrow layout's queue too, which has no open thread either. */
  const isStillOnHome = () =>
    isOnComb() &&
    homeComposer.current !== null &&
    closeMapChat.current === null &&
    openKeyRef.current === null &&
    current().spot.thread === null;
  // The mounted element, since a picked thread can be loading or missing while `thread` is null.
  const [overviewNode, setOverviewNode] = useState<HTMLDivElement | null>(null);
  const overviewVisible = overviewNode !== null;
  const homeTab = useFleetMapTab();
  // Both are held here, since Home unmounts under an open thread and would come back without them.
  const githubInbox = useGithubInbox(data, overviewVisible);
  const githubProfile = useGithubProfile(data, overviewVisible && homeTab === "overview");

  const advanceFrom = useStableCallback(
    (
      key: string,
      from: number,
      before: ReadonlyArray<OutlineRow>,
      /** `standing` when the command began, if the keys were on the row then. */
      stoodAs: string | null,
    ) => {
      const isOpen = current().spot.thread === key;
      if (isOpen) openThread(threadAfter(from, before, rows));
      // The row is where the keys stand once no thread is open. They may have left it since.
      if (
        isOpen ||
        (standing !== null && (standing === stoodAs || standing === before[from]?.key))
      ) {
        setCursor(rowAfter(from, before, rows));
      }
    },
  );
  const { isThreadBusy, runCommand } = useThreadCommands(data.threads);
  const outline = { rows, cursor, setCursor, current, openThread };
  const bulkSettle = useBulkSettle({ data, slice, ...outline, isThreadBusy });
  const guardedActions = guardActionsWhileBatchBusy(actions, bulkSettle.isBusy);
  /** Runs a command on a thread. One that takes it `away` moves the keys on to the next. */
  const act = async (
    each: CombThread,
    command: () => Promise<boolean>,
    { away, at = activeRow }: { readonly away: boolean; readonly at?: string | null },
  ) => {
    if (isThreadBusy(each.key) || bulkSettle.isBusy(each.key)) return;
    // One thread can stand in several groups, and the next one is the next in this group.
    const own = rows.findIndex(
      (row) => row.kind === "thread" && row.key === at && row.thread.key === each.key,
    );
    const from = own >= 0 ? own : cursorIndex(rows, null, each.key);
    const stoodAs = rows[from]?.key === activeRow ? standing : null;
    await runCommand(each, command, away ? () => advanceFrom(each.key, from, rows, stoodAs) : null);
  };
  const settle = (each: CombThread, at: string | null = activeRow) =>
    void act(each, () => actions.toggleSettled(each), { away: each.state !== "settled", at });
  const snooze = (each: CombThread) =>
    void act(each, () => actions.toggleSnoozed(each), { away: each.state !== "snoozed" });
  const snoozeUntil = (each: CombThread, until: string, at: string | null) =>
    void act(each, () => actions.snoozeUntil(each, until), { away: true, at });
  const wake = (each: CombThread) => void act(each, () => actions.wake(each), { away: false });
  /** A typed `state:` takes over from a picked status, which is let go in the same step. */
  const requery = (text: string) => {
    cancel();
    const here = current();
    const typedState = parseQuery(text).tokens.has("state");
    if (typedState && here.spot.state !== null) {
      go(here.cut, { ...here.spot, state: null }, text);
    } else {
      onQuery(text);
    }
  };

  const boxOf = (pane: CombPane) =>
    root.current?.querySelector<HTMLElement>(`[data-comb-column="${pane}"]`) ?? null;
  /** Focuses a pane now, or once it is drawn, which the router and a transition do later. */
  const focusPane = (pane: CombPane) => {
    const box = boxOf(pane);
    arriving.current = box === null ? pane : null;
    // An empty or loading outline has no tree, and its pane takes the keys instead.
    const tree = pane === "outline" ? box?.querySelector<HTMLElement>("[role=tree]") : null;
    (tree ?? box)?.focus({ preventScroll: true });
  };
  const enterRow = (row: ThreadRow) => {
    if (finder.isStale(row.thread)) return;
    pickRow(row);
    focusPane("detail");
  };
  const focusSearch = () => {
    searchRef.current?.focus();
    searchRef.current?.select();
  };
  const attachComposer = (node: HTMLTextAreaElement | null) => {
    homeComposer.current = node;
    if (node === null || !composerWanted.current) return;
    composerWanted.current = false;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  };
  const focusComposer = () => {
    closeMapChat.current?.();
    if (homeComposer.current === null) composerWanted.current = true;
    else homeComposer.current.focus();
  };
  const arrive = (node: HTMLElement | null) => {
    if (node === null || arriving.current === null) return;
    if (arriving.current === "search") {
      // The detail pane can be drawn again before the outline brings the field.
      if (searchRef.current === null) return;
      arriving.current = null;
      focusSearch();
    } else focusPane(arriving.current);
  };
  const toggleFocus = () => {
    if (spot.thread === null || narrow) return;
    const next = !focused;
    // The app sends the focus of a removed element to the composer, which would take every key.
    if (next && document.activeElement?.closest("[data-comb-chat]") == null) focusPane("detail");
    withFocusTransition(() => setWantsFocus(next));
    if (!next) focusPane("outline");
  };
  /** Before the open thread closes, so the keys stay on its row, or on the heading that hides it. */
  const standOnOpenThread = () => {
    const row = rows[cursorIndex(rows, cursor, current().spot.thread)];
    if (row !== undefined) setCursor(row.key);
  };
  const closeThread = () => {
    if (focused) return toggleFocus();
    if (narrow && spot.thread === null && narrowPulse) {
      setNarrowPulse(false);
      focusPane("outline");
      return;
    }
    standOnOpenThread();
    openThread(null);
    // The narrow layout draws the outline once the thread is gone, and until then has none.
    focusPane("outline");
  };
  const goHome = () => {
    composerWanted.current = false;
    standOnOpenThread();
    if (focused) withFocusTransition(() => setWantsFocus(false));
    if (narrow) {
      openThread(null);
      setNarrowPulse(true);
      return;
    }
    openThread(null);
    focusPane("outline");
  };

  /** A picked status replaces a status filter, which would otherwise hide what it shows. */
  const pickState = (state: LiveState | null, nextQuery?: string) => {
    if (state !== null && cut.filters.some((filter) => filter.dimension === "state")) {
      settings.editCut({
        filters: cut.filters.filter((filter) => filter.dimension !== "state"),
      });
    }
    go(current().cut, { ...current().spot, state }, nextQuery);
  };
  /** Shows the list again, with only these in it. */
  const pickAlert = (state: LiveState | null) => {
    if (focused) toggleFocus();
    go(current().cut, { state, thread: narrow ? null : current().spot.thread });
  };

  const activeKeys = (dimension: CombDimension) =>
    cut.filters.find((filter) => filter.dimension === dimension)?.keys ?? [];
  /** Filters to one value, or lifts that filter when it is the one already applied. */
  const filterDimension = (dimension: CombDimension, key: string) => {
    const keys = activeKeys(dimension);
    const others = cut.filters.filter((filter) => filter.dimension !== dimension);
    if (keys.length === 1 && keys[0] === key) {
      settings.editCut({ filters: others });
      return;
    }
    setNarrowPulse(false);
    settings.editCut({ filters: [...others, { dimension, keys: [key] }] });
    focusPane("outline");
  };

  const isGroupFiltered = ({ group }: GroupRow) => activeKeys(group.dimension).includes(group.key);
  /** Lifts the whole filter when the group is in it, also when others are too. */
  const filterGroup = (row: GroupRow) => {
    const { dimension, key } = row.group;
    setCursor(row.key);
    if (!isGroupFiltered(row)) return filterDimension(dimension, key);
    settings.editCut({ filters: cut.filters.filter((each) => each.dimension !== dimension) });
  };

  const showState = (state: LiveState) => {
    setNarrowPulse(false);
    pickState(state);
    focusPane("outline");
  };

  /** The states the list is narrowed to: the picked one, or else the typed ones. */
  const activeStates: ReadonlySet<CombState> =
    spot.state !== null
      ? new Set([spot.state])
      : (queriedStates(parseQuery(query).tokens.get("state") ?? []) ??
        new Set(activeKeys("state") as ReadonlyArray<CombState>));
  const toggleState = (state: PulseState) => {
    const lift = activeStates.has(state);
    const next = narrowToState(current().query, state, lift);
    if (activeKeys("state").length > 0) {
      settings.editCut({ filters: cut.filters.filter(({ dimension }) => dimension !== "state") });
    }
    go(current().cut, { ...current().spot, state: next.state }, next.query);
    if (lift) return;
    setNarrowPulse(false);
    focusPane("outline");
  };

  /** One navigation clears the search and the status, so neither can undo the other. */
  const clearAllFilters = () => {
    if (cut.filters.length > 0) settings.editCut({ filters: [] });
    go(current().cut, { ...current().spot, state: null }, "");
  };

  const search = () => {
    if (narrow && narrowPulse) setNarrowPulse(false);
    if (boxOf("outline") === null) arriving.current = "search";
    if (narrow && spot.thread !== null) openThread(null);
    if (focused) withFocusTransition(() => setWantsFocus(false));
    focusSearch();
  };

  const drawsOutline = !focused && (!narrow || (spot.thread === null && !narrowPulse));
  const drawsDetail = !narrow || spot.thread !== null || narrowPulse;

  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  // Its button went away with the outline, and must not come back with the menu open.
  if (displayMenuOpen && !drawsOutline) setDisplayMenuOpen(false);

  const { defaultProjectRef } = useHandleNewThread();
  const newThreadButton = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState<ProjectPicker | null>(null);
  // The title bar takes the focus when pressed, so its button goes by the pane that had it before.
  const [outlineActive, setOutlineActive] = useState(true);
  const trackFocus = ({ target }: FocusEvent<HTMLElement>) => {
    if (target.closest('[data-comb-column="detail"]') !== null) setOutlineActive(false);
    else if (target.closest("[role=tree]") !== null) setOutlineActive(true);
  };
  const resolveTarget = (source: ComposeTriggerSource) =>
    resolveNewThreadTarget({ source, data, cut, defaultProjectRef, openThread: thread });
  const toolbarTarget = resolveTarget({
    kind: "contextual",
    outlineOwnsFocus: outlineActive,
    cursorRow: rows[index] ?? null,
    openThread: thread,
  });
  /** Where a picker opens when nothing was pressed: the title bar's button, or its place. */
  const pickerAnchor = (): OutlineMenuAnchor => {
    if (newThreadButton.current !== null) return newThreadButton.current;
    const box = (boxOf("detail") ?? root.current)?.getBoundingClientRect();
    return box === undefined ? null : { x: box.left + 16, y: box.top + 48 };
  };
  const startThread = (
    target: ResolvedComposeTarget,
    trigger: HTMLElement | null = null,
    group: string | null = null,
  ) => {
    switch (target.kind) {
      case "direct":
        void actions.composeTarget(target);
        return;
      case "pick-project-for-account": {
        const { account, projects } = target;
        setPicker({ account, projects, anchor: trigger ?? pickerAnchor(), group, open: true });
        return;
      }
      case "palette":
        if (data.projects.some((each) => each.archivedAt == null)) actions.openProjectPicker();
        else toastManager.add({ type: "warning", title: "Add a project first" });
        return;
      case "unavailable":
        toastManager.add({ type: "warning", title: target.reason });
        return;
    }
  };
  const composeFromContext = (outlineOwnsFocus: boolean) => {
    // As with the other keys, by where the router is going and not by what is drawn.
    const open = current().spot.thread;
    startThread(
      resolveTarget({
        kind: "contextual",
        outlineOwnsFocus,
        cursorRow: rows[cursorIndex(rows, cursor, open)] ?? null,
        openThread: data.threads.find((each) => each.key === open) ?? null,
      }),
    );
  };
  const startInGroup = (row: GroupRow, trigger: HTMLElement | null) => {
    const source = groupSource(row.group);
    if (source !== null) startThread(resolveTarget(source), trigger, row.key);
  };

  const [menu, setMenu] = useState<OutlineMenu | null>(null);
  const menuRow = rows.find((row) => row.kind === "group" && row.key === menu?.row);
  const menuGroup = menu?.kind === "group" && menuRow?.kind === "group" ? menuRow : null;
  const menuThread =
    menu?.kind === "thread"
      ? (data.threads.find((each) => each.key === menu.thread) ?? null)
      : null;
  // What it was for is gone. It must not open by itself when that comes back.
  if (menu?.open && (!drawsOutline || (menuGroup === null && menuThread === null))) {
    setMenu({ ...menu, open: false });
  }
  const setMenuOpen = (open: boolean) => setMenu((last) => last && { ...last, open });
  const openMenu = (row: OutlineRow, anchor: OutlineMenuAnchor) => {
    setCursor(row.key);
    setMenu({
      kind: row.kind,
      row: row.key,
      thread: row.kind === "thread" ? row.thread.key : null,
      anchor,
      open: true,
    });
  };
  const menuSource = menuGroup === null ? null : groupSource(menuGroup.group);
  const menuTarget = menuSource === null ? null : resolveTarget(menuSource);
  const menuNewThreadLabel =
    menuTarget?.kind === "direct" || menuTarget?.kind === "pick-project-for-account"
      ? menuTarget.tooltip.replace(/ \(N\)$/u, "")
      : null;
  const engagedGroup = picker?.open
    ? picker.group
    : menu?.open && menu.kind === "group"
      ? menu.row
      : null;

  const onlyProject = activeKeys("project").length === 1 ? activeKeys("project")[0] : undefined;
  const filteredProject = onlyProject === undefined ? null : data.projectsByKey.get(onlyProject);

  useCombKeys({
    root,
    data,
    outline: {
      rows,
      cursor,
      setCursor,
      lastSeen,
      lockOrder: slice.search?.lockOrder,
      flip: (key) => {
        const row = rows.find((each) => each.key === key);
        if (row?.kind === "group") toggleGroup(row);
      },
    },
    layout: {
      focused,
      narrow,
      narrowPulse: narrow && narrowPulse && spot.thread === null,
      leavePulse: () => setNarrowPulse(false),
    },
    nav: {
      current,
      openThread,
      enterRow,
      closeThread,
      toggleFocus,
      focusPane,
      hasPane: (pane) => boxOf(pane) !== null,
      clearState: () => pickState(null),
      search,
      openDisplayMenu: () => {
        if (boxOf("outline") !== null) setDisplayMenuOpen(true);
      },
      toggleView: () => settings.editCut({ groupBy: [nextQuickGroupBy(cut.groupBy[0])] }),
      focusNewThread: focusComposer,
    },
    act: { actions: guardedActions, composeFromContext, settle, snooze },
  });

  const attach = (node: HTMLDivElement | null) => {
    root.current = node;
    if (node === null) return;
    return observeResize(node, (entries) => {
      const next = entries.at(-1)?.contentRect.width ?? 0;
      if (next > 0) setContainerWidth(next);
      if (next >= NARROW_WIDTH) setNarrowPulse(false);
    });
  };

  const preferredWidth = liveWidth ?? settings.width;
  const maxAllowed =
    containerWidth === null
      ? OUTLINE_WIDTH.max
      : Math.max(OUTLINE_WIDTH.min, containerWidth - MIN_DETAIL_WIDTH);
  const width = Math.min(preferredWidth, maxAllowed);
  const unread = slice.threads.filter((each) => each.unread).length;

  return (
    <div ref={attach} className="flex min-h-0 min-w-0 flex-1" onFocus={trackFocus}>
      {drawsOutline ? (
        <CombOutlinePane
          key="outline"
          paneRef={arrive}
          narrow={narrow}
          width={width}
          settings={settings}
          slice={slice}
          spot={spot}
          data={data}
          query={query}
          unread={unread}
          rows={rows}
          cursorIndex={index}
          engagedGroup={engagedGroup}
          bulkSettle={bulkSettle}
          hasCustomExpansion={hasCustomExpansion}
          displayMenuOpen={displayMenuOpen}
          toolbarTarget={toolbarTarget}
          filteredProject={filteredProject}
          searchRef={searchRef}
          newThreadButtonRef={newThreadButton}
          onPickState={pickState}
          onGoHome={goHome}
          onStartToolbarThread={() => startThread(toolbarTarget)}
          onOpenProjectPicker={() => actions.openProjectPicker()}
          onLeave={() => void leave()}
          onQuery={requery}
          onMarkAllRead={() => bulkSettle.guardMarkAllRead(guardedActions, onMarkAllRead)}
          onClearAllFilters={clearAllFilters}
          onMoveToOutline={() => focusPane("outline")}
          onEnterRow={enterRow}
          onDisplayMenuOpenChange={setDisplayMenuOpen}
          onExpandAll={() => setAllOpen(true)}
          onCollapseAll={() => setAllOpen(false)}
          onResetExpansion={resetExpansion}
          onStartFilteredProject={(project) =>
            startThread(
              resolveTarget({
                kind: "explicit-project",
                projectKey: `${project.environmentId}:${project.id}`,
              }),
            )
          }
          onShowEverywhere={() => {
            if (cut.filters.length > 0) settings.editCut({ filters: [] });
            go(HOME_CUT_ID, { state: null, thread: current().spot.thread }, "");
          }}
          onPickRow={(row, clicks) => {
            if (clicks !== 2) return pickRow(row);
            cancel();
            actions.open(row.thread);
          }}
          onFlipRow={(row) => {
            setCursor(row.key);
            toggleGroup(row);
          }}
          onSettleRow={(row) => settle(row.thread, row.key)}
          onWakeRow={(row) => wake(row.thread)}
          onSnoozeUntilRow={(row, until) => snoozeUntil(row.thread, until, row.key)}
          onNewThreadFromGroup={startInGroup}
          onFilterGroup={filterGroup}
          isGroupFiltered={isGroupFiltered}
          onOpenMenu={openMenu}
        />
      ) : null}
      {drawsOutline && !narrow ? (
        <div key="edge">
          <ColumnResizer
            label="threads"
            width={width}
            bounds={{ min: OUTLINE_WIDTH.min, max: Math.min(OUTLINE_WIDTH.max, maxAllowed) }}
            onLive={setLiveWidth}
            onCommit={settings.setWidth}
            onReset={() => settings.setWidth(OUTLINE_WIDTH.initial)}
          />
        </div>
      ) : null}
      {drawsDetail ? (
        <div
          key="detail"
          ref={arrive}
          data-comb-column="detail"
          role="group"
          aria-label="Thread"
          tabIndex={-1}
          // The ring is drawn on top, since the chat's own background would cover one on the box.
          className={cn(
            "relative flex min-h-0 min-w-0 flex-1 flex-col bg-background outline-none after:pointer-events-none after:absolute after:inset-0 after:z-10 after:ring-ring after:ring-inset",
            // Alone in the window, there is nothing to tell it from.
            drawsOutline && "focus-visible:after:ring-2",
          )}
        >
          <DetailPane
            thread={thread}
            overview={
              thread !== null ? null : (
                <CombOverview
                  ref={setOverviewNode}
                  tab={homeTab}
                  githubInbox={githubInbox}
                  githubProfile={githubProfile}
                  actions={actions}
                  defaultProjectRef={defaultProjectRef}
                  composerRef={attachComposer}
                  isStillOnHome={isStillOnHome}
                  slice={slice}
                  narrowed={narrowed}
                  data={data}
                  activeAccounts={activeKeys("account")}
                  activeProjects={activeKeys("project")}
                  activeStates={activeStates}
                  onToggleState={toggleState}
                  showScopedBanner={!drawsOutline}
                  onOpen={(each) => openFleetThread(each.key)}
                  onOpenThread={openFleetThread}
                  onSettle={(each) =>
                    void act(each, () => actions.toggleSettled(each), { away: false })
                  }
                  onFilterAccount={(accountKey) => filterDimension("account", accountKey)}
                  onFilterProject={(projectKey) => filterDimension("project", projectKey)}
                  onShowNeedsYou={() => showState("needsYou")}
                  onShowBlocked={() => showState("failed")}
                  onClearScope={clearAllFilters}
                  mapActions={{
                    onToggleSnoozed: (each) =>
                      void act(each, () => actions.toggleSnoozed(each), { away: false }),
                    onNewThread: (source, trigger) => startThread(resolveTarget(source), trigger),
                    closeChatRef: closeMapChat,
                  }}
                />
              )
            }
            picked={spot.thread}
            clicked={clicked}
            data={data}
            actions={guardedActions}
            alerts={
              drawsOutline ? null : (
                <StatusCounts
                  counts={slice.counts}
                  states={ALERTS}
                  picked={null}
                  onPick={pickAlert}
                />
              )
            }
            leftmost={narrow || focused}
            back={
              narrow && spot.thread === null
                ? { label: "the queue", shortLabel: "Queue", onBack: () => setNarrowPulse(false) }
                : { label: "Comb home", shortLabel: "Home", onBack: goHome }
            }
            focused={focused}
            onFocus={narrow ? null : toggleFocus}
            onSettle={settle}
            onSnooze={snooze}
            onOpenThread={openThread}
          />
          {/* Focus and narrow views have no outline, but E settles there too. */}
          {drawsOutline ? null : <UndoNotice />}
        </div>
      ) : null}
      <CombOutlineOverlays
        menu={menu}
        menuThread={menuThread}
        menuGroup={menuGroup}
        menuNewThreadLabel={menuNewThreadLabel}
        picker={picker}
        bulkSettle={bulkSettle}
        actions={guardedActions}
        hasCustomExpansion={hasCustomExpansion}
        onMenuOpenChange={setMenuOpen}
        onPickerOpenChange={(open) => setPicker((last) => last && { ...last, open })}
        onSettle={settle}
        onWake={wake}
        onSnoozeUntil={snoozeUntil}
        onNewThreadInThreadProject={(each) =>
          startThread(resolveTarget({ kind: "explicit-thread", thread: each }))
        }
        onNewThreadFromGroup={(row) => startInGroup(row, null)}
        isGroupFiltered={isGroupFiltered}
        onFilterGroup={filterGroup}
        onToggleGroup={toggleGroup}
        onExpandAll={() => setAllOpen(true)}
        onCollapseAll={() => setAllOpen(false)}
        onResetExpansion={resetExpansion}
        onSelectAccountProject={(project) => {
          if (picker !== null) startThread(accountProjectTarget(picker.account, project));
        }}
      />
    </div>
  );
}
