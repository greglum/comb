/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon, ArrowLeftIcon } from "lucide-react";
import {
  type FocusEvent,
  type KeyboardEvent,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { cn } from "../../lib/utils";
import { isEditableFocused } from "../../lib/editableFocus";
import { FleetHistoryFilters } from "./FleetHistoryFilters";
import { FamilyTimeline } from "./FamilyTimeline";
import { FleetBreakdown } from "./FleetBreakdown";
import { GROUP_PAGE } from "./fleetOverview";
import { projectHubCapacities } from "./fleetMapCapacity";
import { stateLabelOf } from "../cuts";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import type { CombData } from "../host";
import { FleetHistoryDetails, labels } from "./FleetHistoryDetails";
import { useHistory } from "../rpc/history";
import type { CombThread } from "../types";
import { FleetDates, stamp, type DateRange } from "./FleetDates";
import {
  singleFilter,
  withFilter,
  historyResults,
  PAGE_SIZE,
  type HistoryFilters,
} from "./fleetHistoryModel";
import { useFleetHistoryModel } from "./useFleetHistoryModel";
import { FleetMapCanvas } from "./FleetMapCanvas";
import { MapScopes } from "./FleetMapHud";
import type { FleetMapCanvasHandle, CapacityOf, ClusterMode, Camera } from "./fleetMapTypes";
import { setFleetMapView, useFleetMapView } from "./fleetMapView";

interface Props {
  readonly capacityOf: CapacityOf;
  readonly data: CombData;
  readonly onOpen: (thread: CombThread) => void;
}
export function FleetHistory({ data, onOpen, capacityOf }: Props) {
  const history = useHistory(data);
  return (
    <HistoryExplorer
      availableAccounts={data.availableAccounts}
      providers={data.providers}
      capacityOf={capacityOf}
      {...history}
      now={data.now}
      onOpen={onOpen}
    />
  );
}

const noop = () => {};
/** Where the page that holds `key` starts. The first page when it is not listed. */
const pageOf = (rows: readonly CombThread[], key: string) => {
  const at = Math.max(
    0,
    rows.findIndex((t) => t.key === key),
  );
  return at - (at % PAGE_SIZE);
};
export interface Position {
  filters: HistoryFilters;
  query: string;
  range: DateRange | null;
  family: string | null;
  offset: number;
  selected: string | null;
  mode: ClusterMode;
  compare: boolean;
  detail: boolean;
  timeline: boolean;
  /** What a narrow History shows. A wide one has room for all of it. The timeline is a map here. */
  pane: "list" | "details" | "map";
  camera: Camera | null;
  /** The control that led to the next level, which gets the focus again on the way back. */
  origin: string | null;
}
export const emptyPosition: Position = {
  filters: {},
  query: "",
  range: null,
  family: null,
  offset: 0,
  selected: null,
  mode: "accounts",
  compare: false,
  detail: false,
  timeline: false,
  pane: "list",
  camera: null,
  origin: null,
};

/** Narrow, the panes share one cell. Those out of sight keep their size, scroll and camera. */
const bodyCell = (shown: boolean) =>
  cn("col-start-1 row-start-6", !shown && "invisible @[720px]/history:visible");

/** The attribute that names what can get the focus back. Row keys hold characters CSS would read. */
const SPOT = "data-history-spot";
const spotIn = (root: HTMLElement, name: string) =>
  [...root.querySelectorAll<HTMLElement>(`[${SPOT}]`)].find(
    (element) => element.getAttribute(SPOT) === name,
  );
/** The map is a list box inside its spot. */
const focusSpot = (root: HTMLElement, name: string) => {
  const spot = spotIn(root, name);
  const target = name === "map" ? spot?.querySelector<HTMLElement>("[role=listbox]") : spot;
  target?.focus({ preventScroll: target.tabIndex < 0 });
  return target != null && document.activeElement === target;
};

export function HistoryExplorer({
  threads,
  availableAccounts,
  providers,
  capacityOf = () => null,
  now,
  loading,
  failed,
  connected,
  refresh,
  onOpen,
}: {
  readonly threads: readonly CombThread[];
  readonly capacityOf?: CapacityOf;
  readonly availableAccounts?: CombData["availableAccounts"];
  readonly providers?: CombData["providers"] | undefined;
  readonly now: number;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly connected: number;
  readonly refresh: () => void;
  readonly onOpen: Props["onOpen"];
}) {
  const { clusterMode, historyPosition, historyTrail } = useFleetMapView();
  const [position, setPosition] = useState<Position>(
    historyPosition ?? { ...emptyPosition, mode: clusterMode },
  );
  const [trail, setTrail] = useState<readonly Position[]>(historyTrail ?? []);
  const [revision, remount] = useState(0);
  const camera = useRef<Camera | null>(position.camera);
  const { range, query, filters, family, selected, mode, compare, detail, timeline } = position;
  const search = useRef<HTMLInputElement>(null);
  const canvas = useRef<FleetMapCanvasHandle>(null);
  const section = useRef<HTMLElement>(null);
  /** The spot that gets the focus once the level it is on is drawn. */
  const focusNext = useRef<string | null>(null);
  /** What had the focus in here last, until the user takes it elsewhere. */
  const lastFocused = useRef<HTMLElement | null>(null);
  const model = useFleetHistoryModel(threads, availableAccounts, now, position);
  const { index, results, aggregate } = model;
  const { text, matches, facets, histogram, groups, prior, previous, compared } = results;
  const { pageSize, total, start, groupRows, batch, scene } = model.page;
  // Out of the JSX, which React Compiler caches together with the selection and the callbacks.
  const hubCapacities = projectHubCapacities(scene.nodes, capacityOf);
  const visibleIds = new Set(scene.byId.keys());
  const dates = batch.page.map((t) => labels.format(t.activityAt));
  const incomplete = !previous
    ? null
    : loading || failed
      ? "Some history is not loaded, so counts may be too low"
      : previous[1] < index.min
        ? `No history before ${stamp(index.min)}`
        : previous[0] < index.min
          ? `History starts ${stamp(index.min)}, so the previous period is incomplete`
          : null;
  const unready = loading
    ? "Loading history…"
    : failed
      ? "Some history unavailable"
      : connected === 0
        ? "No connected environments"
        : threads.length === 0
          ? "No threads yet"
          : null;
  const unit = aggregate ? mode : "threads";
  const picked = selected ? index.byKey.get(selected) : null;
  const shown = position.pane === "details" && (aggregate || !picked) ? "list" : position.pane;
  const save = () => ({ ...position, camera: camera.current });
  const leave = () =>
    setFleetMapView({ historyPosition: save(), historyTrail: trail, clusterMode: mode });
  const leaveLatest = useEffectEvent(leave);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the level outside React when another tab or a queue thread takes the place of History
  useEffect(() => () => leaveLatest(), []);
  const keepFocus = () => {
    const root = section.current;
    if (root === null) return;
    const wanted = focusNext.current;
    // The rows follow the search a render later.
    if (wanted !== null && text !== query) return;
    focusNext.current = null;
    const focused = document.activeElement;
    const last = lastFocused.current;
    const lost =
      last !== null &&
      (focused === null || focused === document.body || focused === last) &&
      (!last.isConnected ||
        last.matches(":disabled") ||
        !last.checkVisibility({ visibilityProperty: true }));
    if (wanted === null && !lost) return;
    lastFocused.current = null;
    if (wanted !== null && focusSpot(root, wanted)) return;
    // One out of sight takes no focus, so this ends at the pane that is up.
    if (!["list", "details", "map", "timeline"].some((name) => focusSpot(root, name)))
      root.focus({ preventScroll: true });
  };
  // Before paint, since the app sends a lost focus to the queue on the next frame.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the DOM focus, which a new level, the last page or a removed filter takes away
  useLayoutEffect(keepFocus);
  const open = (t: CombThread) => {
    if (!t.archived) onOpen(t);
  };
  const reset = (patch: Partial<Position>) => {
    camera.current = null;
    canvas.current?.fit();
    setPosition((v) => ({
      ...v,
      offset: 0,
      selected: null,
      camera: null,
      detail: false,
      ...patch,
    }));
  };
  const enter = (patch: Partial<Position>) => {
    canvas.current?.rest();
    const origin = document.activeElement?.closest(`[${SPOT}]`)?.getAttribute(SPOT) ?? null;
    setTrail([...trail, { ...save(), origin }]);
    focusNext.current = origin === "map" ? "map" : "list";
    reset({ compare: false, timeline: false, ...patch });
    remount(revision + 1);
  };
  const back = () => {
    const prior = trail.at(-1);
    if (!prior) return;
    // First, or the map that goes away would report its own camera over this one.
    canvas.current?.rest();
    camera.current = prior.camera;
    focusNext.current = prior.origin ?? "list";
    setPosition(prior);
    setTrail(trail.slice(0, -1));
    remount(revision + 1);
  };
  const drill = (d: "account" | "provider" | "project", key: string, earlier = false) => {
    const context = !earlier && !facets.get(d)?.get(key)?.count;
    enter({
      filters: context ? singleFilter(d, key) : withFilter(filters, d, key),
      range: context ? null : earlier ? previous : range,
      ...(context ? { query: "", family: null } : {}),
      mode: d === "account" ? "projects" : "accounts",
      detail: d === "project" || mode === "projects",
    });
  };
  const pick = (t: CombThread) => {
    // The timeline's pick can be anywhere on the map, or on another page of it.
    if (timeline) camera.current = null;
    setPosition((v) => ({
      ...v,
      selected: t.key,
      // Not from the map, where a second click may still open the thread.
      pane: v.pane === "map" && !timeline ? "map" : "details",
      // The timeline covers every page, so the list and the map follow the pick.
      ...(timeline ? { offset: pageOf(matches, t.key) } : {}),
    }));
    canvas.current?.focusNode("thread:" + t.key, true);
  };
  /** Names the level by what narrows it and what it lists. */
  const level = family
    ? `Family › ${index.byKey.get(family)?.title ?? "Unavailable"}`
    : [
        ...(["provider", "account", "project"] as const).flatMap((d) => {
          const keys = filters[d]?.any ?? [];
          return keys.length
            ? [keys.map((key) => facets.get(d)?.get(key)?.label ?? key).join(", ")]
            : [];
        }),
        aggregate ? (mode === "accounts" ? "Accounts" : "Projects") : "Threads",
        ...(compare ? ["Compared"] : []),
      ].join(" › ");
  /** The timeline takes the place of the map, which starts again from the saved camera. */
  const showMap = (timeline: boolean) => setPosition({ ...save(), pane: "map", timeline });
  const clearSelection = () => {
    focusNext.current = selected === null ? null : `thread:${selected}`;
    setPosition((v) => ({ ...v, selected: null }));
  };
  const onFocus = ({ currentTarget, target }: FocusEvent<HTMLElement>) => {
    // A menu reports its focus here too, though it is drawn elsewhere.
    lastFocused.current = currentTarget.contains(target) ? (target as HTMLElement) : null;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const { key, target, currentTarget } = event;
    if (!(target instanceof Element) || !currentTarget.contains(target)) return;
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (key === "/" && !isEditableFocused(target)) {
      search.current?.focus();
      search.current?.select();
    } else if (key === "Escape") {
      // One step a press. With none left it still stays here, or it would clear the queue's filter.
      if (event.repeat) return event.preventDefault();
      if (target === search.current && query !== "") reset({ query: "", detail });
      else if (selected !== null) clearSelection();
      else if (query !== "") reset({ query: "", detail });
      else back();
    } else return;
    event.preventDefault();
  };
  const [periodStart, periodEnd] = compared;
  const canCompare = periodStart > index.min && periodStart <= periodEnd;
  return (
    <section
      ref={section}
      data-comb-panel=""
      data-comb-own-search=""
      aria-label="Fleet history"
      tabIndex={-1}
      onFocus={onFocus}
      // React leaves this out for an element it removes, which is how a lost focus is told apart.
      // One that a new width hides does come here, and the app's own recovery is next.
      onBlur={({ target, relatedTarget }) => {
        if (relatedTarget === null && !target.checkVisibility({ visibilityProperty: true }))
          keepFocus();
        else lastFocused.current = null;
      }}
      onKeyDown={onKeyDown}
      className="@container/history flex min-h-0 min-w-0 flex-1 outline-none"
    >
      {/* The DOM has the narrow order, with the map last. A wide one draws the map over the dates,
          the side panel beside both, and reading-flow has Tab follow that. */}
      <div className="relative grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[repeat(5,auto)_minmax(0,1fr)] @[720px]/history:flex @[720px]/history:flex-col @[720px]/history:pe-80 @[720px]/history:[reading-flow:flex-visual]">
        <div className="row-start-1 flex flex-wrap items-center justify-between gap-x-5 gap-y-1 px-3 py-2">
          <MapScopes
            scope="history"
            onScope={(scope) => {
              leave();
              setFleetMapView({ scope });
            }}
          />
          {family ? (
            <ToggleGroup
              variant="default"
              size="sm"
              aria-label="Family view"
              className="hidden @[720px]/history:flex"
              value={[timeline ? "timeline" : "map"]}
              onValueChange={([v]) => {
                if (v) showMap(v === "timeline");
              }}
            >
              <Toggle value="map">Map</Toggle>
              <Toggle value="timeline">Timeline</Toggle>
            </ToggleGroup>
          ) : (
            <ToggleGroup
              aria-label="Group history by"
              variant="default"
              size="sm"
              value={[mode]}
              onValueChange={([next]) => {
                if (next === "accounts" || next === "projects") {
                  reset({ mode: next });
                }
              }}
            >
              <Toggle value="accounts">Accounts</Toggle>
              <Toggle value="projects">Projects</Toggle>
            </ToggleGroup>
          )}
          <ToggleGroup
            aria-label="History view"
            variant="default"
            size="sm"
            className="@[720px]/history:hidden"
            value={[shown !== "map" ? "list" : timeline ? "timeline" : "map"]}
            onValueChange={([v]) => {
              if (v === "list") setPosition({ ...position, pane: "list" });
              else if (v) showMap(v === "timeline");
            }}
          >
            <Toggle value="list">List</Toggle>
            <Toggle value="map">Map</Toggle>
            {family ? <Toggle value="timeline">Timeline</Toggle> : null}
          </ToggleGroup>
        </div>
        {trail.length ? (
          <div className="row-start-2 flex items-center gap-2 px-3 pb-1 text-xs text-muted-foreground">
            <Button size="xs" variant="ghost" onClick={back}>
              <ArrowLeftIcon />
              Back
            </Button>
            <span className="truncate">{level}</span>
          </div>
        ) : null}
        {/* The timeline covers every date, but the list a narrow History has beside it does not. */}
        {timeline && shown === "map" ? null : (
          <div
            className={cn(
              "row-start-3 px-4 pb-3 @[720px]/history:order-last",
              timeline && "@[720px]/history:hidden",
            )}
          >
            <FleetDates
              histogram={histogram}
              min={index.min}
              max={index.max}
              range={range}
              onChange={(r) => reset({ range: r, compare: false, detail })}
            >
              {!family && (canCompare || compare) ? (
                <Button
                  data-history-spot="compare"
                  variant={compare ? "secondary" : "ghost-muted"}
                  size="xs"
                  aria-pressed={compare}
                  title="Compare with the preceding period of equal length"
                  onClick={() => {
                    if (compare) back();
                    else enter({ range: [periodStart, periodEnd], compare: true });
                  }}
                >
                  Compare
                </Button>
              ) : null}
            </FleetDates>
          </div>
        )}
        <aside className="contents w-80 flex-col border-l border-border/50 @[720px]/history:absolute @[720px]/history:inset-y-0 @[720px]/history:right-0 @[720px]/history:flex">
          <div className="row-start-4 flex max-h-28 flex-wrap items-center gap-1 overflow-y-auto px-2 pt-2 @[720px]/history:max-h-[42%]">
            <div className="min-w-32 flex-1">
              <Input
                ref={search}
                size="sm"
                type="search"
                aria-label="Search history"
                placeholder="Search history…"
                value={query}
                onChange={(e) => reset({ query: e.target.value, detail })}
              />
            </div>
            <FleetHistoryFilters
              facets={facets}
              providers={providers}
              filters={filters}
              range={range}
              onChange={(filters) => reset({ filters, detail })}
              onRange={(range) => reset({ range, compare: false, detail })}
            />
          </div>
          <div className="row-start-5 flex items-center gap-1 border-b border-border/50 px-3 py-1 text-xs text-muted-foreground">
            <span role="status" className="me-auto tabular-nums">
              {unready ??
                (aggregate
                  ? (total > GROUP_PAGE
                      ? `${start + 1}–${start + groupRows.length} of ${total.toLocaleString()} ${mode} · `
                      : "") +
                    matches.length.toLocaleString() +
                    " threads"
                  : matches.length
                    ? `${start + 1}–${start + batch.page.length} of ${matches.length.toLocaleString()}`
                    : "No matches")}
            </span>
            {!aggregate || total > GROUP_PAGE ? (
              <>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`Previous ${unit}`}
                  disabled={!start}
                  onClick={() => {
                    reset({ offset: start - pageSize, detail: !aggregate });
                  }}
                >
                  <ChevronLeftIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`Next ${unit}`}
                  disabled={start + pageSize >= total}
                  onClick={() => {
                    reset({ offset: start + pageSize, detail: !aggregate });
                  }}
                >
                  <ChevronRightIcon />
                </Button>
              </>
            ) : null}
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label="Refresh history"
              onClick={refresh}
              disabled={loading}
            >
              <RefreshCwIcon />
            </Button>
          </div>
          {aggregate ? (
            <FleetBreakdown
              key={start}
              className={bodyCell(shown === "list")}
              rows={groupRows}
              groups={groups}
              prior={prior}
              period={previous}
              incomplete={incomplete}
              capacityOf={capacityOf}
              onDrill={(key, earlier) =>
                drill(mode === "accounts" ? "account" : "project", key, earlier)
              }
            />
          ) : (
            <>
              {picked ? (
                <FleetHistoryDetails
                  thread={picked}
                  parent={picked.parentKey ? index.byKey.get(picked.parentKey) : undefined}
                  accounts={index.accounts}
                  now={now}
                  className={bodyCell(shown === "details")}
                  onPick={pick}
                  onOpen={open}
                  onBack={() => {
                    focusNext.current = `thread:${picked.key}`;
                    setPosition((v) => ({ ...v, pane: "list" }));
                  }}
                  onFamily={
                    family
                      ? undefined
                      : () => {
                          const root = index.family.get(picked.key) ?? picked.key;
                          const members = historyResults(index, null, {}, "", root).matches;
                          enter({
                            family: root,
                            filters: {},
                            range: null,
                            query: "",
                            selected: picked.key,
                            offset: pageOf(members, picked.key),
                            pane: "list",
                          });
                        }
                  }
                />
              ) : null}
              <div
                key={start}
                data-history-spot="list"
                role="group"
                aria-label="Threads"
                tabIndex={-1}
                className={cn(
                  "min-h-0 flex-1 overflow-y-auto px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  bodyCell(shown === "list"),
                )}
              >
                {batch.page.map((t, i) => (
                  <button
                    type="button"
                    key={t.key}
                    data-history-spot={`thread:${t.key}`}
                    aria-pressed={selected === t.key}
                    className="group block w-full rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent aria-pressed:bg-accent"
                    onClick={() => pick(t)}
                  >
                    <span className="block truncate text-sm">{t.title}</span>
                    <span className="block truncate text-muted-foreground group-hover:text-accent-foreground group-aria-pressed:text-accent-foreground">
                      {t.archived ? "Archived" : stateLabelOf(t)} ·{" "}
                      {t.isSubagent ? "Subagent · " : null}
                      {t.account.label} · {dates[i]}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </aside>
        {timeline ? (
          <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", bodyCell(shown === "map"))}>
            <FamilyTimeline
              threads={matches}
              accounts={index.accounts}
              selected={selected}
              now={now}
              onPick={pick}
            />
          </div>
        ) : (
          <div
            data-history-spot="map"
            className={cn(
              "relative min-h-0 min-w-0 flex-1 overflow-hidden",
              bodyCell(shown === "map"),
            )}
          >
            {scene.nodes.length ? (
              <>
                <FleetMapCanvas
                  key={revision}
                  ref={canvas}
                  hubCapacities={hubCapacities}
                  scene={scene}
                  visibleIds={visibleIds}
                  selectedId={selected ? "thread:" + selected : null}
                  searchMatchIds={null}
                  insets={{ top: 12, right: 12, bottom: 38, left: 12 }}
                  initialCamera={position.camera}
                  initialMode={position.camera ? "manual" : "fit"}
                  onCameraSettled={(c, m) => {
                    camera.current = m === "manual" ? c : null;
                  }}
                  onHudMetrics={noop}
                  onSelectNode={(node) => {
                    if (node.thread) pick(node.thread);
                    else if (node.kind !== "thread") drill(node.kind, node.key);
                  }}
                  onClearSelection={() => setPosition((v) => ({ ...v, selected: null }))}
                  onOpenThread={open}
                  onFocusSearch={() => search.current?.focus()}
                />
                {picked && !aggregate ? (
                  <div className="absolute inset-x-3 top-2 flex items-center gap-2 rounded-lg border border-border/50 bg-background/95 py-1 ps-3 pe-1 text-xs @[720px]/history:hidden">
                    <span className="min-w-0 flex-1 truncate">{picked.title}</span>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => {
                        focusNext.current = "details";
                        setPosition((v) => ({ ...v, pane: "details" }));
                      }}
                    >
                      Details
                    </Button>
                  </div>
                ) : null}
                <div className="absolute bottom-2 left-3 flex items-center gap-2 text-xs text-muted-foreground">
                  <Button variant="ghost" size="xs" onClick={() => canvas.current?.fit()}>
                    Fit
                  </Button>
                  {aggregate ? (
                    <>
                      <Button
                        data-history-spot="show-threads"
                        variant="ghost-muted"
                        size="xs"
                        onClick={() => enter({ detail: true, pane: "list" })}
                      >
                        Show threads
                      </Button>
                      {scene.clusters.length < groups.size ? (
                        <span>
                          {`${scene.clusters.length} of ${groups.size.toLocaleString()} ${mode} on the map`}
                        </span>
                      ) : null}
                    </>
                  ) : batch.contextKeys.size ? (
                    `+ ${batch.contextKeys.size} parents for context`
                  ) : null}
                </div>
              </>
            ) : (
              <div className="grid h-full place-items-center text-sm text-muted-foreground">
                {unready ??
                  (matches.length
                    ? `These ${mode} have threads only in the previous period`
                    : "No matching threads")}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
