import type { ReactNode } from "react";

export type Id = string;

export type Compass = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

export interface Glyph {
  position?: Compass;
  content: ReactNode;
  color?: string;
  textColor?: string;
}

export type DashStyle = "solid" | "dashed" | "dotted" | number[];

export interface FlowOptions {
  /** World units per second. */
  speed?: number;
  glyph?: "dot" | "arrow";
}

export interface LinkStyle {
  color?: string;
  width?: number;
  dash?: DashStyle;
  flow?: boolean | FlowOptions;
  arrow?: "none" | "end" | "start" | "both";
  /** 0 = straight, 1 = strongly bowed. */
  curve?: number;
  label?: string;
}

export interface NodeProps {
  id: Id;
  label?: string;
  sublabel?: string;
  /** Any ReactNode (rendered with `color` = iconColor) or an image URL. */
  icon?: ReactNode | string;
  color?: string;
  iconColor?: string;
  /** Radius in world units at depth 0. */
  size?: number;
  glyphs?: Glyph[];
  data?: unknown;
}

export type ComboArrange = "concentric" | "grid" | "lens" | "circle";
export type ComboShape = "circle" | "rectangle";

export interface ComboOpenStyle {
  fill?: string;
  border?: { color?: string; width?: number; dash?: number[] | "solid" | "dashed" };
}

export interface ComboProps extends NodeProps {
  arrange?: ComboArrange;
  shape?: ComboShape;
  openStyle?: ComboOpenStyle;
}

export interface LinkProps {
  id: Id;
  from: Id;
  to: Id;
  style?: LinkStyle;
  label?: string;
  data?: unknown;
}

export interface NodeItem {
  kind: "node";
  id: Id;
  parentId: Id | null;
  props: NodeProps;
}

export interface ComboItem {
  kind: "combo";
  id: Id;
  parentId: Id | null;
  props: ComboProps;
  open: boolean;
  /** Routes open/close requests to the owning <Combo> so controlled and uncontrolled both work. */
  requestOpen: (open: boolean) => void;
}

export interface LinkItem {
  kind: "link";
  id: Id;
  from: Id;
  to: Id;
  props: LinkProps;
}

export type Item = NodeItem | ComboItem;

export interface Store {
  items: Map<Id, Item>;
  links: Map<Id, LinkItem>;
  childrenOf: Map<Id | null, Id[]>;
}

const noop = () => {};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function isElementLike(v: unknown): v is { type: unknown; key: unknown; props: Record<string, unknown> } {
  return v !== null && typeof v === "object" && "$$typeof" in v && "props" in v;
}

/**
 * Bounded structural equality. Callers re-render with fresh `icon`, `glyphs` and `style`
 * objects every time; treating those as unchanged keeps unrelated renders from rippling
 * into the chart.
 */
export function similar(a: unknown, b: unknown, depth = 3): boolean {
  if (Object.is(a, b)) return true;
  if (depth <= 0) return false;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => similar(v, b[i], depth - 1));
  if (isElementLike(a) && isElementLike(b))
    return a.type === b.type && a.key === b.key && similar(a.props, b.props, depth - 1);
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => k in b && similar(a[k], b[k], depth - 1));
  }
  return false;
}

function structuralKeyOfItem(item: Item): string {
  const p = item.props;
  if (item.kind === "node") return `n|${item.parentId}|${p.size ?? ""}`;
  const c = item.props as ComboProps;
  return `c|${item.parentId}|${item.open}|${c.size ?? ""}|${c.arrange ?? ""}|${c.shape ?? ""}`;
}

/**
 * Mutable, normalized chart store. Components register into it; the chart derives
 * everything else from it. `structureVersion` only moves when something that affects
 * visibility or layout changes, so style-only prop churn never triggers a relayout.
 */
export class ChartStore implements Store {
  items = new Map<Id, Item>();
  links = new Map<Id, LinkItem>();
  childrenOf = new Map<Id | null, Id[]>();
  version = 0;
  structureVersion = 0;
  private listeners = new Set<() => void>();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getVersion = () => this.version;

