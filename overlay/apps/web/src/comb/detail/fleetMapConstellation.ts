import { STATE_ORDER } from "../cuts";
import { type CombState } from "../types";
import { boundsOfOrbs, hashString } from "./fleetMapGraph";
import type { MapEdge, MapNode } from "./fleetMapTypes";

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** The least room between two orbs once everything is in place. */
const ORB_GAP = 2.5;
/** What the collision passes aim for, so rounding never leaves two orbs too close. */
const ORB_BREATHING = 7;
/** Between a hub and the orbs nearest to it. */
const HUB_CLEARANCE = 24;
/** The room each thread keeps to itself in a starburst. */
const THREAD_MARGIN = 12;
/** How much of a starburst its threads fill, room of their own included. */
const STARBURST_DENSITY = 0.48;
/** Sets the quiet halo apart from the live threads inside it. */
const HALO_GAP = 14;
/** Between a parent and the satellites around it, and between the arcs they form. */
const SATELLITE_GAP = 14;
const CLUSTER_GAP = 34;
const PROVIDER_CLEARANCE = 26;
const COMMUNITY_GAP = 56;

export const LIVE: ReadonlySet<CombState> = new Set(["working", "failed", "needsYou"]);

export type LayoutDraft = Omit<MapNode, "x" | "y">;

export interface LayoutGraph {
  readonly drafts: ReadonlyArray<LayoutDraft>;
  readonly edges: ReadonlyArray<MapEdge>;
  /** The hubs that have a cluster, by key. */
  readonly hubs: ReadonlyArray<LayoutDraft>;
  readonly membersOf: ReadonlyMap<string, ReadonlyArray<LayoutDraft>>;
  readonly matching: number;
}

