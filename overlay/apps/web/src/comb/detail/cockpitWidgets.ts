/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";

export interface WidgetAvailability {
  readonly inbox: boolean;
  readonly shipping: boolean;
}

interface WidgetShape {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly defaultVisible: boolean;
  readonly available: (context: WidgetAvailability) => boolean;
}

const WIDGETS = [
  {
    id: "accounts",
    label: "Accounts",
    description: "Usage and available capacity",
    defaultVisible: true,
    available: () => true,
  },
  {
    id: "projects",
    label: "Projects",
    description: "Active work by project",
    defaultVisible: true,
    available: () => true,
  },
  {
    id: "github-shipping",
    label: "GitHub shipping",
    description: "Contributions, merges and badges",
    defaultVisible: true,
    available: ({ shipping }) => shipping,
  },
  {
    id: "github-inbox",
    label: "GitHub inbox",
    description: "Unread GitHub notifications",
    defaultVisible: true,
    available: ({ inbox }) => inbox,
  },
] as const satisfies ReadonlyArray<WidgetShape>;

export type CockpitWidgetId = (typeof WIDGETS)[number]["id"];

export interface CockpitWidgetDefinition extends WidgetShape {
  readonly id: CockpitWidgetId;
}

export const COCKPIT_WIDGETS: ReadonlyArray<CockpitWidgetDefinition> = WIDGETS;

/** Only what differs from the registry, so a new widget starts from its own default. */
export interface CockpitWidgetPreferences {
  readonly version: 1;
  readonly overrides: Readonly<Partial<Record<CockpitWidgetId, boolean>>>;
}

const SCHEMA_VERSION = 1;
const DEFAULT_PREFERENCES: CockpitWidgetPreferences = { version: SCHEMA_VERSION, overrides: {} };

const COCKPIT_WIDGETS_STORAGE_KEY = "t3comb:cockpit-widgets:v1";
const COCKPIT_WIDGETS_REJECTED_STORAGE_KEY = `${COCKPIT_WIDGETS_STORAGE_KEY}:rejected`;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Written by a later build of Comb, whose choices this one would lose by saving over them. */
const isNewerWidgetSchema = (raw: unknown): boolean =>
  isRecord(raw) && typeof raw.version === "number" && raw.version > SCHEMA_VERSION;

/** Never fails: what cannot be used is left out, and `complete` says so. */
export function decodeCockpitWidgets(raw: unknown): {
  readonly preferences: CockpitWidgetPreferences;
  readonly complete: boolean;
} {
  if (raw === null) return { preferences: DEFAULT_PREFERENCES, complete: true };
  if (!isRecord(raw) || raw.version !== SCHEMA_VERSION || !isRecord(raw.overrides)) {
    return { preferences: DEFAULT_PREFERENCES, complete: false };
  }
  const stored = raw.overrides;
  const known = COCKPIT_WIDGETS.filter(
    ({ id }) => Object.hasOwn(stored, id) && typeof stored[id] === "boolean",
  );
  const overrides = known.flatMap(({ id, defaultVisible }) =>
    stored[id] === defaultVisible ? [] : [[id, !defaultVisible] as const],
  );
  return {
    preferences:
      overrides.length === 0
        ? DEFAULT_PREFERENCES
        : { version: SCHEMA_VERSION, overrides: Object.fromEntries(overrides) },
    complete: known.length === Object.keys(stored).length && Object.keys(raw).length === 2,
  };
}

export const hasWidgetOverrides = (preferences: CockpitWidgetPreferences): boolean =>
  Object.keys(preferences.overrides).length > 0;

/** What the user chose, whether or not the widget has anything to show now. */
export const isWidgetChosen = (
  preferences: CockpitWidgetPreferences,
  { id, defaultVisible }: CockpitWidgetDefinition,
): boolean => preferences.overrides[id] ?? defaultVisible;

export const resolveVisibleWidgets = (
  preferences: CockpitWidgetPreferences,
  availability: WidgetAvailability,
): ReadonlyArray<CockpitWidgetDefinition> =>
  COCKPIT_WIDGETS.filter(
    (widget) => widget.available(availability) && isWidgetChosen(preferences, widget),
  );

