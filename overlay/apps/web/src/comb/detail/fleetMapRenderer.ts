import type {
  Camera,
  HubCapacities,
  HubCapacity,
  Insets,
  LineageSet,
  MapEdge,
  MapNode,
  MapScene,
  ProjectedNode,
  ViewportSize,
} from "./fleetMapTypes";
import { computeLabels, createTextFitter, type FitText } from "./fleetMapLabels";
import {
  clusterSwatchColor,
  type HubColors,
  hubColors,
  type MapThemePalette,
} from "./fleetMapPalette";
import { clamp, projectPoint } from "./fleetMapViewport";

const MIN_HIT_RADIUS = 11;
/** A smaller mark is a plain dot, as its shape could not be read. */
const SHAPE_RADIUS = 2.6;
/** On a smaller hub neither a count nor an arc can be read, so it is a filled disc. */
const HUB_DETAIL_RADIUS = 8;
/** On a smaller thread the GitHub pip would hide the mark. */
const GITHUB_PIP_RADIUS = 5;
/** Between a link and the marks at its ends. */
const LINK_GAP = 4;
const TERRITORY_ALPHA = 0.055;
const TAU = Math.PI * 2;

const isHub = (node: MapNode) => node.kind !== "thread";

/* Projection */

export interface SceneProjection {
  /** Back to front, which is the order they are painted in. Hidden nodes are left out. */
  readonly projected: readonly ProjectedNode[];
  readonly projectedById: ReadonlyMap<string, ProjectedNode>;
}

export function projectScene(
  scene: Pick<MapScene, "nodes">,
  visibleIds: ReadonlySet<string>,
  camera: Camera,
  viewport: ViewportSize,
  insets: Insets,
): SceneProjection {
  const projected: ProjectedNode[] = [];
  for (const node of scene.nodes) {
    if (!visibleIds.has(node.id)) continue;
    const point = projectPoint(node.x, node.y, node.z, camera, viewport, insets);
    projected.push({ node, ...point, sr: node.radius * camera.scale * point.depthScale });
  }
  projected.sort((a, b) => a.node.z - b.node.z || a.node.radius - b.node.radius);
  return { projected, projectedById: new Map(projected.map((item) => [item.node.id, item])) };
}

/* Picking */

/** The orb under a point. The frontmost one wins, then the nearest one within easy reach. */
export function hitTestNode(
  projected: readonly ProjectedNode[],
  x: number,
  y: number,
): ProjectedNode | null {
  let nearest: ProjectedNode | null = null;
  let least = Infinity;
  for (let index = projected.length - 1; index >= 0; index -= 1) {
    const item = projected[index]!;
    const distance = Math.hypot(x - item.sx, y - item.sy);
    if (distance <= item.sr) return item;
    const normalized = distance / Math.max(item.sr, MIN_HIT_RADIUS);
    // On a tie the one in front stays.
    if (normalized <= 1 && normalized < least) {
      least = normalized;
      nearest = item;
    }
  }
  return nearest;
}

/** The nearest node that way, where a step to the side counts twice. */
export function nodeToward(
  projected: readonly ProjectedNode[],
  activeId: string,
  [dirX, dirY]: readonly [x: number, y: number],
): ProjectedNode | null {
  const from = projected.find(({ node }) => node.id === activeId);
  if (from === undefined) return null;
  let nearest: ProjectedNode | null = null;
  let least = Infinity;
  for (const item of projected) {
    const dx = item.sx - from.sx;
    const dy = item.sy - from.sy;
    const ahead = dx * dirX + dy * dirY;
    const perp = dx * dirY - dy * dirX;
    const distance = ahead + 2 * Math.abs(perp);
    if (item === from || ahead <= 0.5 || distance >= least) continue;
    nearest = item;
    least = distance;
  }
  return nearest;
}

/* Painting */

export type ProviderLogos = ReadonlyMap<string, CanvasImageSource>;

