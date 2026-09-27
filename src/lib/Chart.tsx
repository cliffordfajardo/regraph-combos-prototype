import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { Animator, resolveEasing, type Camera, type Easing, type EasingName, type Geo } from "./animate";
import { ChartContext, ParentProvider } from "./components";
import {
  boundsOf,
  computeLayout,
  defaultLayoutConfig,
  type Box,
  type Bounds,
  type LayoutConfig,
  type Point,
  type TopArrange,
} from "./layout";
import {
  ancestorsOf,
  ChartStore,
  deriveModel,
  descendantsOf,
  leafDescendants,
  type ChartModel,
  type Id,
  type Item,
  type LinkProps,
  type LinkStyle,
  type VisibleLink,
} from "./model";
import {
  ComboBackground,
  Halo,
  ItemBody,
  ItemGlyphs,
  ItemLabel,
  LinkView,
  type ResolvedLinkStyle,
} from "./views";

export interface SummaryLinkInfo {
  id: Id;
  from: Id;
  to: Id;
  links: LinkProps[];
  count: number;
  bidirectional: boolean;
}

export interface FitOptions {
  /** Screen-space padding in px. */
  padding?: number;
  animate?: boolean;
  maxZoom?: number;
}

export interface ChartHandle {
  fit(ids?: Id[], opts?: FitOptions): void;
  zoomTo(level: number): void;
  openAll(): void;
  closeAll(): void;
  getModel(): ChartModel;
}

export interface ItemEventInfo {
  id: Id;
  kind: "node" | "combo" | "link";
  shiftKey: boolean;
}

export interface Highlight {
  nodes?: Iterable<Id>;
  links?: Iterable<Id>;
}

export interface ChartProps {
  children?: ReactNode;
  ref?: Ref<ChartHandle>;
  arrange?: TopArrange;
  linkDefaults?: LinkStyle;
  summaryLink?: (s: SummaryLinkInfo) => LinkStyle;
  selection?: readonly Id[];
  defaultSelection?: readonly Id[];
  onSelectionChange?: (ids: Id[]) => void;
  focus?: "neighbours" | "none";
  highlight?: Highlight | null;
  zoomOnOpen?: boolean;
  animation?: { duration?: number; easing?: EasingName | Easing };
  layout?: Partial<LayoutConfig>;
  onItemClick?: (info: ItemEventInfo) => void;
  onItemDoubleClick?: (info: ItemEventInfo) => void;
  onBackgroundClick?: () => void;
  /** Fires after each structural change (open/close, items added or removed). */
  onModelChange?: (model: ChartModel) => void;
  style?: CSSProperties;
  className?: string;
  "aria-label"?: string;
}

const BASE_LINK_STYLE: ResolvedLinkStyle = {
  color: "#9db8dc",
  width: 1.4,
  dash: "dashed",
  flow: false,
  arrow: "none",
  curve: 0,
};

function resolveStyle(...layers: (LinkStyle | undefined)[]): ResolvedLinkStyle {
  const merged: LinkStyle = {};
  for (const l of layers) if (l) Object.assign(merged, l);
  const flow = merged.flow;
  return {
    ...BASE_LINK_STYLE,
    ...merged,
    flow: flow
      ? {
          speed: typeof flow === "object" ? (flow.speed ?? 36) : 36,
          glyph: (typeof flow === "object" && flow.glyph) || "dot",
        }
      : false,
  } as ResolvedLinkStyle;
}

function defaultSummaryStyle(s: SummaryLinkInfo, base: LinkStyle | undefined): LinkStyle {
  const w = base?.width ?? BASE_LINK_STYLE.width;
  return {
    width: w * (1 + Math.log(s.count) * 0.9),
    label: s.count > 1 ? String(s.count) : undefined,
    arrow: base?.arrow && base.arrow !== "none" && s.bidirectional ? "both" : base?.arrow,
  };
}

interface Snapshot {
  item: Item;
  depth: number;
}

const LOD_DEPTHS = [0, 1, 2, 3, 4, 5];

export function fitCamera(b: Bounds, w: number, h: number, padding: number, maxZoom: number): Camera {
  const bw = Math.max(b.maxX - b.minX, 1);
  const bh = Math.max(b.maxY - b.minY, 1);
  const k = Math.max(0.05, Math.min(maxZoom, (w - 2 * padding) / bw, (h - 2 * padding) / bh));
  return { k, x: w / 2 - k * ((b.minX + b.maxX) / 2), y: h / 2 - k * ((b.minY + b.maxY) / 2) };
}