export function toggleWidgetVisibility(
  preferences: CockpitWidgetPreferences,
  id: CockpitWidgetId,
): CockpitWidgetPreferences {
  const widget = COCKPIT_WIDGETS.find((each) => each.id === id);
  if (widget === undefined) return preferences;
  const { [id]: _replaced, ...others } = preferences.overrides;
  const visible = !isWidgetChosen(preferences, widget);
  return {
    version: SCHEMA_VERSION,
    overrides: visible === widget.defaultVisible ? others : { ...others, [id]: visible },
  };
}

export const resetCockpitWidgets = (): CockpitWidgetPreferences => DEFAULT_PREFERENCES;

export interface DeckLayout {
  readonly grid: string;
  readonly needsYou: string;
  readonly blocked: string;
  readonly accounts: string;
  readonly projects: string;
  /** Around both GitHub cards, which are its children in every arrangement. */
  readonly github: string;
  readonly shipping: string;
  readonly inbox: string;
  /** The notice in place of a deck with no widgets. */
  readonly empty: string;
}

const WIDE_THREE =
  "@[960px]/cockpit:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.08fr)] @[1040px]/cockpit:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.16fr)]";

const NO_SLOTS = {
  needsYou: "",
  blocked: "",
  accounts: "",
  projects: "",
  github: "",
  shipping: "",
  inbox: "",
  empty: "",
} as const satisfies Omit<DeckLayout, "grid">;

/**
 * Hairlines and the space beside them, each named for the neighbour it needs. A slot has one only
 * toward an occupied cell, so the deck never has an outline or a line next to nothing. Rows add
 * another 8px of their own beside a column line. A `contents` wrapper draws none of its own.
 */
const FROM_MEDIUM = {
  columnBefore: "@[700px]/cockpit:border-s @[700px]/cockpit:ps-2 @[1100px]/cockpit:ps-4",
  columnAfter: "@[700px]/cockpit:pe-2 @[1100px]/cockpit:pe-4",
  rowAbove: "@[700px]/cockpit:border-t @[700px]/cockpit:pt-4",
  rowBelow: "@[700px]/cockpit:pb-4",
} as const;
const FROM_WIDE = {
  columnBefore: "@[960px]/cockpit:border-s @[960px]/cockpit:ps-2 @[1100px]/cockpit:ps-4",
  columnAfter: "@[960px]/cockpit:pe-2 @[1100px]/cockpit:pe-4",
  rowAbove: "@[960px]/cockpit:border-t @[960px]/cockpit:pt-4",
  noRowAbove: "@[960px]/cockpit:border-t-0 @[960px]/cockpit:pt-0",
  noRowBelow: "@[960px]/cockpit:pb-0",
} as const;

/** Shipping keeps its own height until the inbox would have too little, then shrinks. */
const RAIL = {
  github: "flex flex-col gap-4",
  shipping: "min-h-0 shrink border-border/40",
  inbox: "flex-1 border-t border-border/40 pt-4 @[700px]/cockpit:min-h-36",
} as const;

/** One widget over the full width, or two in halves, each below any attention cards. */
function plainLayout(attentionCount: 0 | 1 | 2, hasTwo: boolean) {
  if (attentionCount === 0) {
    return {
      slots: NO_SLOTS,
      grid: hasTwo
        ? "grid-cols-1 @[700px]/cockpit:grid-cols-2 @[700px]/cockpit:grid-rows-1"
        : "grid-cols-1 @[700px]/cockpit:grid-rows-1",
      first: hasTwo ? FROM_MEDIUM.columnAfter : "",
      second: `${FROM_MEDIUM.columnBefore} @[700px]/cockpit:border-t-0 @[700px]/cockpit:pt-0`,
    };
  }
  const attentionSpan =
    attentionCount === 1
      ? `@[700px]/cockpit:col-span-2 @[700px]/cockpit:max-h-[35cqh] ${FROM_MEDIUM.rowBelow}`
      : `@[700px]/cockpit:max-h-[35cqh] ${FROM_MEDIUM.rowBelow}`;
  return {
    slots: {
      ...NO_SLOTS,
      needsYou: `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-1 ${attentionSpan} ${attentionCount === 2 ? FROM_MEDIUM.columnAfter : ""}`,
      blocked:
        attentionCount === 1
          ? `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-1 ${attentionSpan}`
          : `@[700px]/cockpit:col-start-2 @[700px]/cockpit:row-start-1 ${attentionSpan} ${FROM_MEDIUM.columnBefore}`,
    },
    grid: "grid-cols-1 @[700px]/cockpit:grid-cols-2 @[700px]/cockpit:grid-rows-[minmax(0,max-content)_minmax(0,1fr)]",
    first: hasTwo
      ? `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-2 ${FROM_MEDIUM.columnAfter} ${FROM_MEDIUM.rowAbove}`
      : `@[700px]/cockpit:col-span-2 @[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-2 ${FROM_MEDIUM.rowAbove}`,
    second: `@[700px]/cockpit:col-start-2 @[700px]/cockpit:row-start-2 ${FROM_MEDIUM.columnBefore} ${FROM_MEDIUM.rowAbove}`,
  };
}