/** What paints share between frames. Make a new one when the theme, the font or the DPR changes. */
export interface RenderResources {
  readonly palette: MapThemePalette;
  readonly dpr: number;
  readonly fontFamily: string;
  readonly fitText: FitText;
  readonly swatch: (colorKey: string) => string;
  readonly hub: (color: string) => HubColors;
}

/** Remembers what `make` returned for each key. */
function memo<Value>(make: (key: string) => Value): (key: string) => Value {
  const cache = new Map<string, Value>();
  return (key) => {
    let value = cache.get(key);
    if (value === undefined) {
      value = make(key);
      cache.set(key, value);
    }
    return value;
  };
}

export function createRenderResources(
  palette: MapThemePalette,
  dpr: number,
  fontFamily: string,
): RenderResources {
  let measuring: CanvasRenderingContext2D | null = null;
  return {
    palette,
    dpr,
    fontFamily,
    fitText: createTextFitter((text, font) => {
      measuring ??= document.createElement("canvas").getContext("2d");
      if (measuring === null) return text.length * 7;
      measuring.font = font;
      return measuring.measureText(text).width;
    }),
    swatch: memo((colorKey) => clusterSwatchColor(colorKey, palette)),
    hub: memo((color) => hubColors(color, palette)),
  };
}

export interface PaintInput {
  readonly scene: MapScene;
  readonly projection: SceneProjection;
  readonly camera: Camera;
  readonly viewport: ViewportSize;
  readonly insets: Insets;
  /** What the open rail covers at the right. Labels keep clear of it, and the camera does not move. */
  readonly labelRight?: number | undefined;
  readonly lineage: LineageSet | null;
  readonly hoveredId: string | null;
  readonly selectedId: string | null;
  /** The node with the keyboard focus, and null while the keyboard is not in use. */
  readonly focusedId: string | null;
  readonly searchMatchIds: ReadonlySet<string> | null;
  readonly hubCapacities?: HubCapacities | undefined;
  /** By provider key. A provider without one shows its initial. */
  readonly logos?: ProviderLogos | undefined;
  /** The threads that get the GitHub pip. */
  readonly githubMarkedIds?: ReadonlySet<string> | undefined;
}

