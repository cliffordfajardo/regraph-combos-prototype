import { ChartStore, type Id } from "../src/lib/model";

type Spec =
  | { node: Id; parent?: Id }
  | { combo: Id; parent?: Id; open?: boolean }
  | { link: Id; from: Id; to: Id };

export function makeStore(specs: Spec[]): ChartStore {
  const store = new ChartStore();
  for (const s of specs) {
    if ("node" in s) store.upsertNode({ id: s.node }, s.parent ?? null);
    else if ("combo" in s) store.upsertCombo({ id: s.combo }, s.parent ?? null, s.open ?? false);
    else store.upsertLink({ id: s.link, from: s.from, to: s.to });
  }
  return store;
}

/** A city (combo) with two subnets (combos), each with two devices, plus an outside node. */
export function networkStore(opts: { city?: boolean; subA?: boolean; subB?: boolean } = {}) {
  return makeStore([
    { combo: "city", open: opts.city ?? false },
    { combo: "subA", parent: "city", open: opts.subA ?? false },
    { combo: "subB", parent: "city", open: opts.subB ?? false },
    { node: "a1", parent: "subA" },
    { node: "a2", parent: "subA" },
    { node: "b1", parent: "subB" },
    { node: "b2", parent: "subB" },
    { node: "hub" },
    { link: "l-a1-a2", from: "a1", to: "a2" },
    { link: "l-a1-b1", from: "a1", to: "b1" },
    { link: "l-hub-a1", from: "hub", to: "a1" },
    { link: "l-hub-b2", from: "hub", to: "b2" },
    { link: "l-hub-b1", from: "hub", to: "b1" },
  ]);
}