/** Something round that must not cover anything else. */
export interface Disk {
  readonly id: string;
  readonly radius: number;
  /** How hard it is to push. Infinite never moves. */
  readonly mass: number;
  x: number;
  y: number;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
/** From 0 up to 1, the same for the same id and purpose. */
const unit = (purpose: string, id: string) => hashString(`${purpose}:${id}`) / 2 ** 32;
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function pushTo<Value>(map: Map<string, Value[]>, key: string, value: Value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const isThreadUrgent = (a: LayoutDraft, b: LayoutDraft) =>
  STATE_ORDER[a.state ?? "settled"] - STATE_ORDER[b.state ?? "settled"] || compareText(a.id, b.id);

/** Finds the disks near a point without reading all of them. */
class DiskGrid {
  private readonly cells = new Map<number, Disk[]>();

  constructor(private readonly size: number) {}

  private index(value: number) {
    return Math.floor(value / this.size);
  }

  add(disk: Disk) {
    const cell = this.index(disk.x) * 1_048_576 + this.index(disk.y);
    const disks = this.cells.get(cell);
    if (disks) disks.push(disk);
    else this.cells.set(cell, [disk]);
  }

  /** Calls `visit` for each disk in the cells around the point until it returns true. */
  some(x: number, y: number, visit: (disk: Disk) => boolean): boolean {
    const column = this.index(x);
    const row = this.index(y);
    for (let cx = column - 1; cx <= column + 1; cx += 1) {
      for (let cy = row - 1; cy <= row + 1; cy += 1) {
        if (this.cells.get(cx * 1_048_576 + cy)?.some(visit)) return true;
      }
    }
    return false;
  }
}

const cellSize = (disks: ReadonlyArray<Disk>, gap: number) =>
  disks.reduce((largest, { radius }) => Math.max(largest, radius), 1) * 2 + gap;

/** Pushes two disks apart by their masses. Returns whether they were too close. */
function pushApart(a: Disk, b: Disk, gap: number): boolean {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  let distance = Math.hypot(dx, dy);
  const overlap = a.radius + b.radius + gap - distance;
  if (overlap <= 0.001) return false;
  if (distance < 0.001) {
    const angle = unit("apart", `${a.id}|${b.id}`) * Math.PI * 2;
    dx = Math.cos(angle);
    dy = Math.sin(angle);
    distance = 1;
  }
  const shareA = a.mass === Infinity ? 0 : b.mass === Infinity ? 1 : b.mass / (a.mass + b.mass);
  const shareB = b.mass === Infinity ? 0 : 1 - shareA;
  const stepX = (dx / distance) * overlap;
  const stepY = (dy / distance) * overlap;
  a.x -= stepX * shareA;
  a.y -= stepY * shareA;
  b.x += stepX * shareB;
  b.y += stepY * shareB;
  return true;
}

function separateOrbs(disks: ReadonlyArray<Disk>, passes: number) {
  const size = cellSize(disks, ORB_BREATHING);
  for (let pass = 0; pass < passes; pass += 1) {
    const grid = new DiskGrid(size);
    let moved = false;
    for (const disk of disks) {
      grid.some(disk.x, disk.y, (other) => {
        moved = pushApart(other, disk, ORB_BREATHING) || moved;
        return false;
      });
      grid.add(disk);
    }
    if (!moved) return;
  }
}

/** Moves each orb that still covers an earlier one to the nearest free slot on a spiral around it. */
function repairOverlaps(disks: ReadonlyArray<Disk>) {
  const grid = new DiskGrid(cellSize(disks, ORB_GAP));
  for (const disk of disks) {
    const { x, y, radius } = disk;
    const phase = unit("slot", disk.id) * Math.PI * 2;
    const taken = (atX: number, atY: number) =>
      grid.some(
        atX,
        atY,
        (other) => Math.hypot(other.x - atX, other.y - atY) < other.radius + radius + ORB_GAP,
      );
    for (let slot = 1; taken(disk.x, disk.y); slot += 1) {
      const distance = (radius + 1) * Math.sqrt(slot);
      disk.x = x + Math.cos(phase + slot * GOLDEN_ANGLE) * distance;
      disk.y = y + Math.sin(phase + slot * GOLDEN_ANGLE) * distance;
    }
    grid.add(disk);
  }
}

/** A thread with its satellites, which all lie on the side that faces away from the hub. */
interface Family {
  readonly draft: LayoutDraft;
  /** From the thread. An angle of 0 points straight away from the hub. */
  readonly satellites: ReadonlyArray<{
    readonly family: Family;
    readonly distance: number;
    readonly angle: number;
  }>;
  /** How far it extends away from the hub, and to either side. */
  readonly reach: number;
  readonly halfWidth: number;
}

function familyOf(
  draft: LayoutDraft,
  childrenOf: ReadonlyMap<string, ReadonlyArray<LayoutDraft>>,
): Family {
  const families = (childrenOf.get(draft.id) ?? [])
    .toSorted(isThreadUrgent)
    .map((child) => familyOf(child, childrenOf));
  const satellites: Array<Family["satellites"][number]> = [];
  let reach = draft.radius;
  let halfWidth = draft.radius;
  let next = 0;
  while (next < families.length) {
    // Each arc takes as many as fit in half a turn, and the next one goes around it.
    let largest = 0;
    for (const { draft: child } of families.slice(next)) largest = Math.max(largest, child.radius);
    const distance = reach + largest + SATELLITE_GAP;
    const arc: Array<{ readonly family: Family; readonly width: number }> = [];
    let total = 0;
    for (const family of families.slice(next)) {
      const width = 2 * Math.asin(Math.min(1, (family.halfWidth + ORB_BREATHING) / distance));
      if (arc.length > 0 && total + width > Math.PI) break;
      arc.push({ family, width });
      total += width;
    }
    let angle = -total / 2;
    for (const { family, width } of arc) {
      const at = angle + width / 2;
      satellites.push({ family, distance, angle: at });
      angle += width;
      reach = Math.max(reach, distance + family.reach);
      halfWidth = Math.max(halfWidth, Math.abs(Math.sin(at)) * distance + family.halfWidth);
    }
    next += arc.length;
  }
  return { draft, satellites, reach, halfWidth };
}

interface Starburst {
  readonly hub: LayoutDraft;
  /** Around the hub, which is at 0, 0. */
  readonly disks: ReadonlyArray<Disk>;
  readonly radius: number;
}

function growStarburst(hub: LayoutDraft, members: ReadonlyArray<LayoutDraft>): Starburst {
  const memberIds = new Set(members.map(({ id }) => id));
  const childrenOf = new Map<string, LayoutDraft[]>();
  const tops: LayoutDraft[] = [];
  for (const draft of members) {
    // A thread whose parent is in another cluster takes a place around the hub of its own.
    if (draft.parentId !== null && memberIds.has(draft.parentId)) {
      pushTo(childrenOf, draft.parentId, draft);
    } else tops.push(draft);
  }

  const disks: Disk[] = [{ id: hub.id, radius: hub.radius, mass: Infinity, x: 0, y: 0 }];
  const place = ({ draft, satellites }: Family, x: number, y: number) => {
    disks.push({ id: draft.id, radius: draft.radius, mass: draft.radius ** 2, x, y });
    const away = Math.atan2(y, x);
    for (const { family, distance, angle } of satellites) {
      const turn = away + angle;
      place(family, x + Math.cos(turn) * distance, y + Math.sin(turn) * distance);
    }
  };

  const rotation = unit("rotation", hub.id) * Math.PI * 2;
  const stretch = 0.88 + unit("stretch", hub.id) * 0.24;
  let filled = (hub.radius + HUB_CLEARANCE) ** 2;
  let halo = false;
  for (const [index, draft] of tops.toSorted(isThreadUrgent).entries()) {
    const family = familyOf(draft, childrenOf);
    if (!halo && index > 0 && !LIVE.has(draft.state ?? "settled")) {
      halo = true;
      filled = (Math.sqrt(filled) + HALO_GAP) ** 2;
    }
    const { radius } = draft;
    const footprint =
      Math.max((radius + family.reach) / 2, Math.min(family.halfWidth, family.reach)) +
      THREAD_MARGIN;
    const area = footprint ** 2 / STARBURST_DENSITY;
    // A family lies outside its thread, so the thread sits on the inner side of the room they share.
    const middle = Math.sqrt(filled + area / 2) - (family.reach - radius) / 2;
    const distance =
      Math.max(hub.radius + HUB_CLEARANCE + radius, middle) + unit("jitter", draft.id) * 3;
    filled += area;
    const angle = rotation + index * GOLDEN_ANGLE + (unit("sway", draft.id) - 0.5) * (6 / distance);
    // Never closer to the hub than the clearance, however flat the ellipse is.
    const floor = hub.radius + ORB_BREATHING + radius;
    const x = Math.cos(angle) * distance * stretch;
    const y = Math.sin(angle) * distance * (2 - stretch);
    const scale = Math.max(1, floor / Math.hypot(x, y));
    place(family, x * scale, y * scale);
  }
  separateOrbs(disks, 6);
  repairOverlaps(disks);
  const radius = disks.reduce(
    (largest, disk) => Math.max(largest, Math.hypot(disk.x, disk.y) + disk.radius),
    0,
  );
  return { hub, disks, radius };
}

/** Disks that keep their places among each other while the whole group moves. */
interface Community {
  readonly id: string;
  readonly disks: ReadonlyArray<Disk>;
  /** The middle of the disks, in their own coordinates. */
  readonly centerX: number;
  readonly centerY: number;
  readonly radius: number;
}

function communityOf(id: string, disks: ReadonlyArray<Disk>): Community {
  const { x, y, width, height } = boundsOfOrbs(disks);
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  const radius = disks.reduce(
    (largest, disk) =>
      Math.max(largest, Math.hypot(disk.x - centerX, disk.y - centerY) + disk.radius),
    0,
  );
  return { id, disks, centerX, centerY, radius };
}

const clusterDisk = ({ hub, radius }: Starburst): Disk => ({
  id: hub.id,
  radius,
  mass: radius ** 2,
  x: 0,
  y: 0,
});

/** Stands a provider's accounts around its core, each as close as the ones beside it allow. */
function ringAccounts(core: LayoutDraft, starbursts: ReadonlyArray<Starburst>): Community {
  const own = starbursts.toSorted((a, b) => b.radius - a.radius || compareText(a.hub.id, b.hub.id));
  const nearest = own.map(({ radius }) => core.radius + radius + PROVIDER_CLEARANCE);
  let scale = 1;
  let turns: number[] = [];
  let total = Infinity;
  while (total > Math.PI * 2) {
    turns = own.map(({ radius }, index) => {
      if (own.length === 1) return 0;
      const beside = (index + 1) % own.length;
      const near = nearest[index]! * scale;
      const far = nearest[beside]! * scale;
      const apart = radius + own[beside]!.radius + CLUSTER_GAP;
      return Math.acos(clamp((near ** 2 + far ** 2 - apart ** 2) / (2 * near * far), -1, 1));
    });
    total = turns.reduce((sum, turn) => sum + turn, 0);
    if (total > Math.PI * 2) scale *= 1.06;
  }
  const spare = (Math.PI * 2 - total) / own.length;
  let angle = unit("rotation", core.id) * Math.PI * 2;
  const disks: Disk[] = [
    { id: core.id, radius: core.radius, mass: (core.radius * 6) ** 2, x: 0, y: 0 },
  ];
  for (const [index, starburst] of own.entries()) {
    const distance = nearest[index]! * scale;
    const disk = clusterDisk(starburst);
    disk.x = Math.cos(angle) * distance;
    disk.y = Math.sin(angle) * distance;
    disks.push(disk);
    angle += turns[index]! + spare;
  }
  return communityOf(core.id, disks);
}

/** Puts the largest community in the middle and each next one on the first free slot of a spiral. */
function spiralCommunities(communities: ReadonlyArray<Community>): ReadonlyArray<Disk> {
  const placed: Array<{ readonly x: number; readonly y: number; readonly radius: number }> = [];
  let reached = 0;
  for (const { disks, centerX, centerY, radius } of communities.toSorted(
    (a, b) => b.radius - a.radius || compareText(a.id, b.id),
  )) {
    const step = (radius + COMMUNITY_GAP / 2) * 0.5;
    // Smaller ones may fill gaps further in, though not all the way back to the middle.
    let slot = Math.floor((reached * 0.6) / step) ** 2;
    let x = 0;
    let y = 0;
    let taken = true;
    while (taken) {
      const angle = slot * GOLDEN_ANGLE;
      const atX = Math.cos(angle) * step * Math.sqrt(slot) * 1.32;
      const atY = Math.sin(angle) * step * Math.sqrt(slot) * 0.88;
      taken = placed.some(
        (other) => Math.hypot(other.x - atX, other.y - atY) < other.radius + radius + COMMUNITY_GAP,
      );
      x = atX;
      y = atY;
      slot += 1;
    }
    placed.push({ x, y, radius });
    reached = Math.max(reached, Math.hypot(x, y));
    for (const disk of disks) {
      disk.x += x - centerX;
      disk.y += y - centerY;
    }
  }
  return communities.flatMap(({ disks }) => disks);
}

/** Pulls clusters that hand each other work a little closer. */
function attractLinked(
  disks: ReadonlyMap<string, Disk>,
  edges: ReadonlyArray<MapEdge>,
  clusterIdOf: ReadonlyMap<string, string | null>,
) {
  const links = new Map<string, { a: Disk; b: Disk; count: number }>();
  for (const { from, to, kind } of edges) {
    if (kind === "membership") continue;
    const [first, second] = [clusterIdOf.get(from), clusterIdOf.get(to)].sort();
    if (!first || !second || first === second) continue;
    const id = `${first}|${second}`;
    const link = links.get(id);
    if (link) link.count += 1;
    else links.set(id, { a: disks.get(first)!, b: disks.get(second)!, count: 1 });
  }
  for (const [, { a, b, count }] of [...links].sort(([x], [y]) => compareText(x, y))) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const distance = Math.hypot(dx, dy);
    const free = distance - a.radius - b.radius - CLUSTER_GAP;
    if (free <= 0) continue;
    const pull = (free * Math.min(0.3, 0.1 + count * 0.04)) / distance;
    const shareA = b.mass / (a.mass + b.mass);
    a.x += dx * pull * shareA;
    a.y += dy * pull * shareA;
    b.x -= dx * pull * (1 - shareA);
    b.y -= dy * pull * (1 - shareA);
  }
}

export function placeConstellationOrbs({
  drafts,
  edges,
  hubs,
  membersOf,
}: LayoutGraph): ReadonlyMap<string, Disk> {
  const starbursts = hubs.map((hub) => growStarburst(hub, membersOf.get(hub.id) ?? []));
  const cores = drafts.filter(({ kind }) => kind === "provider");
  const communities =
    cores.length > 0
      ? cores.map((core) =>
          ringAccounts(
            core,
            starbursts.filter(({ hub }) => hub.parentId === core.id),
          ),
        )
      : starbursts.map((starburst) => communityOf(starburst.hub.id, [clusterDisk(starburst)]));
  const bodies = spiralCommunities(communities);
  const bodyById = new Map(bodies.map((body) => [body.id, body]));

  attractLinked(bodyById, edges, new Map(drafts.map(({ id, clusterId }) => [id, clusterId])));
  const coreIds = new Set(cores.map(({ id }) => id));
  for (let pass = 0; pass < 4; pass += 1) {
    let moved = false;
    for (const [index, a] of bodies.entries()) {
      for (let other = index + 1; other < bodies.length; other += 1) {
        const b = bodies[other]!;
        const gap = coreIds.has(a.id) || coreIds.has(b.id) ? PROVIDER_CLEARANCE : CLUSTER_GAP;
        moved = pushApart(a, b, gap) || moved;
      }
    }
    if (!moved) break;
  }

  // Hubs come first, so the repair moves a thread out of the way of a hub and not the other way.
  const orbs: Disk[] = cores.map(({ id, radius }) => {
    const { x, y } = bodyById.get(id)!;
    return { id, radius, mass: Infinity, x, y };
  });
  const threads: Disk[] = [];
  for (const { hub, disks } of starbursts) {
    const { x, y } = bodyById.get(hub.id)!;
    for (const disk of disks) {
      disk.x += x;
      disk.y += y;
      (disk.id === hub.id ? orbs : threads).push(disk);
    }
  }
  orbs.push(...threads);
  repairOverlaps(orbs);
  return new Map(orbs.map((orb) => [orb.id, orb]));
}