/** Paints one whole frame, in CSS px. The caller scales the context for the DPR. */
export function paintScene(
  context: CanvasRenderingContext2D,
  resources: RenderResources,
  input: PaintInput,
): void {
  const { palette } = resources;
  const { scene, projection, camera, viewport, lineage, searchMatchIds } = input;
  const { hoveredId, selectedId, focusedId } = input;
  const { projected, projectedById } = projection;

  const circle = (x: number, y: number, radius: number) => {
    context.beginPath();
    context.arc(x, y, Math.max(0, radius), 0, TAU);
  };
  const colorOf = (node: MapNode) => resources.swatch(node.colorKey);
  const isOnScreen = ({ sx, sy, sr }: ProjectedNode) => {
    const reach = sr * 2.4 + 12;
    return (
      sx > -reach && sy > -reach && sx < viewport.width + reach && sy < viewport.height + reach
    );
  };

  /** One flat tint for the ground each cluster stands on. */
  const paintTerritories = () => {
    context.globalAlpha = TERRITORY_ALPHA;
    for (const cluster of scene.clusters) {
      const hub = projectedById.get(cluster.hubId);
      if (hub === undefined) continue;
      const { sx, sy, depthScale } = projectPoint(
        cluster.centerX,
        cluster.centerY,
        hub.node.z,
        camera,
        viewport,
        input.insets,
      );
      const radius = (cluster.radius + 10) * camera.scale * depthScale;
      if (!isOnScreen({ ...hub, sx, sy, sr: radius })) continue;
      context.fillStyle = resources.swatch(cluster.colorKey);
      circle(sx, sy, radius);
      context.fill();
    }
  };

  /** The ground already shows which cluster a thread is in, so its link stays faint. */
  const restAlpha = (edge: MapEdge) => {
    const toThread = projectedById.get(edge.to)?.node.kind === "thread";
    if (!toThread) return palette.edgeBaseAlpha + 0.15;
    const near = clamp(camera.scale, 0.35, 1);
    return palette.edgeBaseAlpha * near * (edge.kind !== "membership" || edge.working ? 1 : 0.55);
  };

  const paintEdge = (edge: MapEdge, lit: boolean) => {
    const from = projectedById.get(edge.from);
    const to = projectedById.get(edge.to);
    if (from === undefined || to === undefined) return;
    if (
      Math.max(from.sx, to.sx) < 0 ||
      Math.max(from.sy, to.sy) < 0 ||
      Math.min(from.sx, to.sx) > viewport.width ||
      Math.min(from.sy, to.sy) > viewport.height
    )
      return;
    const dx = to.sx - from.sx;
    const dy = to.sy - from.sy;
    const length = Math.hypot(dx, dy);
    const start = from.sr + LINK_GAP;
    const end = length - to.sr - LINK_GAP;
    if (end <= start) return;
    const unmatched =
      searchMatchIds !== null && !(searchMatchIds.has(edge.from) && searchMatchIds.has(edge.to));
    context.globalAlpha = lit
      ? palette.edgeLitAlpha
      : lineage !== null || unmatched
        ? palette.edgeDimAlpha
        : restAlpha(edge);
    context.strokeStyle = edge.crossAccount
      ? palette.crossAccountStroke
      : resources.swatch(edge.colorKey);
    context.lineWidth = lit ? 1.75 : 1.25;
    const dashed = edge.crossAccount || edge.crossProject;
    if (dashed) context.setLineDash([3, 4]);
    context.beginPath();
    context.moveTo(from.sx + (dx / length) * start, from.sy + (dy / length) * start);
    context.lineTo(from.sx + (dx / length) * end, from.sy + (dy / length) * end);
    context.stroke();
    if (dashed) context.setLineDash([]);
  };

  /** A full track, and over it what is left, clockwise from the top. */
  const paintCapacity = (
    { sx, sy }: ProjectedNode,
    radius: number,
    { remainingPct, tone }: HubCapacity,
  ) => {
    context.strokeStyle = palette.capacityArc.track;
    const { globalAlpha } = context;
    context.globalAlpha = globalAlpha * 0.35;
    circle(sx, sy, radius);
    context.stroke();
    context.globalAlpha = globalAlpha;
    if (remainingPct <= 0) return;
    const sweep = (TAU * clamp(remainingPct, 0, 100)) / 100;
    context.strokeStyle = palette.capacityArc[tone];
    context.lineCap = remainingPct < 100 ? "round" : "butt";
    context.beginPath();
    context.arc(sx, sy, radius, -Math.PI / 2, -Math.PI / 2 + sweep);
    context.stroke();
    context.lineCap = "butt";
  };

  const centerText = (text: string, { sx, sy }: ProjectedNode, size: number, color: string) => {
    context.font = `600 ${size}px ${resources.fontFamily}`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillStyle = color;
    // Digits and capitals have no descender, so their middle is a little above the line's.
    context.fillText(text, sx, sy + size * 0.06);
  };

  /** A tile with the provider's own logo. */
  const paintProvider = (item: ProjectedNode) => {
    const { node, sx, sy, sr } = item;
    const { tile, tileBorder } = palette;
    const half = sr * 0.94;
    context.fillStyle = tile;
    context.strokeStyle = tileBorder;
    context.lineWidth = 1;
    context.beginPath();
    context.roundRect(sx - half, sy - half, half * 2, half * 2, half * 0.56);
    context.fill();
    context.stroke();
    const logo = node.providerKey === null ? undefined : input.logos?.get(node.providerKey);
    if (logo !== undefined) {
      const reach = half * 0.6;
      context.drawImage(logo, sx - reach, sy - reach, reach * 2, reach * 2);
    } else if (sr >= HUB_DETAIL_RADIUS) {
      centerText(Array.from(node.label)[0] ?? "", item, Math.round(sr), palette.labelPrimary);
    }
  };

  /** A disc with the number of its threads, ringed by what is left of its limits. */
  const paintCluster = (item: ProjectedNode) => {
    const { node, sx, sy, sr } = item;
    const color = colorOf(node);
    if (sr < HUB_DETAIL_RADIUS) {
      context.fillStyle = color;
      circle(sx, sy, sr);
      context.fill();
      return;
    }
    const { fill, ink } = resources.hub(color);
    context.fillStyle = fill;
    circle(sx, sy, sr);
    context.fill();
    const capacity = node.kind === "account" ? input.hubCapacities?.get(node.id) : undefined;
    const line = clamp(sr * 0.15, 1.5, 3.5);
    context.lineWidth = line;
    if (capacity !== undefined) paintCapacity(item, sr - line / 2, capacity);
    else {
      // Thin, as a thick ring would say that all of an unknown limit is left.
      context.lineWidth = 1;
      context.strokeStyle = palette.tileBorder;
      circle(sx, sy, sr - 0.5);
      context.stroke();
    }
    if (node.totalCount === 0) return;
    const count = node.totalCount > 999 ? "1k+" : String(node.totalCount);
    const size = sr * (count.length > 2 ? 0.62 : 0.86);
    if (size >= 7) centerText(count, item, Math.round(clamp(size, 7, 26)), ink);
  };

  /** The same shape and color for each state as in the sidebar. At rest it wears its cluster's. */
  const paintThread = ({ node, sx, sy, sr }: ProjectedNode, alpha: number) => {
    const { stateRing } = palette;
    const { state } = node;
    const live =
      state === "needsYou" || state === "failed" || state === "unread" || state === "working"
        ? state
        : null;
    const color = live === null ? colorOf(node) : stateRing[live];
    context.fillStyle = color;
    if (state === "needsYou" || state === "failed") {
      context.globalAlpha = alpha * 0.18;
      circle(sx, sy, sr * 1.9 + 2);
      context.fill();
    }
    context.globalAlpha = live === null ? alpha * (state === "quiet" ? 0.85 : 0.6) : alpha;
    if (sr < SHAPE_RADIUS) {
      circle(sx, sy, Math.max(sr * 0.85, 0.9));
      context.fill();
    } else if (state === "needsYou") {
      const reach = sr * 1.12;
      context.beginPath();
      context.moveTo(sx, sy - reach);
      context.lineTo(sx + reach, sy);
      context.lineTo(sx, sy + reach);
      context.lineTo(sx - reach, sy);
      context.closePath();
      context.fill();
    } else if (state === "failed") {
      const half = sr * 0.82;
      context.beginPath();
      context.roundRect(sx - half, sy - half, half * 2, half * 2, half * 0.25);
      context.fill();
    } else if (state === "working") {
      const line = clamp(sr * 0.36, 1.4, 5);
      context.strokeStyle = color;
      context.lineWidth = line;
      circle(sx, sy, sr - line / 2);
      context.stroke();
    } else if (state === "snoozed") {
      context.beginPath();
      context.roundRect(sx - sr, sy - sr * 0.28, sr * 2, sr * 0.56, sr * 0.28);
      context.fill();
    } else {
      circle(sx, sy, sr * 0.88);
      context.fill();
    }
    if (sr >= GITHUB_PIP_RADIUS && input.githubMarkedIds?.has(node.id) === true) {
      const pip = clamp(sr * 0.3, 1.8, 4);
      const offset = sr * Math.SQRT1_2 + pip * 0.5;
      context.globalAlpha = alpha;
      context.fillStyle = palette.bgBase;
      circle(sx + offset, sy - offset, pip + 1.5);
      context.fill();
      context.fillStyle = palette.githubPip;
      circle(sx + offset, sy - offset, pip);
      context.fill();
    }
  };

  const paintNode = (item: ProjectedNode, lit: boolean) => {
    if (!isOnScreen(item)) return;
    const { node, sx, sy, sr } = item;
    const hub = isHub(node);
    const matched = searchMatchIds === null || searchMatchIds.has(node.id);
    const faded = !lit && (lineage !== null || !matched);
    const alpha = faded ? (palette.dark ? 0.24 : 0.36) : node.context && !lit ? 0.5 : 1;
    if (hub && alpha < 1) {
      // Without this the links behind would shine through.
      context.globalAlpha = 1;
      context.fillStyle = palette.bgBase;
      circle(sx, sy, sr);
      context.fill();
    }
    context.globalAlpha = alpha;
    if (!hub) paintThread(item, alpha);
    else if (node.kind === "provider") paintProvider(item);
    else paintCluster(item);

    const selected = node.id === selectedId;
    if (!selected && node.id !== hoveredId) return;
    context.globalAlpha = selected ? 1 : 0.6;
    context.strokeStyle = palette.selectionRing;
    context.lineWidth = selected ? 2 : 1.5;
    if (node.kind === "provider") {
      const half = sr * 0.94 + 4;
      context.beginPath();
      context.roundRect(sx - half, sy - half, half * 2, half * 2, half * 0.56);
    } else circle(sx, sy, sr + 4);
    context.stroke();
  };

  const paintFocusRing = () => {
    const item = focusedId === null ? undefined : projectedById.get(focusedId);
    if (item === undefined) return;
    const radius = item.sr + 8;
    context.globalAlpha = 1;
    // A gap in the color of the backdrop keeps the ring clear of whatever it crosses.
    context.strokeStyle = palette.bgBase;
    context.lineWidth = 5;
    circle(item.sx, item.sy, radius);
    context.stroke();
    context.strokeStyle = palette.focusRing;
    context.lineWidth = 2;
    circle(item.sx, item.sy, radius);
    context.stroke();
  };

  const paintLabels = () => {
    const labels = computeLabels({
      projected,
      scale: camera.scale,
      viewport,
      insets: { ...input.insets, right: input.insets.right + (input.labelRight ?? 0) },
      fontFamily: resources.fontFamily,
      fitText: resources.fitText,
      lineage,
      hoveredId,
      selectedId,
      focusedId,
      searchMatchIds,
    });
    const tones = {
      primary: palette.labelPrimary,
      secondary: palette.labelSecondary,
      muted: palette.labelMuted,
    };
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.lineWidth = 3;
    context.strokeStyle = palette.labelHalo;
    for (const { text, font, rect, tone, dimmed } of labels) {
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      context.font = font;
      context.globalAlpha = dimmed ? 0.35 : 1;
      context.strokeText(text, x, y);
      context.fillStyle = tones[tone];
      context.fillText(text, x, y);
    }
  };

  const isLitNode = ({ node }: ProjectedNode) =>
    node.id === hoveredId || node.id === selectedId || lineage?.nodes.has(node.id) === true;
  const isLitEdge = (edge: MapEdge) => lineage?.edges.has(edge.id) === true;

  context.globalAlpha = 1;
  context.lineCap = "butt";
  context.setLineDash([]);
  context.fillStyle = palette.bgBase;
  context.fillRect(0, 0, viewport.width, viewport.height);
  paintTerritories();
  for (const edge of scene.edges) if (!isLitEdge(edge)) paintEdge(edge, false);
  for (const item of projected) if (!isLitNode(item)) paintNode(item, false);
  if (lineage !== null) for (const edge of scene.edges) if (isLitEdge(edge)) paintEdge(edge, true);
  for (const item of projected) if (isLitNode(item)) paintNode(item, true);
  paintFocusRing();
  paintLabels();
  context.globalAlpha = 1;
}
