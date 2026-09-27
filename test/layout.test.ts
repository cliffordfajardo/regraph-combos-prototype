import { describe, expect, test } from "bun:test";
import {
  arrangeCircle,
  arrangeConcentric,
  arrangeGrid,
  arrangeLens,
  computeLayout,
  defaultLayoutConfig as cfg,
  type Box,
} from "../src/lib/layout";
import { ChartStore, deriveModel, type Id } from "../src/lib/model";
import { makeStore, networkStore } from "./fixtures";

function layout(store: ChartStore, extra: Partial<Parameters<typeof computeLayout>[0]> = {}) {
  return computeLayout({ store, model: deriveModel(store), ...extra });
}

const dist = (a: Box, b: Box) => Math.hypot(a.x - b.x, a.y - b.y);

describe("sizing", () => {
  test("leaves and closed combos have fixed radii", () => {
    const boxes = layout(networkStore());
    expect(boxes.get("hub")!.r).toBe(cfg.nodeRadius);
    expect(boxes.get("city")!.r).toBe(cfg.comboRadius);
    expect(boxes.has("a1")).toBe(false);
  });

  test("an open combo encloses every child circle with padding to spare", () => {
    const boxes = layout(networkStore({ city: true, subA: true, subB: true }));
    for (const [parent, kids] of [
      ["city", ["subA", "subB"]],
      ["subA", ["a1", "a2"]],
      ["subB", ["b1", "b2"]],
    ] as const) {
      const p = boxes.get(parent)!;
      for (const k of kids) {
        const c = boxes.get(k)!;
        expect(dist(p, c) + c.r).toBeLessThanOrEqual(p.r - cfg.padding * p.s + 1e-6);
      }
    }
  });

  test("opening a nested combo grows every open ancestor", () => {
    const closed = layout(networkStore({ city: true }));
    const open = layout(networkStore({ city: true, subA: true }));
    expect(open.get("subA")!.r).toBeGreaterThan(closed.get("subA")!.r);
    expect(open.get("city")!.r).toBeGreaterThan(closed.get("city")!.r);
  });

  test("content shrinks by childScale per nesting level", () => {
    const boxes = layout(networkStore({ city: true, subA: true }));
    expect(boxes.get("subB")!.s).toBeCloseTo(cfg.childScale);
    expect(boxes.get("a1")!.s).toBeCloseTo(cfg.childScale ** 2);
    expect(boxes.get("a1")!.r).toBeCloseTo(cfg.nodeRadius * cfg.childScale ** 2);
  });

  test("siblings inside an open combo keep room for their labels", () => {
    const specs: Parameters<typeof makeStore>[0] = [{ combo: "c", open: true }];
    for (let i = 0; i < 9; i++) specs.push({ node: `n${i}`, parent: "c" });
    for (const arrange of ["concentric", "grid", "lens", "circle"] as const) {
      const store = makeStore(specs);
      store.upsertCombo({ id: "c", arrange }, null, true);
      const boxes = layout(store);
      const kids = [...Array(9)].map((_, i) => boxes.get(`n${i}`)!);
      for (let i = 0; i < kids.length; i++)
        for (let j = i + 1; j < kids.length; j++)
          expect(dist(kids[i]!, kids[j]!)).toBeGreaterThanOrEqual(
            kids[i]!.r + kids[j]!.r + cfg.gap * kids[i]!.s - 1e-6,
          );
    }
  });
});

describe("arrangements", () => {
  const items = (n: number, deg: (i: number) => number = () => 0) =>
    [...Array(n)].map((_, i) => ({ id: `i${i}`, r: 10, f: 15, deg: deg(i) }));

  test("concentric puts the largest item at the centre", () => {
    const list = items(6);
    list[3] = { id: "big", r: 40, f: 45, deg: 0 };
    expect(arrangeConcentric(list, 10).get("big")).toEqual({ x: 0, y: 0 });
  });

  test("concentric arranges a few equal peers as one ring", () => {
    const radii = [...arrangeConcentric(items(4), 10).values()].map((p) => Math.hypot(p.x, p.y));
    for (const r of radii) expect(r).toBeCloseTo(radii[0]!);
    expect(radii[0]).toBeGreaterThan(0);
  });

  test("lens puts the most connected item at the centre", () => {
    const p = arrangeLens(
      items(7, (i) => (i === 4 ? 9 : 1)),
      10,
    ).get("i4")!;
    expect(Math.hypot(p.x, p.y)).toBeCloseTo(0);
  });

  test("circle puts every item on one ring", () => {
    const radii = [...arrangeCircle(items(5), 10).values()].map((p) => Math.hypot(p.x, p.y));
    for (const r of radii) expect(r).toBeCloseTo(radii[0]!);
  });

  test("rings keep the previous angular order of their members", () => {
    const list = items(5).map((it, i) => ({ ...it, pa: Math.PI - i * 1.2 }));
    const placed = arrangeCircle(list, 10);
    const angle = (id: string) => Math.atan2(placed.get(id)!.y, placed.get(id)!.x);
    const diff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
    const seq = list.map((it) => angle(it.id));
    for (let i = 1; i < seq.length; i++) expect(diff(seq[i]!, seq[i - 1]!)).toBeLessThan(0);
    expect(Math.abs(diff(angle("i0"), Math.PI))).toBeLessThan(0.2);
  });

  test("grid lays items out in rows of ceil(sqrt(n))", () => {
    const ys = new Set([...arrangeGrid(items(5), 10).values()].map((p) => Math.round(p.y)));
    expect(ys.size).toBe(2);
  });
});

