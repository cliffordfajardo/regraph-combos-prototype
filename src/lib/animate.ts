import type { Id } from "./model";

/** Rendered geometry of one item. `m` is how open a combo is (0 closed, 1 open). */
export interface Geo {
  x: number;
  y: number;
  r: number;
  s: number;
  o: number;
  m: number;
}

export interface Camera {
  x: number;
  y: number;
  k: number;
}

export type Easing = (t: number) => number;
export type EasingName = "spring" | "smooth" | "linear";

export const easings: Record<EasingName, Easing> = {
  linear: (t) => t,
  smooth: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  // Critically damped with a small overshoot, normalised so it lands exactly on 1.
  spring: (t) => {
    if (t >= 1) return 1;
    const raw = (u: number) => 1 - Math.exp(-6.5 * u) * Math.cos(4.2 * u);
    return raw(t) / raw(1);
  },
};

export function resolveEasing(e: EasingName | Easing | undefined): Easing {
  if (typeof e === "function") return e;
  return easings[e ?? "smooth"];
}

export type ItemRole = "bg" | "body" | "label" | "glyphs" | "halo" | "ring";

export interface LinkSpec {
  from: Id;
  to: Id;
  curve: number;
  /** Signed extra bow so parallel links separate. */
  offset: number;
  arrowStart: boolean;
  arrowEnd: boolean;
  /** Arrowhead length in world units. */
  arrowSize: number;
  /** World units per second; 0 disables packet dots. */
  flowSpeed: number;
  /** Target spacing between packet dots in world units. */
  dotSpacing: number;
  /** Rotate packets to the path tangent (arrow-shaped packets). */
  orientDots?: boolean;
}

export interface LinkEls {
  group: SVGGElement;
  path: SVGPathElement;
  hit: SVGPathElement | null;
  dots: SVGGElement | null;
  arrows: SVGPathElement | null;
  label: SVGGElement | null;
}

interface LinkState {
  els: LinkEls;
  spec: LinkSpec;
  p0x: number;
  p0y: number;
  cx: number;
  cy: number;
  p2x: number;
  p2y: number;
  len: number;
  visible: boolean;
}

interface Tween {
  start: number;
  duration: number;
  easing: Easing;
  items: Map<Id, { from: Geo; to: Geo }>;
  links: Map<Id, { from: number; to: number }>;
  onDone?: () => void;
}

interface CameraTween {
  start: number;
  duration: number;
  easing: Easing;
  from: Camera;
  to: Camera;
}

export interface TransitionRequest {
  items: Map<Id, { from?: Geo; to: Geo }>;
  links: Map<Id, { from?: number; to: number }>;
  duration: number;
  easing: Easing;
  onDone?: () => void;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function lerpGeo(a: Geo, b: Geo, t: number): Geo {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    r: Math.max(0, lerp(a.r, b.r, t)),
    s: Math.max(0, lerp(a.s, b.s, t)),
    o: Math.min(1, Math.max(0, lerp(a.o, b.o, t))),
    m: Math.min(1, Math.max(0, lerp(a.m, b.m, t))),
  };
}

const GLYPH_DIRS: Record<string, [number, number]> = {
  n: [0, -1],
  ne: [Math.SQRT1_2, -Math.SQRT1_2],
  e: [1, 0],
  se: [Math.SQRT1_2, Math.SQRT1_2],
  s: [0, 1],
  sw: [-Math.SQRT1_2, Math.SQRT1_2],
  w: [-1, 0],
  nw: [-Math.SQRT1_2, -Math.SQRT1_2],
};

const f = (n: number) => (Math.round(n * 100) / 100).toString();

/**
 * Owns every per-frame value. React renders structure once per change; this writes
 * transforms, radii and path data straight to the DOM through bound elements, so
 * animation never re-renders React.
 */
export class Animator {
  current = new Map<Id, Geo>();
  linkOpacity = new Map<Id, number>();
  camera: Camera = { x: 0, y: 0, k: 1 };

  private itemEls = new Map<Id, Map<ItemRole, { el: Element; combo: boolean }>>();
  private links = new Map<Id, LinkState>();
  private viewport: SVGGElement | null = null;
  private tween: Tween | null = null;
  private camTween: CameraTween | null = null;
  private raf = 0;
  private running = false;
  private dirty = true;
  private flowing = 0;
  private reducedMotion = false;
  private onCamera: ((c: Camera) => void) | null = null;

  constructor() {
    if (typeof matchMedia === "function") {
      const mq = matchMedia("(prefers-reduced-motion: reduce)");
      this.reducedMotion = mq.matches;
      mq.addEventListener?.("change", (e) => {
        this.reducedMotion = e.matches;
      });
    }
  }

