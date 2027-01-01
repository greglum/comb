import type {
  Bounds,
  Insets,
  LineageSet,
  MapNode,
  ProjectedNode,
  ViewportSize,
} from "./fleetMapTypes";
import { clamp } from "./fleetMapViewport";

/** Below this zoom only hubs have a name. */
export const HUBS_ONLY_SCALE = 0.88;
/** From this zoom on every thread that has room for its title shows it. */
export const ALL_LABELS_SCALE = 1.25;
/** Zoomed out, a larger lineage than this (a whole hub) names its hubs and not its threads. */
const MAX_FAR_LINEAGE = 12;
const MAX_CACHED_LABELS = 4000;
const TARGET_PRIORITY = 900;

const isHub = (node: MapNode) => node.kind !== "thread";
const isUrgent = ({ state }: MapNode) => state === "needsYou" || state === "failed";
const isResting = ({ state }: MapNode) =>
  state === "quiet" || state === "snoozed" || state === "settled";

export type MeasureText = (text: string, font: string) => number;
export type FitText = (
  text: string,
  font: string,
  maxWidth: number,
) => { readonly text: string; readonly width: number };

/** Cuts text to a width with an ellipsis, and remembers the result. */
export function createTextFitter(measure: MeasureText): FitText {
  const cache = new Map<string, ReturnType<FitText>>();
  const fit: FitText = (text, font, maxWidth) => {
    const full = measure(text, font);
    if (full <= maxWidth) return { text, width: full };
    // By code point, so an emoji is never cut in half.
    const characters = Array.from(text);
    let low = 0;
    let high = characters.length - 1;
    const cut = (length: number) => `${characters.slice(0, length).join("").trimEnd()}\u2026`;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (measure(cut(middle), font) <= maxWidth) low = middle;
      else high = middle - 1;
    }
    return { text: cut(low), width: measure(cut(low), font) };
  };
  return (text, font, maxWidth) => {
    const key = `${font}|${maxWidth}|${text}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    if (cache.size >= MAX_CACHED_LABELS) cache.clear();
    const fitted = fit(text, font, maxWidth);
    cache.set(key, fitted);
    return fitted;
  };
}

export interface MapLabel {
  readonly id: string;
  readonly text: string;
  readonly font: string;
  /** What the label takes up on screen. The text is centered in it. */
  readonly rect: Bounds;
  readonly tone: "primary" | "secondary" | "muted";
  /** Pushed back while something it has nothing to do with is lit. */
  readonly dimmed: boolean;
}

export interface LabelInput {
  readonly projected: readonly ProjectedNode[];
  readonly scale: number;
  readonly viewport: ViewportSize;
  readonly insets: Insets;
  readonly fontFamily: string;
  readonly fitText: FitText;
  readonly lineage: LineageSet | null;
  readonly hoveredId: string | null;
  readonly selectedId: string | null;
  readonly focusedId: string | null;
  readonly searchMatchIds: ReadonlySet<string> | null;
}

const overlaps = (a: Bounds, b: Bounds) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Rectangles by screen tile, so that a check only looks at the few nearby. */
function createRectIndex() {
  const TILE = 96;
  const tiles = new Map<string, { readonly rect: Bounds; readonly owner: string }[]>();
  const keysOf = ({ x, y, width, height }: Bounds) => {
    const keys: string[] = [];
    for (let column = Math.floor(x / TILE); column * TILE < x + width; column += 1)
      for (let row = Math.floor(y / TILE); row * TILE < y + height; row += 1)
        keys.push(`${column}:${row}`);
    return keys;
  };
  return {
    add: (rect: Bounds, owner: string) => {
      for (const key of keysOf(rect)) {
        const tile = tiles.get(key);
        if (tile === undefined) tiles.set(key, [{ rect, owner }]);
        else tile.push({ rect, owner });
      }
    },
    hits: (rect: Bounds, except: string) =>
      keysOf(rect).some((key) =>
        tiles.get(key)?.some((entry) => entry.owner !== except && overlaps(entry.rect, rect)),
      ),
  };
}

const within = (rect: Bounds, area: Bounds) =>
  rect.x >= area.x &&
  rect.y >= area.y &&
  rect.x + rect.width <= area.x + area.width &&
  rect.y + rect.height <= area.y + area.height;

/** Which labels show, from the most to the least important, with no two on top of each other. */
export function computeLabels({
  projected,
  scale,
  viewport,
  insets,
  fontFamily,
  fitText,
  lineage,
  hoveredId,
  selectedId,
  focusedId,
  searchMatchIds,
}: LabelInput): MapLabel[] {
  const area: Bounds = {
    x: insets.left,
    y: insets.top,
    width: viewport.width - insets.left - insets.right,
    height: viewport.height - insets.top - insets.bottom,
  };
  if (area.width <= 0 || area.height <= 0) return [];

  const accountNames = new Set(
    projected.flatMap(({ node }) =>
      node.kind === "account" ? [`${node.parentId}\0${node.label}`] : [],
    ),
  );
  /** One of its accounts has the same name, and says it for both. */
  const isNamedByAccount = (node: MapNode) =>
    node.kind === "provider" && accountNames.has(`${node.id}\0${node.label}`);

  /** Null keeps the label off at this zoom. */
  const priorityOf = (node: MapNode): number | null => {
    if (node.id === hoveredId) return 1000;
    if (node.id === selectedId) return 950;
    if (node.id === focusedId) return TARGET_PRIORITY;
    if (searchMatchIds?.has(node.id)) return 800;
    if (isNamedByAccount(node)) return null;
    if (lineage?.nodes.has(node.id)) {
      if (isHub(node)) return 710;
      return scale < HUBS_ONLY_SCALE && lineage.nodes.size > MAX_FAR_LINEAGE ? null : 700;
    }
    if (node.kind === "provider") return node.accountCount === 1 ? null : 600;
    if (isHub(node)) return 400 + Math.min(node.totalCount, 99);
    if (scale < HUBS_ONLY_SCALE) return null;
    if (isUrgent(node)) return 300;
    if (node.satellite && scale < ALL_LABELS_SCALE) return null;
    if (node.state === "working" || node.state === "unread") return 200;
    return node.satellite ? 50 : 100;
  };

  const candidates: { readonly item: ProjectedNode; readonly priority: number }[] = [];
  const orbs = createRectIndex();
  /** Hubs and whatever is pointed at, which no title but their own may cover. */
  const landmarks = createRectIndex();
  for (const item of projected) {
    const { node, sx, sy, sr } = item;
    const onScreen =
      sx + sr > 0 && sy + sr > 0 && sx - sr < viewport.width && sy - sr < viewport.height;
    if (!onScreen) continue;
    const half = sr * 0.8;
    const orb = { x: sx - half, y: sy - half, width: half * 2, height: half * 2 };
    const priority = priorityOf(node);
    orbs.add(orb, node.id);
    if (isHub(node) || (priority ?? 0) >= TARGET_PRIORITY) landmarks.add(orb, node.id);
    if (priority !== null) candidates.push({ item, priority });
  }
  candidates.sort(
    (a, b) =>
      b.priority - a.priority ||
      b.item.sr - a.item.sr ||
      (a.item.node.id < b.item.node.id ? -1 : 1),
  );

  const xById = new Map(projected.map(({ node, sx }) => [node.id, sx]));
  const labels: MapLabel[] = [];
  const taken = createRectIndex();
  for (const { item, priority } of candidates) {
    const { node, sx, sy, sr } = item;
    const target = priority >= TARGET_PRIORITY;
    const promoted = priority >= 700;
    const size = node.kind === "provider" ? 13 : isHub(node) ? 12 : 11;
    const weight = target || isHub(node) ? 600 : 500;
    const font = `${weight} ${size}px ${fontFamily}`;
    const maxWidth = Math.min(target ? 280 : isHub(node) ? 190 : 150, area.width - 6);
    const { text, width: textWidth } = fitText(node.label, font, maxWidth);
    const width = textWidth + 6;
    const height = size + 5;
    const gap = sr + (isUrgent(node) || target ? 10 : 5);
    const below = [sx - width / 2, sy + gap] as const;
    const above = [sx - width / 2, sy - gap - height] as const;
    const right = [sx + gap, sy - height / 2] as const;
    const left = [sx - gap - width, sy - height / 2] as const;
    // A title reads on from its mark, as in a list, on the side that faces away from the hub.
    const hubX = node.parentId === null ? undefined : xById.get(node.parentId);
    const spots = isHub(node)
      ? [below, above, right, left]
      : hubX !== undefined && hubX > sx
        ? [left, right, below, above]
        : [right, left, below, above];
    // In mid zoom a plain title needs air around it, or the map turns into text.
    const air = scale < ALL_LABELS_SCALE ? 8 : 2;
    const avoidsOrbs = !target && !isHub(node);
    const grown = (rect: Bounds, by: number) => ({
      x: rect.x - by,
      y: rect.y - by,
      width: rect.width + by * 2,
      height: rect.height + by * 2,
    });
    const isFree = (rect: Bounds) =>
      within(rect, area) &&
      !taken.hits(rect, "") &&
      !landmarks.hits(rect, node.id) &&
      !(avoidsOrbs && orbs.hits(grown(rect, air), node.id));
    const free = spots.map(([x, y]) => ({ x, y, width, height })).filter(isFree);
    let rect = free.find((spot) => !orbs.hits(grown(spot, 5), node.id)) ?? free[0];
    if (rect === undefined && target) {
      // Near an edge, or on an orb that fills the screen, it slides to where it still fits.
      const moved = {
        x: clamp(sx - width / 2, area.x, Math.max(area.x, area.x + area.width - width)),
        y: clamp(sy + gap, area.y, Math.max(area.y, area.y + area.height - height)),
        width,
        height,
      };
      if (!taken.hits(moved, "")) rect = moved;
    }
    if (rect === undefined) continue;
    taken.add(rect, node.id);
    const muted = node.context || isResting(node);
    labels.push({
      id: node.id,
      text,
      font,
      rect,
      tone: promoted || isHub(node) ? "primary" : muted ? "muted" : "secondary",
      dimmed:
        !promoted &&
        (lineage !== null || (searchMatchIds !== null && !searchMatchIds.has(node.id))),
    });
  }
  return labels;
}