describe("top-level force layout", () => {
  function ring(n: number) {
    const specs: Parameters<typeof makeStore>[0] = [];
    for (let i = 0; i < n; i++) specs.push({ node: `n${i}` });
    for (let i = 0; i < n; i++) specs.push({ link: `l${i}`, from: `n${i}`, to: `n${(i + 1) % n}` });
    return makeStore(specs);
  }

  test("is deterministic", () => {
    expect([...layout(ring(8))]).toEqual([...layout(ring(8))]);
  });

  test("top-level items do not overlap", () => {
    const boxes = [...layout(networkStore({ city: true, subA: true })).entries()].filter(
      ([id]) => id === "city" || id === "hub",
    );
    const [[, a], [, b]] = boxes as [[Id, Box], [Id, Box]];
    expect(dist(a, b)).toBeGreaterThan(a.r + b.r);
  });

  test("seeding from previous positions keeps unrelated items nearly still", () => {
    const store = ring(8);
    store.upsertCombo({ id: "c" }, null, false);
    store.upsertNode({ id: "inner1" }, "c");
    store.upsertNode({ id: "inner2" }, "c");
    store.upsertLink({ id: "lc", from: "inner1", to: "n0" });
    const before = layout(store);
    const prev = new Map([...before].map(([id, b]) => [id, { x: b.x, y: b.y }]));
    store.upsertCombo({ id: "c" }, null, true);
    const after = layout(store, { prev, anchors: new Set(["c"]) });
    expect(after.get("c")!.x).toBeCloseTo(before.get("c")!.x);
    expect(after.get("c")!.y).toBeCloseTo(before.get("c")!.y);
    const moved = ["n3", "n4", "n5"].map((id) => dist(before.get(id)!, after.get(id)!));
    for (const m of moved) expect(m).toBeLessThan(60);
  });

  test("opening every combo at once still leaves no top-level overlap", () => {
    const specs: Parameters<typeof makeStore>[0] = [];
    for (let c = 0; c < 5; c++) {
      specs.push({ combo: `c${c}` });
      for (let n = 0; n < 6; n++) specs.push({ node: `c${c}n${n}`, parent: `c${c}` });
      if (c) specs.push({ link: `l${c}`, from: `c${c}n0`, to: `c${c - 1}n1` });
    }
    const store = makeStore(specs);
    const before = layout(store);
    const prev = new Map([...before].map(([id, b]) => [id, { x: b.x, y: b.y }]));
    for (let c = 0; c < 5; c++) store.upsertCombo({ id: `c${c}` }, null, true);
    const after = layout(store, { prev, energy: 0.8 });
    const tops = [...Array(5)].map((_, c) => after.get(`c${c}`)!);
    for (let i = 0; i < tops.length; i++)
      for (let j = i + 1; j < tops.length; j++)
        expect(dist(tops[i]!, tops[j]!)).toBeGreaterThanOrEqual(tops[i]!.r + tops[j]!.r);
  });

  test("pinned top-level items stay exactly where they were dropped", () => {
    const pins = new Map([["n2", { x: 500, y: -300 }]]);
    const boxes = layout(ring(6), { pins });
    expect(boxes.get("n2")).toMatchObject({ x: 500, y: -300 });
  });

  test("absolute child position = parent position + local offset", () => {
    const boxes = layout(networkStore({ city: true }), { arrange: "grid" });
    const city = boxes.get("city")!;
    const subA = boxes.get("subA")!;
    expect(dist(city, subA)).toBeLessThan(city.r);
  });
});