  get prefersReducedMotion() {
    return this.reducedMotion;
  }

  setViewport(el: SVGGElement | null, onCamera: (c: Camera) => void) {
    this.viewport = el;
    this.onCamera = onCamera;
    this.writeCamera();
  }

  bindItem(id: Id, role: ItemRole, el: Element | null): (() => void) | void {
    if (!el) return;
    let roles = this.itemEls.get(id);
    if (!roles) this.itemEls.set(id, (roles = new Map()));
    const entry = { el, combo: el.getAttribute("data-kind") === "combo" };
    roles.set(role, entry);
    const g = this.current.get(id);
    if (g) this.writeRole(role, entry, g);
    else el.setAttribute("opacity", "0");
    return () => {
      const r = this.itemEls.get(id);
      if (r?.get(role) === entry) r.delete(role);
      if (r && r.size === 0) this.itemEls.delete(id);
    };
  }

  bindLink(id: Id, els: LinkEls | null, spec: LinkSpec): (() => void) | void {
    if (!els) return;
    const state: LinkState = {
      els,
      spec,
      p0x: 0,
      p0y: 0,
      cx: 0,
      cy: 0,
      p2x: 0,
      p2y: 0,
      len: 0,
      visible: false,
    };
    const prev = this.links.get(id);
    if (prev?.spec.flowSpeed) this.flowing--;
    this.links.set(id, state);
    if (spec.flowSpeed) this.flowing++;
    this.writeLink(id, state, performance.now());
    this.kick();
    return () => {
      if (this.links.get(id) !== state) return;
      if (state.spec.flowSpeed) this.flowing--;
      this.links.delete(id);
    };
  }

  /** Pan/zoom immediately (wheel, drag). Cancels any camera tween. */
  setCamera(c: Camera) {
    this.camTween = null;
    this.camera = c;
    this.writeCamera();
  }

  animateCamera(to: Camera, duration: number, easing: Easing) {
    if (this.reducedMotion || duration <= 0) {
      this.setCamera(to);
      return;
    }
    this.camTween = { start: performance.now(), duration, easing, from: { ...this.camera }, to: { ...to } };
    this.kick();
  }

  /** Move items (and anything tweening toward them) by a world-space delta. */
  translate(ids: Iterable<Id>, dx: number, dy: number) {
    for (const id of ids) {
      const g = this.current.get(id);
      if (g) {
        g.x += dx;
        g.y += dy;
      }
      const tw = this.tween?.items.get(id);
      if (tw) {
        tw.from.x += dx;
        tw.from.y += dy;
        tw.to.x += dx;
        tw.to.y += dy;
      }
    }
    this.dirty = true;
    this.kick();
  }

  /**
   * Tween everything from its current rendered value to the new target. Items absent
   * from the request are dropped (they are no longer rendered).
   */
  transition(req: TransitionRequest) {
    const items = new Map<Id, { from: Geo; to: Geo }>();
    for (const [id, t] of req.items) {
      const cur = this.current.get(id);
      const from = cur ? { ...cur } : t.from ? { ...t.from } : { ...t.to };
      items.set(id, { from, to: { ...t.to } });
      this.current.set(id, { ...from });
    }
    for (const id of [...this.current.keys()]) if (!req.items.has(id)) this.current.delete(id);

    const links = new Map<Id, { from: number; to: number }>();
    for (const [id, t] of req.links) {
      const from = this.linkOpacity.get(id) ?? t.from ?? t.to;
      links.set(id, { from, to: t.to });
      this.linkOpacity.set(id, from);
    }
    for (const id of [...this.linkOpacity.keys()]) if (!req.links.has(id)) this.linkOpacity.delete(id);

    const duration = this.reducedMotion ? 0 : req.duration;
    this.tween = {
      start: performance.now(),
      duration,
      easing: req.easing,
      items,
      links,
      onDone: req.onDone,
    };
    if (duration <= 0) this.step(performance.now());
    else {
      this.dirty = true;
      this.writeAll(performance.now());
      this.kick();
    }
  }

  /** Target geometry if a tween is running, else current. */
  targetOf(id: Id): Geo | undefined {
    return this.tween?.items.get(id)?.to ?? this.current.get(id);
  }

  targetCamera(): Camera {
    return this.camTween?.to ?? this.camera;
  }

  kick() {
    if (this.running || typeof requestAnimationFrame !== "function") return;
    this.running = true;
    this.raf = requestAnimationFrame(this.frame);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.running = false;
  }

  private frame = (now: number) => {
    this.running = false;
    this.step(now);
    const busy = this.tween || this.camTween || this.dirty;
    if (busy || (this.flowing > 0 && !this.reducedMotion)) this.kick();
  };