  // Synchronous on purpose: registrations happen in layout effects, and React batches
  // sync updates scheduled there into one render before paint.
  private emit(structural: boolean) {
    this.version++;
    if (structural) this.structureVersion++;
    for (const fn of this.listeners) fn();
  }

  private attach(id: Id, parentId: Id | null) {
    let list = this.childrenOf.get(parentId);
    if (!list) this.childrenOf.set(parentId, (list = []));
    if (!list.includes(id)) list.push(id);
  }

  private detach(id: Id, parentId: Id | null) {
    const list = this.childrenOf.get(parentId);
    if (!list) return;
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
    if (list.length === 0) this.childrenOf.delete(parentId);
  }

  upsertNode(props: NodeProps, parentId: Id | null = null) {
    this.upsertItem({ kind: "node", id: props.id, parentId, props });
  }

  upsertCombo(
    props: ComboProps,
    parentId: Id | null = null,
    open = false,
    requestOpen: (open: boolean) => void = noop,
  ) {
    this.upsertItem({ kind: "combo", id: props.id, parentId, props, open, requestOpen });
  }

  private upsertItem(item: Item) {
    const prev = this.items.get(item.id);
    if (prev && prev.parentId !== item.parentId) this.detach(item.id, prev.parentId);
    this.attach(item.id, item.parentId);
    const structural =
      !prev || prev.kind !== item.kind || structuralKeyOfItem(prev) !== structuralKeyOfItem(item);
    if (!structural && similar(prev.props, item.props)) {
      // Keep the old item so memoized views see no change. Only the open callback can
      // differ here, and <Combo> keeps that stable.
      if (prev.kind === "combo" && item.kind === "combo") prev.requestOpen = item.requestOpen;
      return;
    }
    this.items.set(item.id, item);
    this.emit(structural);
  }

  removeItem(id: Id) {
    const prev = this.items.get(id);
    if (!prev) return;
    this.items.delete(id);
    this.detach(id, prev.parentId);
    this.emit(true);
  }

  upsertLink(props: LinkProps) {
    const prev = this.links.get(props.id);
    const structural = !prev || prev.from !== props.from || prev.to !== props.to;
    if (!structural && similar(prev.props, props)) return;
    this.links.set(props.id, { kind: "link", id: props.id, from: props.from, to: props.to, props });
    this.emit(structural);
  }

  removeLink(id: Id) {
    if (!this.links.delete(id)) return;
    this.emit(true);
  }
}

export function ancestorsOf(store: Store, id: Id): Id[] {
  const out: Id[] = [];
  const seen = new Set<Id>();
  let cur = store.items.get(id)?.parentId ?? null;
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = store.items.get(cur)?.parentId ?? null;
  }
  return out;
}

export function descendantsOf(store: Store, id: Id): Id[] {
  const out: Id[] = [];
  const stack = [...(store.childrenOf.get(id) ?? [])];
  while (stack.length) {
    const cur = stack.pop()!;
    if (!store.items.has(cur)) continue;
    out.push(cur);
    stack.push(...(store.childrenOf.get(cur) ?? []));
  }
  return out;
}

export function leafDescendants(store: Store, id: Id): Id[] {
  const item = store.items.get(id);
  if (!item) return [];
  if (item.kind === "node") return [id];
  return descendantsOf(store, id).filter((d) => store.items.get(d)?.kind === "node");
}

/** Items whose parent is missing from the store are treated as top-level. */
export function rootsOf(store: Store): Id[] {
  const roots: Id[] = [];
  for (const [parent, kids] of store.childrenOf) {
    if (parent === null) roots.push(...kids);
    else if (!store.items.has(parent)) roots.push(...kids);
  }
  return roots.filter((id) => store.items.has(id));
}

export interface Visibility {
  /** Every item id -> the id that visually stands in for it. */
  rep: Map<Id, Id>;
  /** Visible items in paint order: parents before children, depth-first. */
  visible: Id[];
  visibleSet: Set<Id>;
  depth: Map<Id, number>;
}