function useControllable<T>(value: T | undefined, initial: T, onChange?: (v: T) => void) {
  const [inner, setInner] = useState(initial);
  const current = value !== undefined ? value : inner;
  const set = (next: T) => {
    if (value === undefined) setInner(next);
    onChange?.(next);
  };
  return [current, set] as const;
}

export function Chart(props: ChartProps) {
  const {
    children,
    arrange = "organic",
    linkDefaults,
    summaryLink,
    focus = "none",
    highlight,
    zoomOnOpen = true,
    animation,
    onItemClick,
    onItemDoubleClick,
    onBackgroundClick,
    onModelChange,
    style,
    className,
  } = props;

  const [store] = useState(() => new ChartStore());
  const [animator] = useState(() => new Animator());
  const ctx = useMemo(() => ({ store }), [store]);
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  const structureVersion = store.structureVersion;
  // The store mutates in place, so its structure version is the cache key.
  const model = useMemo(() => deriveModel(store), [store, structureVersion]);

  const [selection, setSelection] = useControllable<readonly Id[]>(
    props.selection,
    props.defaultSelection ?? [],
    props.onSelectionChange as ((v: readonly Id[]) => void) | undefined,
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const viewportRef = useRef<SVGGElement>(null);
  const chipRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  const layoutConfig = useMemo(
    () => ({ ...defaultLayoutConfig, ...props.layout }),
    [JSON.stringify(props.layout ?? {})],
  );
  const duration = animation?.duration ?? 650;
  const easing = useMemo(() => resolveEasing(animation?.easing), [animation?.easing]);

  const prevOpenRef = useRef<Set<Id>>(new Set());
  const pinsRef = useRef(new Map<Id, Point & { parent: Id | null }>());

  const layoutResult = useMemo(() => {
    const openNow = new Set<Id>();
    for (const id of model.visibility.visible) {
      const it = store.items.get(id);
      if (it?.kind === "combo" && it.open) openNow.add(id);
    }
    const prevOpen = prevOpenRef.current;
    const opened = [...openNow].filter((id) => !prevOpen.has(id));
    const closed = [...prevOpen].filter((id) => !openNow.has(id) && store.items.has(id));

    const changedTops = new Set<Id>();
    for (const id of [...opened, ...closed]) {
      const chain = ancestorsOf(store, id);
      changedTops.add(chain.length ? chain[chain.length - 1]! : id);
    }
    // Hold a single toggled combo still so its neighbours make room around it; when
    // many change at once (open all), everything must be free to move.
    const anchors = changedTops.size === 1 ? changedTops : new Set<Id>();
    const energy = changedTops.size > 1 ? 0.8 : undefined;
    const prev = new Map<Id, Point>();
    for (const id of model.visibility.visible) {
      const g = animator.targetOf(id);
      if (g && g.o > 0) prev.set(id, { x: g.x, y: g.y });
    }
    const pins = new Map<Id, Point>();
    for (const [id, pin] of pinsRef.current) {
      if (store.items.get(id)?.parentId === pin.parent) pins.set(id, pin);
    }
    const boxes = computeLayout({ store, model, arrange, prev, anchors, pins, energy, config: layoutConfig });
    return { boxes, opened, closed, openNow };
  }, [model, arrange, layoutConfig, store, animator]);

  const [exiting, setExiting] = useState<ReadonlyMap<Id, Snapshot>>(() => new Map());
  const [exitingLinks, setExitingLinks] = useState<ReadonlyMap<Id, VisibleLink>>(() => new Map());
  const displayedRef = useRef(new Map<Id, Snapshot>());
  const displayedLinksRef = useRef(new Map<Id, VisibleLink>());
  const firstLayoutRef = useRef(true);

  useLayoutEffect(() => {
    const el = rootRef.current!;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize((s) => (s && s.w === r.width && s.h === r.height ? s : { w: r.width, h: r.height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const sizeRef = useRef(size);
  sizeRef.current = size;

  useLayoutEffect(() => {
    const svg = svgRef.current!;
    const chip = chipRef.current;
    const scale = layoutConfig.childScale;
    let lastK = NaN;
    animator.setViewport(viewportRef.current, (c) => {
      if (c.k === lastK) return;
      lastK = c.k;
      if (chip) chip.textContent = c.k.toFixed(2);
      for (const d of LOD_DEPTHS) {
        const eff = c.k * Math.pow(scale, d);
        svg.classList.toggle(`rg-hide-sub-d${d}`, eff < 0.6);
        svg.classList.toggle(`rg-hide-label-d${d}`, eff < 0.35);
      }
    });
    return () => animator.stop();
  }, [animator, layoutConfig.childScale]);

  const cameraFor = (boxes: Iterable<Box>, padding: number, maxZoom: number): Camera | null => {
    const s = sizeRef.current;
    const b = boundsOf(boxes, layoutConfig.labelHeight);
    if (!s || !b) return null;
    return fitCamera(b, s.w, s.h, Math.min(padding, s.w / 4, s.h / 4), maxZoom);
  };

  useLayoutEffect(() => {
    if (!size) return;
    const { boxes, opened, closed, openNow } = layoutResult;
    const vis = model.visibility;

    const nextExit = new Map<Id, Snapshot>();
    for (const [id, snap] of displayedRef.current) if (!vis.visibleSet.has(id)) nextExit.set(id, snap);
    const visibleLinkIds = new Set(model.links.map((l) => l.id));
    const nextExitLinks = new Map<Id, VisibleLink>();
    for (const [id, l] of displayedLinksRef.current) if (!visibleLinkIds.has(id)) nextExitLinks.set(id, l);

    const items = new Map<Id, { from?: Geo; to: Geo }>();
    const enterFrom = (id: Id, to: Geo): Geo => {
      for (const a of ancestorsOf(store, id)) {
        const g = animator.current.get(a);
        if (g && g.o > 0) return { x: g.x, y: g.y, r: 0, s: 0, o: 0, m: to.m };
      }
      return { ...to, r: to.r * 0.4, s: to.s * 0.4, o: 0 };
    };
    for (const id of vis.visible) {
      const box = boxes.get(id);
      if (!box) continue;
      const it = store.items.get(id);
      const to: Geo = {
        x: box.x,
        y: box.y,
        r: box.r,
        s: box.s,
        o: 1,
        m: it?.kind === "combo" && it.open ? 1 : 0,
      };
      const cur = animator.current.get(id);
      items.set(id, { to, from: cur && cur.o > 0 ? undefined : enterFrom(id, to) });
      if (cur && cur.o <= 0) animator.current.delete(id);
    }
    const snapOf = (id: Id): Item | undefined => store.items.get(id) ?? displayedRef.current.get(id)?.item;
    for (const [id, snap] of nextExit) {
      const cur = animator.current.get(id);
      let anchor: Box | undefined;
      const rep = store.items.has(id) ? vis.rep.get(id) : undefined;
      if (rep) anchor = boxes.get(rep);
      for (let p = snap.item.parentId; !anchor && p !== null; p = snapOf(p)?.parentId ?? null) {
        anchor = boxes.get(p);
      }
      const base = anchor ?? cur ?? { x: 0, y: 0 };
      items.set(id, { to: { x: base.x, y: base.y, r: 0, s: 0, o: 0, m: cur?.m ?? 0 } });
    }

    const links = new Map<Id, { from?: number; to: number }>();
    for (const l of model.links) links.set(l.id, { from: 0, to: 1 });
    for (const id of nextExitLinks.keys()) links.set(id, { to: 0 });

    const first = firstLayoutRef.current;
    let camera: Camera | null = null;
    if (first) {
      const cam = cameraFor(boxes.values(), 48, 1.25);
      if (cam) animator.setCamera(cam);
      firstLayoutRef.current = false;
    } else if (zoomOnOpen && opened.length) {
      const outermost = opened.filter((id) => !ancestorsOf(store, id).some((a) => opened.includes(a)));
      let target = [...boxes.values()];
      if (outermost.length === 1) {
        const id = outermost[0]!;
        const box = boxes.get(id)!;
        const parentId = store.items.get(id)?.parentId ?? null;
        const parent = parentId !== null ? boxes.get(parentId) : undefined;
        // A nested combo is framed inside its parent while it stays a sizeable part of
        // it, so the surroundings (and the parent's label) remain readable.
        if (parent && parent.r < box.r * 3) target = [parent];
        else target = [parent ? { ...box, r: box.r * 1.9 } : box];
      }
      camera = cameraFor(target, Math.min(size.w, size.h) * 0.08, 6);
    } else if (zoomOnOpen && closed.length) {
      const parent = closed.length === 1 ? (store.items.get(closed[0]!)?.parentId ?? null) : null;
      const target = parent && boxes.has(parent) ? [boxes.get(parent)!] : [...boxes.values()];
      camera = cameraFor(target, Math.min(size.w, size.h) * 0.12, parent ? 6 : 1.25);
    } else {
      // Relayouts that are not open/close toggles (regrouping, re-arranging, new items)
      // only move the camera when the new layout no longer fits the current view.
      const cam = animator.targetCamera();
      const b = boundsOf(boxes.values(), layoutConfig.labelHeight);
      const overflows =
        b &&
        (b.minX * cam.k + cam.x < 0 ||
          b.minY * cam.k + cam.y < 0 ||
          b.maxX * cam.k + cam.x > size.w ||
          b.maxY * cam.k + cam.y > size.h);
      if (overflows) camera = cameraFor(boxes.values(), 48, cam.k);
    }

    const exitIds = [...nextExit.keys()];
    const exitLinkIds = [...nextExitLinks.keys()];
    animator.transition({
      items,
      links,
      duration: first ? duration * 1.2 : duration,
      easing,
      onDone: () => {
        for (const id of exitIds) displayedRef.current.delete(id);
        for (const id of exitLinkIds) displayedLinksRef.current.delete(id);
        setExiting((m) => (m.size ? new Map() : m));
        setExitingLinks((m) => (m.size ? new Map() : m));
      },
    });
    if (camera) animator.animateCamera(camera, duration, easing);

    const displayed = new Map<Id, Snapshot>();
    for (const id of vis.visible) {
      const it = store.items.get(id);
      if (it) displayed.set(id, { item: it, depth: vis.depth.get(id) ?? 0 });
    }
    for (const [id, snap] of nextExit) displayed.set(id, snap);
    displayedRef.current = displayed;
    const displayedLinks = new Map<Id, VisibleLink>(model.links.map((l) => [l.id, l]));
    for (const [id, l] of nextExitLinks) displayedLinks.set(id, l);
    displayedLinksRef.current = displayedLinks;
    prevOpenRef.current = openNow;

    for (const id of [...pinsRef.current.keys()]) if (!store.items.has(id)) pinsRef.current.delete(id);

    setExiting(nextExit);
    setExitingLinks(nextExitLinks);
    onModelChange?.(model);
  }, [layoutResult, size !== null]);

  const openCloseAll = (open: boolean) => {
    for (const it of store.items.values()) if (it.kind === "combo" && it.open !== open) it.requestOpen(open);
  };

  useImperativeHandle(props.ref, (): ChartHandle => ({
    fit(ids, opts = {}) {
      const list = ids ?? model.visibility.visible;
      const boxes: Box[] = [];
      for (const id of list) {
        const rep = model.visibility.rep.get(id) ?? id;
        const g = animator.targetOf(rep);
        if (g) boxes.push(g);
      }
      const cam = cameraFor(boxes, opts.padding ?? 48, opts.maxZoom ?? (ids ? 4 : 1.25));
      if (!cam) return;
      if (opts.animate === false) animator.setCamera(cam);
      else animator.animateCamera(cam, duration, easing);
    },
    zoomTo(level) {
      const s = sizeRef.current;
      if (!s) return;
      const c = animator.targetCamera();
      const k = Math.max(0.05, Math.min(8, level));
      const wx = (s.w / 2 - c.x) / c.k;
      const wy = (s.h / 2 - c.y) / c.k;
      animator.animateCamera({ k, x: s.w / 2 - wx * k, y: s.h / 2 - wy * k }, duration, easing);
    },
    openAll: () => openCloseAll(true),
    closeAll: () => openCloseAll(false),
    getModel: () => model,
  }));

  // --- interaction ------------------------------------------------------------

  useEffect(() => {
    const svg = svgRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const c = animator.camera;
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0018));
      const k = Math.max(0.05, Math.min(8, c.k * factor));
      animator.setCamera({ k, x: px - ((px - c.x) / c.k) * k, y: py - ((py - c.y) / c.k) * k });
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [animator]);

  const dragRef = useRef<{
    pointerId: number;
    mode: "pan" | "item" | "link";
    id: Id | null;
    ids: Id[];
    sx: number;
    sy: number;
    lx: number;
    ly: number;
    moved: boolean;
  } | null>(null);

  const targetOfEvent = (e: { target: EventTarget | null }) => {
    const el = (e.target as Element | null)?.closest?.("[data-id]");
    if (!el || el.closest(".rg-exiting")) return null;
    return { id: el.getAttribute("data-id")!, kind: el.getAttribute("data-kind") as ItemEventInfo["kind"] };
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const hit = targetOfEvent(e);
    let mode: "pan" | "item" | "link" = "pan";
    let ids: Id[] = [];
    if (hit && (hit.kind === "node" || hit.kind === "combo")) {
      mode = "item";
      ids = [hit.id, ...descendantsOf(store, hit.id).filter((d) => animator.current.has(d))];
    } else if (hit?.kind === "link") mode = "link";
    dragRef.current = {
      pointerId: e.pointerId,
      mode,
      id: hit?.id ?? null,
      ids,
      sx: e.clientX,
      sy: e.clientY,
      lx: e.clientX,
      ly: e.clientY,
      moved: false,
    };
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return;
    if (!d.moved) {
      // Capture only once a drag starts: capturing on press would retarget the
      // click/dblclick that follows to the <svg> and lose the item under the pointer.
      e.currentTarget.setPointerCapture(e.pointerId);
      svgRef.current?.classList.add("rg-dragging");
    }
    d.moved = true;
    const dx = e.clientX - d.lx;
    const dy = e.clientY - d.ly;
    d.lx = e.clientX;
    d.ly = e.clientY;
    const c = animator.camera;
    if (d.mode === "item") animator.translate(d.ids, dx / c.k, dy / c.k);
    else animator.setCamera({ ...c, x: c.x + dx, y: c.y + dy });
  };

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    svgRef.current?.classList.remove("rg-dragging");
    if (d.moved) {
      if (d.mode === "item" && d.id) {
        const item = store.items.get(d.id);
        const g = animator.current.get(d.id);
        if (item && g) {
          const parent = item.parentId !== null ? animator.current.get(item.parentId) : undefined;
          pinsRef.current.set(d.id, {
            x: parent ? g.x - parent.x : g.x,
            y: parent ? g.y - parent.y : g.y,
            parent: item.parentId,
          });
        }
      }
      return;
    }
    if (d.id && d.mode !== "pan") {
      const kind = d.mode === "link" ? "link" : (store.items.get(d.id)?.kind ?? "node");
      const next = e.shiftKey
        ? selection.includes(d.id)
          ? selection.filter((s) => s !== d.id)
          : [...selection, d.id]
        : [d.id];
      setSelection(next);
      onItemClick?.({ id: d.id, kind, shiftKey: e.shiftKey });
    } else {
      if (selection.length) setSelection([]);
      onBackgroundClick?.();
    }
  };

  const onDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const hit = targetOfEvent(e);
    if (!hit) return;
    const item = store.items.get(hit.id);
    if (item?.kind === "combo") item.requestOpen(!item.open);
    onItemDoubleClick?.({ id: hit.id, kind: hit.kind, shiftKey: e.shiftKey });
  };

  // --- emphasis (focus + highlight) -------------------------------------------

  const linkIndex = useMemo(() => {
    const m = new Map<Id, VisibleLink>();
    for (const l of model.links) m.set(l.id, l);
    for (const [id, l] of exitingLinks) m.set(id, l);
    return m;
  }, [model, exitingLinks]);

  const highlightKey = useMemo(() => {
    if (!highlight) return null;
    const nodes = [...(highlight.nodes ?? [])];
    const links = [...(highlight.links ?? [])];
    return nodes.length || links.length ? { nodes, links } : null;
  }, [highlight]);

  const emphasis = useMemo(() => {
    const vis = model.visibility;
    const repOf = (id: Id) => vis.rep.get(id);
    const withAncestors = (ids: Iterable<Id>) => {
      const keep = new Set<Id>();
      for (const id of ids) {
        keep.add(id);
        for (const a of ancestorsOf(store, id)) keep.add(a);
      }
      return keep;
    };

    if (highlightKey) {
      const hlItems = new Set<Id>();
      for (const id of highlightKey.nodes) {
        const r = repOf(id);
        if (r) hlItems.add(r);
      }
      const hlLinks = new Set<Id>();
      for (const id of highlightKey.links) {
        const owner = model.linkOwner.get(id);
        if (owner) hlLinks.add(owner);
      }
      const keep = withAncestors(hlItems);
      return {
        dimItems: (id: Id) => !keep.has(id),
        dimLinks: (id: Id) => !hlLinks.has(id),
        hlItems,
        hlLinks,
      };
    }

    if (focus === "neighbours" && selection.length) {
      const selItems = new Set<Id>();
      const selLinks = new Set<Id>();
      const active = new Set<Id>();
      for (const id of selection) {
        const r = repOf(id);
        if (r) {
          selItems.add(r);
          const it = store.items.get(r);
          if (it?.kind === "combo" && it.open)
            for (const d of descendantsOf(store, r)) if (vis.visibleSet.has(d)) selItems.add(d);
        }
        const l = linkIndex.get(model.linkOwner.get(id) ?? "");
        if (l) {
          // A selected link focuses on itself and its two ends, not their neighbourhoods.
          selLinks.add(l.id);
          active.add(l.from);
          active.add(l.to);
        }
      }
      for (const id of selItems) {
        active.add(id);
        for (const n of model.adjacency.get(id) ?? []) active.add(n);
      }
      const keep = withAncestors(active);
      return {
        dimItems: (id: Id) => !keep.has(id),
        dimLinks: (id: Id) => {
          const l = linkIndex.get(id);
          return !l || !(selLinks.has(id) || selItems.has(l.from) || selItems.has(l.to));
        },
        hlItems: new Set<Id>(),
        hlLinks: new Set<Id>(),
      };
    }
    return { dimItems: () => false, dimLinks: () => false, hlItems: new Set<Id>(), hlLinks: new Set<Id>() };
  }, [model, highlightKey, focus, selection, store, linkIndex]);

  // --- render -------------------------------------------------------------------

  const { boxes } = layoutResult;
  const displayed: { id: Id; snap: Snapshot; exiting: boolean }[] = [];
  for (const id of model.visibility.visible) {
    const it = store.items.get(id);
    if (it)
      displayed.push({ id, snap: { item: it, depth: model.visibility.depth.get(id) ?? 0 }, exiting: false });
  }
  for (const [id, snap] of exiting) {
    if (!model.visibility.visibleSet.has(id)) displayed.push({ id, snap, exiting: true });
  }

  const scaleOf = (id: Id) => boxes.get(id)?.s ?? animator.targetOf(id)?.s ?? 1;
  const baseRadius = (it: Item) =>
    it.props.size ?? (it.kind === "combo" ? layoutConfig.comboRadius : layoutConfig.nodeRadius);

  const bgLayer: ReactNode[] = [];
  const bodyLayer: ReactNode[] = [];
  const labelLayer: ReactNode[] = [];
  const glyphLayer: ReactNode[] = [];
  const combosByDepth = displayed
    .filter((d) => d.snap.item.kind === "combo")
    .sort((a, b) => a.snap.depth - b.snap.depth);
  for (const d of combosByDepth) {
    bgLayer.push(
      <ComboBackground
        key={d.id}
        id={d.id}
        item={d.snap.item}
        depth={d.snap.depth}
        scale={scaleOf(d.id)}
        baseRadius={0}
        animator={animator}
        dim={!d.exiting && emphasis.dimItems(d.id)}
        exiting={d.exiting}
      />,
    );
  }
  for (const d of displayed) {
    const it = d.snap.item;
    const common = {
      id: d.id,
      item: it,
      depth: d.snap.depth,
      scale: scaleOf(d.id),
      baseRadius: baseRadius(it),
      animator,
      dim: !d.exiting && emphasis.dimItems(d.id),
      exiting: d.exiting,
    };
    bodyLayer.push(<ItemBody key={d.id} {...common} />);
    labelLayer.push(<ItemLabel key={d.id} {...common} />);
    const count = it.kind === "combo" && !it.open ? leafDescendants(store, d.id).length : null;
    if (count !== null || it.props.glyphs?.length)
      glyphLayer.push(<ItemGlyphs key={d.id} {...common} count={count} />);
  }

  const overlayLayer: ReactNode[] = [];
  const shownSelection = new Set<Id>();
  for (const id of selection) {
    const r = model.visibility.rep.get(id);
    if (r) shownSelection.add(r);
  }
  for (const id of shownSelection) {
    const it = store.items.get(id);
    if (it)
      overlayLayer.push(
        <Halo key={`sel:${id}`} id={id} animator={animator} variant="select" kind={it.kind} />,
      );
  }
  for (const id of emphasis.hlItems) {
    const it = store.items.get(id);
    if (it && !(it.kind === "combo" && it.open))
      overlayLayer.push(<Halo key={`hl:${id}`} id={id} animator={animator} variant="path" kind={it.kind} />);
  }

  const selectedLinks = new Set<Id>();
  for (const id of selection) {
    const owner = model.linkOwner.get(id);
    if (owner) selectedLinks.add(owner);
  }
  const allLinks: { l: VisibleLink; exiting: boolean }[] = model.links.map((l) => ({ l, exiting: false }));
  const visibleLinkIds = new Set(model.links.map((l) => l.id));
  for (const [id, l] of exitingLinks) if (!visibleLinkIds.has(id)) allLinks.push({ l, exiting: true });
  const pairCount = new Map<string, number>();
  const pairIndex = new Map<Id, number>();
  for (const { l } of allLinks) {
    const key = l.from < l.to ? `${l.from}|${l.to}` : `${l.to}|${l.from}`;
    const n = pairCount.get(key) ?? 0;
    pairIndex.set(l.id, n);
    pairCount.set(key, n + 1);
  }
  const linkLayer = allLinks.map(({ l, exiting: isExiting }) => {
    const key = l.from < l.to ? `${l.from}|${l.to}` : `${l.to}|${l.from}`;
    const n = pairCount.get(key) ?? 1;
    const i = pairIndex.get(l.id) ?? 0;
    const flip = l.from < l.to ? 1 : -1;
    const offset = n > 1 ? (i - (n - 1) / 2) * 0.18 * flip : 0;
    let resolved: ResolvedLinkStyle;
    if (l.kind === "summary") {
      const info: SummaryLinkInfo = {
        id: l.id,
        from: l.from,
        to: l.to,
        links: l.links.map((x) => x.props),
        count: l.count,
        bidirectional: l.bidirectional,
      };
      resolved = resolveStyle(linkDefaults, defaultSummaryStyle(info, linkDefaults), summaryLink?.(info));
    } else {
      resolved = resolveStyle(
        linkDefaults,
        l.link.props.style,
        l.link.props.label ? { label: l.link.props.label } : undefined,
      );
    }
    const s = Math.max(scaleOf(l.from), scaleOf(l.to));
    return (
      <LinkView
        key={l.id}
        id={l.id}
        from={l.from}
        to={l.to}
        style={resolved}
        scale={s}
        offset={offset}
        animator={animator}
        dim={!isExiting && emphasis.dimLinks(l.id)}
        highlighted={emphasis.hlLinks.has(l.id)}
        selected={selectedLinks.has(l.id)}
        exiting={isExiting}
        summary={l.kind === "summary"}
      />
    );
  });

  return (
    <div
      ref={rootRef}
      className={["rg-chart", className].filter(Boolean).join(" ")}
      style={style}
      role="application"
      aria-label={props["aria-label"] ?? "Network chart"}
    >
      <ChartContext.Provider value={ctx}>
        <ParentProvider value={null}>{children}</ParentProvider>
      </ChartContext.Provider>
      <svg
        ref={svgRef}
        className="rg-svg"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
      >
        <g ref={viewportRef}>
          <g className="rg-layer rg-layer-combos">{bgLayer}</g>
          <g className="rg-layer rg-layer-links">{linkLayer}</g>
          <g className="rg-layer rg-layer-bodies">{bodyLayer}</g>
          <g className="rg-layer rg-layer-labels">{labelLayer}</g>
          <g className="rg-layer rg-layer-glyphs">{glyphLayer}</g>
          <g className="rg-layer rg-layer-overlays">{overlayLayer}</g>
        </g>
      </svg>
      <div ref={chipRef} className="rg-zoom-chip" aria-hidden="true">
        1.00
      </div>
    </div>
  );
}