  private step(now: number) {
    const ct = this.camTween;
    if (ct) {
      const t = Math.min(1, (now - ct.start) / ct.duration);
      const e = t >= 1 ? 1 : ct.easing(t);
      // Zoom interpolates geometrically, and pan follows the screen-space path of the
      // focal point, so zooming in and out feel symmetric rather than swooping.
      const k = ct.from.k * Math.pow(ct.to.k / ct.from.k, e);
      const w0 = ct.from.k === ct.to.k ? e : (k - ct.from.k) / (ct.to.k - ct.from.k);
      this.camera = { x: lerp(ct.from.x, ct.to.x, w0), y: lerp(ct.from.y, ct.to.y, w0), k };
      this.writeCamera();
      if (t >= 1) this.camTween = null;
    }
    const tw = this.tween;
    if (tw) {
      const t = tw.duration <= 0 ? 1 : Math.min(1, (now - tw.start) / tw.duration);
      const e = t >= 1 ? 1 : tw.easing(t);
      for (const [id, { from, to }] of tw.items) this.current.set(id, lerpGeo(from, to, e));
      for (const [id, { from, to }] of tw.links) this.linkOpacity.set(id, lerp(from, to, e));
      this.writeAll(now);
      if (t >= 1) {
        this.tween = null;
        tw.onDone?.();
      }
      return;
    }
    if (this.dirty) this.writeAll(now);
    else if (this.flowing > 0) for (const st of this.links.values()) this.writeDots(st, now);
  }

  writeAll(now = performance.now()) {
    this.dirty = false;
    for (const [id, roles] of this.itemEls) {
      const g = this.current.get(id);
      if (!g) continue;
      for (const [role, entry] of roles) this.writeRole(role, entry, g);
    }
    for (const [id, st] of this.links) this.writeLink(id, st, now);
  }

  private writeCamera() {
    const c = this.camera;
    this.viewport?.setAttribute("transform", `translate(${f(c.x)},${f(c.y)}) scale(${c.k})`);
    this.onCamera?.(c);
  }

  private writeRole(role: ItemRole, { el, combo }: { el: Element; combo: boolean }, g: Geo) {
    switch (role) {
      case "bg":
        el.setAttribute("cx", f(g.x));
        el.setAttribute("cy", f(g.y));
        el.setAttribute("r", f(g.r));
        el.setAttribute("opacity", f(g.o * g.m));
        break;
      case "body":
        el.setAttribute("transform", `translate(${f(g.x)},${f(g.y)}) scale(${f(g.s)})`);
        el.setAttribute("opacity", f(combo ? g.o * (1 - g.m) : g.o));
        break;
      case "label":
        el.setAttribute("transform", `translate(${f(g.x)},${f(g.y + g.r)}) scale(${f(g.s)})`);
        el.setAttribute("opacity", f(g.o));
        break;
      case "halo":
      case "ring": {
        el.setAttribute("transform", `translate(${f(g.x)},${f(g.y)})`);
        el.setAttribute("opacity", f(g.o));
        const c = el.querySelector("circle");
        // Width follows node scale, not radius: open combos are huge and would get
        // a slab-like ring. Blend to a thin line as the combo opens.
        const closedW = (role === "halo" ? 0.3 : 0.2) * Math.min(g.r, 30 * g.s) + 0.6 * g.s;
        const w = closedW * (1 - g.m) + 1.8 * g.s * g.m;
        c?.setAttribute("r", f(g.r + w * 0.5 + 1.2 * g.s));
        c?.setAttribute("stroke-width", f(w));
        break;
      }
      case "glyphs": {
        // Badges describe the closed representation, so they fade out as a combo opens.
        el.setAttribute("opacity", f(combo ? g.o * (1 - g.m) : g.o));
        for (const child of el.children) {
          const dir = GLYPH_DIRS[child.getAttribute("data-pos") ?? "ne"] ?? GLYPH_DIRS.ne!;
          const rr = g.r * 0.92;
          child.setAttribute(
            "transform",
            `translate(${f(g.x + dir[0] * rr)},${f(g.y + dir[1] * rr)}) scale(${f(g.s)})`,
          );
        }
        break;
      }
    }
  }

