import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import type { ChartModel, ComboArrange, ComboProps, Id, Store } from "./model";

export type TopArrange = "organic" | "grid" | "circle";

export interface LayoutConfig {
  nodeRadius: number;
  comboRadius: number;
  /** Content inside an open combo is drawn this much smaller per nesting level. */
  childScale: number;
  gap: number;
  padding: number;
  /** Height of the two label lines under an item, at scale 1. */
  labelHeight: number;
  margin: number;
}

export const defaultLayoutConfig: LayoutConfig = {
  nodeRadius: 24,
  comboRadius: 26,
  childScale: 0.62,
  gap: 26,
  padding: 20,
  labelHeight: 30,
  margin: 26,
};

export interface Box {
  x: number;
  y: number;
  r: number;
  /** Content scale for icon, label and glyphs. */
  s: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface LayoutInput {
  store: Store;
  model: ChartModel;
  arrange?: TopArrange;
  /** Current absolute positions, used to seed the force layout for stability. */
  prev?: ReadonlyMap<Id, Point>;
  /** Top-level ids that must not move (e.g. the combo that was just toggled). */
  anchors?: ReadonlySet<Id>;
  /** User-dragged positions: absolute for top-level items, parent-relative for nested ones. */
  pins?: ReadonlyMap<Id, Point>;
  /** Starting alpha for a seeded force run; raise it for sweeping changes. */
  energy?: number;
  config?: Partial<LayoutConfig>;
}

interface Sized {
  id: Id;
  r: number;
  /** Spacing radius: circle plus half the label that hangs below it. */
  f: number;
  deg: number;
  /** Previous angle around the parent centre, when known; keeps rings from reshuffling. */
  pa?: number;
}

interface Measured {
  r: number;
  s: number;
  local: Map<Id, Point>;
}

const TAU = Math.PI * 2;

function ringAngles(items: Sized[], gap: number): number[] {
  const widths = items.map((it) => 2 * it.f + gap);
  const total = widths.reduce((a, b) => a + b, 0);
  const out: number[] = [];
  let acc = 0;
  for (const w of widths) {
    out.push(-Math.PI / 2 + ((acc + w / 2) / total) * TAU);
    acc += w;
  }
  return out;
}

/**
 * Places a ring of items, ordered and rotated to match their previous angles when known,
 * so reopening or resizing a combo rotates its ring instead of shuffling it.
 */
function placeRing(ring: Sized[], R: number, gap: number, out: Map<Id, Point>) {
  const order = [...ring].sort((a, b) => (a.pa ?? Infinity) - (b.pa ?? Infinity));
  const angles = ringAngles(order, gap);
  let sx = 0;
  let sy = 0;
  order.forEach((it, i) => {
    if (it.pa === undefined) return;
    sx += Math.cos(it.pa - angles[i]!);
    sy += Math.sin(it.pa - angles[i]!);
  });
  const rot = sx || sy ? Math.atan2(sy, sx) : 0;
  order.forEach((it, i) => {
    const a = angles[i]! + rot;
    out.set(it.id, { x: R * Math.cos(a), y: R * Math.sin(a) });
  });
}

export function arrangeConcentric(items: Sized[], gap: number): Map<Id, Point> {
  const out = new Map<Id, Point>();
  if (!items.length) return out;
  const sorted = [...items].sort((a, b) => b.r - a.r || b.deg - a.deg);
  // A centre slot only pays off when one item dominates or there are enough items to
  // fill rings; a few peers read better (and pack tighter) as a single ring.
  const dominant = sorted.length > 1 && sorted[0]!.r > sorted[1]!.r * 1.25;
  if (!dominant && sorted.length > 1 && sorted.length <= 6) return arrangeCircle(sorted, gap);
  const [first, ...rest] = sorted;
  out.set(first!.id, { x: 0, y: 0 });
  let inner = first!.f;
  while (rest.length) {
    const fmax = rest[0]!.f;
    const R = inner + gap + fmax;
    const capacity = TAU * R;
    const ring: Sized[] = [];
    let used = 0;
    while (rest.length) {
      const w = 2 * rest[0]!.f + gap;
      if (ring.length && used + w > capacity) break;
      used += w;
      ring.push(rest.shift()!);
    }
    placeRing(ring, R, gap, out);
    inner = R + fmax;
  }
  return out;
}

export function arrangeCircle(items: Sized[], gap: number): Map<Id, Point> {
  const out = new Map<Id, Point>();
  if (items.length === 1) out.set(items[0]!.id, { x: 0, y: 0 });
  if (items.length <= 1) return out;
  const fmax = Math.max(...items.map((i) => i.f));
  const circumference = items.reduce((a, it) => a + 2 * it.f + gap, 0);
  const R = Math.max(circumference / TAU, (fmax + gap / 2) / Math.sin(Math.PI / items.length));
  placeRing(items, R, gap, out);
  return out;
}

export function arrangeGrid(items: Sized[], gap: number): Map<Id, Point> {
  const out = new Map<Id, Point>();
  if (!items.length) return out;
  const cols = Math.ceil(Math.sqrt(items.length));
  const rows = Math.ceil(items.length / cols);
  const colW = new Array<number>(cols).fill(0);
  const rowH = new Array<number>(rows).fill(0);
  items.forEach((it, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    colW[c] = Math.max(colW[c]!, 2 * it.f + gap);
    rowH[r] = Math.max(rowH[r]!, 2 * it.f + gap);
  });
  const offsets = (sizes: number[]) => {
    const total = sizes.reduce((a, b) => a + b, 0);
    let acc = -total / 2;
    return sizes.map((s) => {
      const mid = acc + s / 2;
      acc += s;
      return mid;
    });
  };
  const xs = offsets(colW);
  const ys = offsets(rowH);
  items.forEach((it, i) => out.set(it.id, { x: xs[i % cols]!, y: ys[Math.floor(i / cols)]! }));
  return out;
}

/** Sunflower packing with the most connected items nearest the centre. */
export function arrangeLens(items: Sized[], gap: number): Map<Id, Point> {
  const out = new Map<Id, Point>();
  if (!items.length) return out;
  const sorted = [...items].sort((a, b) => b.deg - a.deg || b.r - a.r);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const unit = sorted.map((_, i) => {
    const rad = Math.sqrt(i);
    const a = i * golden - Math.PI / 2;
    return { x: rad * Math.cos(a), y: rad * Math.sin(a) };
  });
  // Scale the unit spiral so its closest pair is exactly one cell apart.
  let minD = Infinity;
  for (let i = 0; i < unit.length; i++)
    for (let j = i + 1; j < unit.length; j++)
      minD = Math.min(minD, Math.hypot(unit[i]!.x - unit[j]!.x, unit[i]!.y - unit[j]!.y));
  const cell = 2 * Math.max(...items.map((i) => i.f)) + gap;
  const c = Number.isFinite(minD) ? cell / minD : 0;
  sorted.forEach((it, i) => out.set(it.id, { x: unit[i]!.x * c, y: unit[i]!.y * c }));
  return out;
}

const arrangers: Record<ComboArrange, (items: Sized[], gap: number) => Map<Id, Point>> = {
  concentric: arrangeConcentric,
  circle: arrangeCircle,
  grid: arrangeGrid,
  lens: arrangeLens,
};

function recentre(local: Map<Id, Point>, sized: Sized[]) {
  if (local.size < 2) return;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const it of sized) {
    const p = local.get(it.id)!;
    minX = Math.min(minX, p.x - it.r);
    maxX = Math.max(maxX, p.x + it.r);
    minY = Math.min(minY, p.y - it.r);
    maxY = Math.max(maxY, p.y + it.f * 2 - it.r);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  for (const p of local.values()) {
    p.x -= cx;
    p.y -= cy;
  }
}

/** Radius of a circle centred on the origin that contains every child and its label. */
export function enclosingRadius(local: ReadonlyMap<Id, Point>, sized: Sized[]): number {
  let R = 0;
  for (const it of sized) {
    const p = local.get(it.id);
    if (!p) continue;
    const label = 2 * (it.f - it.r);
    R = Math.max(R, Math.hypot(p.x, p.y) + it.r, Math.hypot(p.x, p.y + it.r + label));
  }
  return R;
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SimNode extends SimulationNodeDatum {
  id: Id;
  r: number;
}

function topLevelOf(store: Store, id: Id): Id {
  let cur = id;
  for (;;) {
    const parent = store.items.get(cur)?.parentId ?? null;
    if (parent === null || !store.items.has(parent)) return cur;
    cur = parent;
  }
}

function forceArrange(roots: Sized[], input: LayoutInput, cfg: LayoutConfig): Map<Id, Point> {
  const { store, model, prev, anchors, pins } = input;
  const nodes: SimNode[] = roots.map((it) => {
    const n: SimNode = { id: it.id, r: it.r };
    const seed = pins?.get(it.id) ?? prev?.get(it.id);
    if (seed) {
      n.x = seed.x;
      n.y = seed.y;
    }
    if (pins?.has(it.id) || (anchors?.has(it.id) && seed)) {
      n.fx = seed!.x;
      n.fy = seed!.y;
    }
    return n;
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const seeded = nodes.some((n) => n.x !== undefined);

  const pairs = new Map<string, SimulationLinkDatum<SimNode> & { count: number }>();
  for (const l of model.links) {
    const a = topLevelOf(store, l.from);
    const b = topLevelOf(store, l.to);
    if (a === b || !byId.has(a) || !byId.has(b)) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const p = pairs.get(key);
    if (p) p.count++;
    else pairs.set(key, { source: a, target: b, count: 1 });
  }

  const sim = forceSimulation<SimNode>(nodes)
    .randomSource(mulberry32(7))
    .force(
      "charge",
      forceManyBody<SimNode>()
        .strength((n) => -260 - n.r * 3)
        .distanceMax(1400),
    )
    .force(
      "link",
      forceLink<SimNode, SimulationLinkDatum<SimNode>>([...pairs.values()])
        .id((n) => n.id)
        .distance((l) => (l.source as SimNode).r + (l.target as SimNode).r + 120)
        .strength(0.12),
    )
    .force(
      "collide",
      forceCollide<SimNode>((n) => n.r + cfg.labelHeight * 0.5 + cfg.margin)
        .strength(1)
        .iterations(3),
    )
    .force("center", forceCenter(0, 0).strength(0.4))
    .stop();

  // Seeded runs start cool so already-placed items only move as much as they must.
  sim.alpha(seeded ? (input.energy ?? 0.3) : 1);
  for (let i = 0; i < 300 && sim.alpha() >= sim.alphaMin(); i++) sim.tick();

  const out = new Map<Id, Point>();
  for (const n of nodes) out.set(n.id, { x: n.x ?? 0, y: n.y ?? 0 });
  return out;
}

function arrangeTop(roots: Sized[], input: LayoutInput, cfg: LayoutConfig): Map<Id, Point> {
  const arrange = input.arrange ?? "organic";
  if (arrange === "grid") return arrangeGrid(roots, cfg.gap * 2);
  if (arrange === "circle") return arrangeCircle(roots, cfg.gap * 2);
  return forceArrange(roots, input, cfg);
}

/**
 * Bottom-up layout. Leaves and closed combos have fixed radii; an open combo arranges
 * its visible children in local coordinates and wraps them. Top-level items are then
 * placed with d3-force (seeded from `prev`), and absolute positions are composed down.
 */
export function computeLayout(input: LayoutInput): Map<Id, Box> {
  const cfg = { ...defaultLayoutConfig, ...input.config };
  const { store, model } = input;
  const { visibleSet } = model.visibility;
  const measured = new Map<Id, Measured>();

  const sizedOf = (id: Id, m: Measured, s: number, parent?: Id): Sized => {
    const sized: Sized = { id, r: m.r, f: m.r + cfg.labelHeight * s * 0.5, deg: model.degree.get(id) ?? 0 };
    const pp = parent !== undefined ? input.prev?.get(parent) : undefined;
    const pk = input.prev?.get(id);
    if (pp && pk && Math.hypot(pk.x - pp.x, pk.y - pp.y) > 1) sized.pa = Math.atan2(pk.y - pp.y, pk.x - pp.x);
    return sized;
  };

  const measure = (id: Id, depth: number): Measured => {
    const item = store.items.get(id)!;
    const s = Math.pow(cfg.childScale, depth);
    let m: Measured;
    if (item.kind === "node") {
      m = { r: (item.props.size ?? cfg.nodeRadius) * s, s, local: new Map() };
    } else if (!item.open) {
      m = { r: (item.props.size ?? cfg.comboRadius) * s, s, local: new Map() };
    } else {
      const kids = (store.childrenOf.get(id) ?? []).filter((c) => visibleSet.has(c));
      const childScale = Math.pow(cfg.childScale, depth + 1);
      const sized = kids.map((k) => sizedOf(k, measure(k, depth + 1), childScale, id));
      const arrange = (item.props as ComboProps).arrange ?? "concentric";
      const local = arrangers[arrange](sized, cfg.gap * childScale);
      if (arrange !== "concentric") recentre(local, sized);
      for (const k of kids) {
        const pin = input.pins?.get(k);
        if (pin) local.set(k, { ...pin });
      }
      const inner = sized.length ? enclosingRadius(local, sized) : cfg.comboRadius * s;
      m = { r: inner + cfg.padding * s, s, local };
    }
    measured.set(id, m);
    return m;
  };

  const roots = model.visibility.visible.filter((id) => (model.visibility.depth.get(id) ?? 0) === 0);
  const rootSized = roots.map((id) => sizedOf(id, measure(id, 0), 1));
  const top = arrangeTop(rootSized, input, cfg);

  const out = new Map<Id, Box>();
  const place = (id: Id, x: number, y: number) => {
    const m = measured.get(id)!;
    out.set(id, { x, y, r: m.r, s: m.s });
    for (const [kid, p] of m.local) place(kid, x + p.x, y + p.y);
  };
  for (const id of roots) {
    const p = top.get(id) ?? { x: 0, y: 0 };
    place(id, p.x, p.y);
  }
  return out;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Bounding box of the given boxes, including the label that hangs below each one. */
export function boundsOf(boxes: Iterable<Box>, labelHeight = defaultLayoutConfig.labelHeight): Bounds | null {
  let b: Bounds | null = null;
  for (const box of boxes) {
    const bottom = box.y + box.r + labelHeight * box.s + 4 * box.s;
    if (!b) b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    b.minX = Math.min(b.minX, box.x - box.r);
    b.maxX = Math.max(b.maxX, box.x + box.r);
    b.minY = Math.min(b.minY, box.y - box.r);
    b.maxY = Math.max(b.maxY, bottom);
  }
  return b;
}