/** In the third row under attention cards, and beside the accounts once the deck is wide. */
const PROJECTS_BELOW_ACCOUNTS = `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-3 @[960px]/cockpit:col-start-2 @[960px]/cockpit:row-start-2 ${FROM_MEDIUM.columnAfter} ${FROM_MEDIUM.rowAbove} ${FROM_WIDE.columnBefore}`;

/** Accounts, projects and one GitHub column, which has the full height of a wide deck. */
function threeColumnLayout(attentionCount: 0 | 1 | 2): DeckLayout {
  if (attentionCount === 0) {
    return {
      ...NO_SLOTS,
      grid: `grid-cols-1 @[700px]/cockpit:grid-cols-2 @[700px]/cockpit:grid-rows-[9fr_11fr] ${WIDE_THREE} @[960px]/cockpit:grid-rows-1`,
      accounts: `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-1 ${FROM_MEDIUM.columnAfter} ${FROM_MEDIUM.rowBelow} ${FROM_WIDE.noRowBelow}`,
      projects: `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-2 @[960px]/cockpit:col-start-2 @[960px]/cockpit:row-start-1 ${FROM_MEDIUM.columnAfter} ${FROM_MEDIUM.rowAbove} ${FROM_WIDE.columnBefore} ${FROM_WIDE.noRowAbove}`,
      github: `@[700px]/cockpit:col-start-2 @[700px]/cockpit:row-start-1 @[700px]/cockpit:row-span-2 @[960px]/cockpit:col-start-3 @[960px]/cockpit:row-span-1 ${FROM_MEDIUM.columnBefore}`,
    };
  }
  if (attentionCount === 1) {
    const singleAttention = `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-1 @[700px]/cockpit:max-h-[35cqh] @[960px]/cockpit:col-span-2 ${FROM_MEDIUM.columnAfter} ${FROM_MEDIUM.rowBelow}`;
    return {
      ...NO_SLOTS,
      grid: `grid-cols-1 @[700px]/cockpit:grid-cols-2 @[700px]/cockpit:grid-rows-[minmax(0,max-content)_minmax(0,1fr)] ${WIDE_THREE}`,
      needsYou: singleAttention,
      blocked: singleAttention,
      accounts: `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-2 ${FROM_MEDIUM.columnAfter} ${FROM_MEDIUM.rowAbove}`,
      projects: `@[700px]/cockpit:col-start-2 @[700px]/cockpit:row-start-2 ${FROM_MEDIUM.columnBefore} ${FROM_MEDIUM.rowAbove} ${FROM_WIDE.columnAfter}`,
      github: `@[700px]/cockpit:col-start-2 @[700px]/cockpit:row-start-1 @[700px]/cockpit:max-h-[35cqh] @[960px]/cockpit:col-start-3 @[960px]/cockpit:row-span-2 @[960px]/cockpit:max-h-none ${FROM_MEDIUM.columnBefore} ${FROM_MEDIUM.rowBelow} ${FROM_WIDE.noRowBelow}`,
    };
  }
  return {
    ...NO_SLOTS,
    grid: `grid-cols-1 @[700px]/cockpit:grid-cols-2 @[700px]/cockpit:grid-rows-[minmax(0,max-content)_minmax(0,9fr)_minmax(0,11fr)] ${WIDE_THREE} @[960px]/cockpit:grid-rows-[minmax(0,max-content)_minmax(0,1fr)]`,
    needsYou: `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-1 @[700px]/cockpit:max-h-[35cqh] ${FROM_MEDIUM.columnAfter} ${FROM_MEDIUM.rowBelow}`,
    blocked: `@[700px]/cockpit:col-start-2 @[700px]/cockpit:row-start-1 @[700px]/cockpit:max-h-[35cqh] ${FROM_MEDIUM.columnBefore} ${FROM_MEDIUM.rowBelow} ${FROM_WIDE.columnAfter}`,
    accounts: `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-2 ${FROM_MEDIUM.columnAfter} ${FROM_MEDIUM.rowAbove} ${FROM_MEDIUM.rowBelow} ${FROM_WIDE.noRowBelow}`,
    projects: PROJECTS_BELOW_ACCOUNTS,
    github: `@[700px]/cockpit:col-start-2 @[700px]/cockpit:row-start-2 @[700px]/cockpit:row-span-2 @[960px]/cockpit:col-start-3 @[960px]/cockpit:row-start-1 @[960px]/cockpit:row-span-2 ${FROM_MEDIUM.columnBefore} ${FROM_MEDIUM.rowAbove} ${FROM_WIDE.noRowAbove}`,
  };
}