/** A node's representative is its outermost closed ancestor combo, else itself. */
export function resolveVisible(store: Store): Visibility {
  const rep = new Map<Id, Id>();
  const visible: Id[] = [];
  const depth = new Map<Id, number>();

  const walk = (id: Id, d: number, closedAncestor: Id | null) => {
    const item = store.items.get(id);
    if (!item) return;
    depth.set(id, d);
    rep.set(id, closedAncestor ?? id);
    if (closedAncestor === null) visible.push(id);
    const hiddenBelow = closedAncestor ?? (item.kind === "combo" && !item.open ? id : null);
    for (const child of store.childrenOf.get(id) ?? []) walk(child, d + 1, hiddenBelow);
  };
  for (const root of rootsOf(store)) walk(root, 0, null);

  return { rep, visible, visibleSet: new Set(visible), depth };
}

export interface NormalVisibleLink {
  kind: "link";
  id: Id;
  from: Id;
  to: Id;
  link: LinkItem;
}

export interface SummaryVisibleLink {
  kind: "summary";
  id: Id;
  from: Id;
  to: Id;
  links: LinkItem[];
  count: number;
  /** True when the carried links run in both directions between the two ends. */
  bidirectional: boolean;
}

export type VisibleLink = NormalVisibleLink | SummaryVisibleLink;

export function summaryLinkId(a: Id, b: Id): Id {
  return a < b ? `summary:${a}|${b}` : `summary:${b}|${a}`;
}

/**
 * Maps link endpoints through `rep`, drops links that collapse onto one representative,
 * and groups the rest by unordered endpoint pair. A group of exactly one link whose
 * endpoints are both still visible as themselves stays a normal link; everything else
 * becomes a summary link.
 */
export function aggregateLinks(store: Store, rep: Map<Id, Id>): VisibleLink[] {
  const groups = new Map<string, { a: Id; b: Id; links: LinkItem[] }>();
  for (const link of store.links.values()) {
    const a = rep.get(link.from);
    const b = rep.get(link.to);
    if (a === undefined || b === undefined || a === b) continue;
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const key = `${lo}|${hi}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { a: lo, b: hi, links: [] }));
    g.links.push(link);
  }

  const out: VisibleLink[] = [];
  for (const g of groups.values()) {
    const only = g.links.length === 1 ? g.links[0]! : null;
    if (only && rep.get(only.from) === only.from && rep.get(only.to) === only.to) {
      out.push({ kind: "link", id: only.id, from: only.from, to: only.to, link: only });
    } else {
      // Orient the summary like its first link so directed styles (arrows) stay meaningful.
      const first = g.links[0]!;
      const from = rep.get(first.from)!;
      const to = rep.get(first.to)!;
      out.push({
        kind: "summary",
        id: summaryLinkId(g.a, g.b),
        from,
        to,
        links: g.links,
        count: g.links.length,
        bidirectional: g.links.some((l) => rep.get(l.from) !== from),
      });
    }
  }
  return out;
}

export interface ChartModel {
  store: Store;
  visibility: Visibility;
  links: VisibleLink[];
  /** Visible link id -> the visible link it belongs to, for original ids too. */
  linkOwner: Map<Id, Id>;
  degree: Map<Id, number>;
  adjacency: Map<Id, Set<Id>>;
}

export function deriveModel(store: Store): ChartModel {
  const visibility = resolveVisible(store);
  const links = aggregateLinks(store, visibility.rep);
  const linkOwner = new Map<Id, Id>();
  const degree = new Map<Id, number>();
  const adjacency = new Map<Id, Set<Id>>();
  const connect = (a: Id, b: Id) => {
    let s = adjacency.get(a);
    if (!s) adjacency.set(a, (s = new Set()));
    s.add(b);
  };
  for (const l of links) {
    linkOwner.set(l.id, l.id);
    if (l.kind === "summary") for (const orig of l.links) linkOwner.set(orig.id, l.id);
    degree.set(l.from, (degree.get(l.from) ?? 0) + 1);
    degree.set(l.to, (degree.get(l.to) ?? 0) + 1);
    connect(l.from, l.to);
    connect(l.to, l.from);
  }
  return { store, visibility, links, linkOwner, degree, adjacency };
}