  private writeLink(id: Id, st: LinkState, now: number) {
    const a = this.current.get(st.spec.from);
    const b = this.current.get(st.spec.to);
    const o = (this.linkOpacity.get(id) ?? 0) * Math.min(a?.o ?? 0, b?.o ?? 0);
    const { els, spec } = st;
    if (!a || !b || o <= 0.001) {
      if (st.visible) {
        els.group.setAttribute("opacity", "0");
        st.visible = false;
      }
      return;
    }
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.hypot(dx, dy);
    if (d < 1e-3 || d <= a.r + b.r + 1) {
      els.group.setAttribute("opacity", "0");
      st.visible = false;
      return;
    }
    const nx = -dy / d;
    const ny = dx / d;
    const bow = (spec.curve * 0.35 + spec.offset) * d;
    const mx = (a.x + b.x) / 2 + nx * bow;
    const my = (a.y + b.y) / 2 + ny * bow;
    const trim = (px: number, py: number, r: number, extra: number) => {
      const vx = mx - px;
      const vy = my - py;
      const vl = Math.hypot(vx, vy) || 1;
      return [px + (vx / vl) * (r + extra), py + (vy / vl) * (r + extra)] as const;
    };
    const pad = 2 * Math.min(a.s, b.s);
    const [p0x, p0y] = trim(a.x, a.y, a.r, pad + (spec.arrowStart ? spec.arrowSize * 0.8 : 0));
    const [p2x, p2y] = trim(b.x, b.y, b.r, pad + (spec.arrowEnd ? spec.arrowSize * 0.8 : 0));
    st.p0x = p0x;
    st.p0y = p0y;
    st.p2x = p2x;
    st.p2y = p2y;
    // Control point such that the curve passes through (mx,my) at t=0.5.
    st.cx = 2 * mx - (p0x + p2x) / 2;
    st.cy = 2 * my - (p0y + p2y) / 2;
    st.len = Math.hypot(p2x - p0x, p2y - p0y) * (1 + Math.abs(spec.curve * 0.35 + spec.offset) * 0.5);
    const dAttr = `M${f(p0x)},${f(p0y)} Q${f(st.cx)},${f(st.cy)} ${f(p2x)},${f(p2y)}`;
    els.path.setAttribute("d", dAttr);
    els.hit?.setAttribute("d", dAttr);
    els.group.setAttribute("opacity", f(o));
    st.visible = true;

    if (els.arrows) {
      let ad = "";
      const head = (tipX: number, tipY: number, fromX: number, fromY: number, back: number) => {
        const vx = tipX - fromX;
        const vy = tipY - fromY;
        const vl = Math.hypot(vx, vy) || 1;
        const ux = vx / vl;
        const uy = vy / vl;
        const s = spec.arrowSize;
        const tx = tipX + ux * back;
        const ty = tipY + uy * back;
        const bx = tx - ux * s;
        const by = ty - uy * s;
        return `M${f(tx)},${f(ty)} L${f(bx - uy * s * 0.5)},${f(by + ux * s * 0.5)} L${f(bx + uy * s * 0.5)},${f(by - ux * s * 0.5)}Z`;
      };
      if (spec.arrowEnd) ad += head(p2x, p2y, st.cx, st.cy, spec.arrowSize * 0.8);
      if (spec.arrowStart) ad += head(p0x, p0y, st.cx, st.cy, spec.arrowSize * 0.8);
      els.arrows.setAttribute("d", ad);
    }
    if (els.label) {
      const lx = 0.25 * p0x + 0.5 * st.cx + 0.25 * p2x;
      const ly = 0.25 * p0y + 0.5 * st.cy + 0.25 * p2y;
      els.label.setAttribute("transform", `translate(${f(lx)},${f(ly)})`);
    }
    this.writeDots(st, now);
  }

  private writeDots(st: LinkState, now: number) {
    const dots = st.els.dots;
    if (!dots || !st.spec.flowSpeed || !st.visible) return;
    const kids = dots.children;
    const want = Math.max(1, Math.min(kids.length, Math.floor(st.len / st.spec.dotSpacing)));
    const phase = this.reducedMotion ? 0 : ((now / 1000) * st.spec.flowSpeed) / Math.max(st.len, 1);
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i]!;
      if (i >= want) {
        el.setAttribute("visibility", "hidden");
        continue;
      }
      const t = (((phase + i / want) % 1) + 1) % 1;
      const u = 1 - t;
      const x = u * u * st.p0x + 2 * u * t * st.cx + t * t * st.p2x;
      const y = u * u * st.p0y + 2 * u * t * st.cy + t * t * st.p2y;
      el.setAttribute("visibility", "visible");
      if (st.spec.orientDots) {
        const tx = 2 * u * (st.cx - st.p0x) + 2 * t * (st.p2x - st.cx);
        const ty = 2 * u * (st.cy - st.p0y) + 2 * t * (st.p2y - st.cy);
        const deg = (Math.atan2(ty, tx) * 180) / Math.PI;
        el.setAttribute("transform", `translate(${f(x)},${f(y)}) rotate(${f(deg)})`);
      } else {
        el.setAttribute("transform", `translate(${f(x)},${f(y)})`);
      }
    }
  }
}