function fourWidgetLayout(attentionCount: 0 | 1 | 2): DeckLayout {
  const layout = threeColumnLayout(attentionCount);
  const rail = { ...layout, ...RAIL, github: `${RAIL.github} ${layout.github}` };
  if (attentionCount === 2 || attentionCount === 0) return rail;
  // The one attention card heads the first column, not the row, so the rail is not capped with it.
  return {
    ...rail,
    grid: `grid-cols-1 @[700px]/cockpit:grid-cols-2 @[700px]/cockpit:grid-rows-[minmax(0,max-content)_minmax(0,9fr)_minmax(0,11fr)] ${WIDE_THREE} @[960px]/cockpit:grid-rows-[minmax(0,max-content)_minmax(0,1fr)]`,
    accounts: `${layout.accounts} ${FROM_MEDIUM.rowBelow} ${FROM_WIDE.noRowBelow}`,
    projects: PROJECTS_BELOW_ACCOUNTS,
    github: `${RAIL.github} @[700px]/cockpit:col-start-2 @[700px]/cockpit:row-start-1 @[700px]/cockpit:row-span-3 @[960px]/cockpit:col-start-3 @[960px]/cockpit:row-span-2 ${FROM_MEDIUM.columnBefore}`,
  };
}

/** One other widget and both GitHub cards: a rail beside it, which a wide deck splits in columns. */
function splitRailLayout(attentionCount: 0 | 1 | 2): DeckLayout {
  if (attentionCount === 0) {
    const first = `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-1 ${FROM_MEDIUM.columnAfter}`;
    return {
      ...NO_SLOTS,
      grid: `grid-cols-1 @[700px]/cockpit:grid-cols-2 @[700px]/cockpit:grid-rows-1 ${WIDE_THREE}`,
      accounts: first,
      projects: first,
      github: `${RAIL.github} @[700px]/cockpit:col-start-2 @[700px]/cockpit:row-start-1 ${FROM_MEDIUM.columnBefore} @[960px]/cockpit:contents`,
      shipping: `${RAIL.shipping} @[960px]/cockpit:col-start-2 @[960px]/cockpit:row-start-1 ${FROM_WIDE.columnBefore} ${FROM_WIDE.columnAfter}`,
      inbox: `${RAIL.inbox} @[960px]/cockpit:col-start-3 @[960px]/cockpit:row-start-1 ${FROM_WIDE.columnBefore} ${FROM_WIDE.noRowAbove}`,
    };
  }
  const { needsYou, blocked } = threeColumnLayout(attentionCount);
  const first = `@[700px]/cockpit:col-start-1 @[700px]/cockpit:row-start-2 ${FROM_MEDIUM.columnAfter} ${FROM_MEDIUM.rowAbove}`;
  const railRows =
    attentionCount === 1
      ? "@[700px]/cockpit:row-start-1 @[700px]/cockpit:row-span-2"
      : `@[700px]/cockpit:row-start-2 ${FROM_MEDIUM.rowAbove}`;
  return {
    ...NO_SLOTS,
    grid: `grid-cols-1 @[700px]/cockpit:grid-cols-2 @[700px]/cockpit:grid-rows-[minmax(0,max-content)_minmax(0,1fr)] ${WIDE_THREE}`,
    needsYou,
    blocked,
    accounts: first,
    projects: first,
    github: `${RAIL.github} @[700px]/cockpit:col-start-2 ${railRows} ${FROM_MEDIUM.columnBefore} @[960px]/cockpit:contents`,
    shipping: `${RAIL.shipping} @[960px]/cockpit:col-start-2 @[960px]/cockpit:row-start-2 ${FROM_WIDE.columnBefore} ${FROM_WIDE.columnAfter} ${FROM_WIDE.rowAbove}`,
    inbox: `${RAIL.inbox} @[960px]/cockpit:col-start-3 @[960px]/cockpit:row-start-1 @[960px]/cockpit:row-span-2 ${FROM_WIDE.columnBefore} ${FROM_WIDE.noRowAbove}`,
  };
}

/**
 * Where everything in the Overview deck goes, by its attention cards and visible widgets. Accounts
 * and projects lead the reading order, and no GitHub card spans the full width of a desktop.
 */
export function deckLayout(
  attentionCount: 0 | 1 | 2,
  visible: ReadonlyArray<CockpitWidgetId>,
): DeckLayout {
  const hasProjects = visible.includes("projects");
  const leadCount = Number(visible.includes("accounts")) + Number(hasProjects);
  const githubCount =
    Number(visible.includes("github-inbox")) + Number(visible.includes("github-shipping"));
  if (leadCount === 2 && githubCount === 2) return fourWidgetLayout(attentionCount);
  if (leadCount === 2 && githubCount === 1) return threeColumnLayout(attentionCount);
  if (leadCount === 1 && githubCount === 2) return splitRailLayout(attentionCount);

  const { slots, grid, first, second } = plainLayout(attentionCount, leadCount + githubCount === 2);
  if (leadCount === 2) return { ...slots, grid, accounts: first, projects: second };
  if (leadCount === 1) {
    return {
      ...slots,
      grid,
      [hasProjects ? "projects" : "accounts"]: first,
      github: githubCount === 1 ? second : "",
    };
  }
  if (githubCount === 2) {
    return {
      ...slots,
      grid,
      github: `${RAIL.github} @[700px]/cockpit:contents`,
      shipping: `border-border/40 ${first}`,
      // Below the shipping card on a narrow pane, and beside it from there up.
      inbox: `border-t border-border/40 pt-4 ${second}`,
    };
  }
  if (githubCount === 1) {
    return { ...slots, grid, github: `${first} @[700px]/cockpit:max-w-[560px]`.trim() };
  }
  return { ...slots, grid, empty: first };
}

/** Copies a stored value that is about to lose something. False when no copy could be made. */
function keepRejected(): boolean {
  try {
    const text = window.localStorage.getItem(COCKPIT_WIDGETS_STORAGE_KEY);
    if (text !== null) window.localStorage.setItem(COCKPIT_WIDGETS_REJECTED_STORAGE_KEY, text);
    return true;
  } catch (error) {
    console.error("[COMB] Could not keep the unreadable widget choices.", error);
    return false;
  }
}

/** The only way the choices are written, always from the latest stored ones. */
export function updateCockpitWidgets(
  change: (preferences: CockpitWidgetPreferences) => CockpitWidgetPreferences,
): void {
  const raw = readLocalStorageValue<unknown, unknown>(
    COCKPIT_WIDGETS_STORAGE_KEY,
    null,
    Schema.Unknown,
  );
  if (isNewerWidgetSchema(raw)) return;
  const { preferences, complete } = decodeCockpitWidgets(raw);
  const next = change(preferences);
  if (next === preferences) return;
  // Null is an empty key, or text that is not even JSON.
  if ((!complete || raw === null) && !keepRejected()) return;
  writeLocalStorageValue<unknown, unknown>(
    COCKPIT_WIDGETS_STORAGE_KEY,
    next,
    null,
    Schema.Unknown,
    { keepRejected: true },
  );
}

const toggleStoredWidget = (id: CockpitWidgetId): void =>
  updateCockpitWidgets((preferences) => toggleWidgetVisibility(preferences, id));

const resetStoredWidgets = (): void => updateCockpitWidgets(resetCockpitWidgets);

export interface CockpitWidgetsState {
  readonly preferences: CockpitWidgetPreferences;
  /** The stored choices belong to a later build, so nothing here can change them. */
  readonly locked: boolean;
  readonly toggle: (id: CockpitWidgetId) => void;
  readonly reset: () => void;
}

export function useCockpitWidgets(): CockpitWidgetsState {
  const [raw] = useLocalStorage<unknown, unknown>(
    COCKPIT_WIDGETS_STORAGE_KEY,
    null,
    Schema.Unknown,
  );
  return {
    preferences: decodeCockpitWidgets(raw).preferences,
    locked: isNewerWidgetSchema(raw),
    toggle: toggleStoredWidget,
    reset: resetStoredWidgets,
  };
}
