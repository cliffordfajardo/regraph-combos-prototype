import { describe, expect, test } from "bun:test";
import { aggregateLinks, deriveModel, resolveVisible, summaryLinkId, ChartStore } from "../src/lib/model";
import { networkStore } from "./fixtures";

describe("resolveVisible", () => {
  test("a closed top-level combo represents all of its descendants", () => {
    const { rep, visible } = resolveVisible(networkStore());
    expect(visible.sort()).toEqual(["city", "hub"]);
    for (const id of ["subA", "subB", "a1", "a2", "b1", "b2"]) expect(rep.get(id)).toBe("city");
    expect(rep.get("hub")).toBe("hub");
  });

  test("the outermost closed ancestor wins over nearer closed ancestors", () => {
    const { rep } = resolveVisible(networkStore({ city: false, subA: false }));
    expect(rep.get("a1")).toBe("city");
  });

  test("opening a combo exposes its children; closed children represent their own contents", () => {
    const v = resolveVisible(networkStore({ city: true }));
    expect(new Set(v.visible)).toEqual(new Set(["city", "subA", "subB", "hub"]));
    expect(v.rep.get("a1")).toBe("subA");
    expect(v.rep.get("b2")).toBe("subB");
    expect(v.depth.get("a1")).toBe(2);
  });

  test("fully open nesting shows every leaf as itself, parents before children", () => {
    const v = resolveVisible(networkStore({ city: true, subA: true, subB: true }));
    expect(v.rep.get("a1")).toBe("a1");
    expect(v.visible.indexOf("city")).toBeLessThan(v.visible.indexOf("subA"));
    expect(v.visible.indexOf("subA")).toBeLessThan(v.visible.indexOf("a1"));
  });

  test("items whose parent is not registered are treated as top-level", () => {
    const s = new ChartStore();
    s.upsertNode({ id: "orphan" }, "missing");
    expect(resolveVisible(s).visible).toEqual(["orphan"]);
  });
});

describe("aggregateLinks", () => {
  test("links inside one closed combo disappear; links out of it merge into a summary", () => {
    const store = networkStore();
    const links = aggregateLinks(store, resolveVisible(store).rep);
    expect(links).toHaveLength(1);
    const [s] = links;
    expect(s!.kind).toBe("summary");
    expect(s!.id).toBe(summaryLinkId("hub", "city"));
    expect(s!.kind === "summary" && s!.count).toBe(3);
  });

  test("a single link whose endpoints are both visible as themselves stays a normal link", () => {
    const store = networkStore({ city: true, subA: true, subB: true });
    const links = aggregateLinks(store, resolveVisible(store).rep);
    expect(links.every((l) => l.kind === "link")).toBe(true);
    expect(links.map((l) => l.id).sort()).toEqual(
      ["l-a1-a2", "l-a1-b1", "l-hub-a1", "l-hub-b1", "l-hub-b2"].sort(),
    );
  });

  test("a single link rerouted to a closed combo is still a summary link", () => {
    const store = networkStore({ city: true, subA: true });
    const links = aggregateLinks(store, resolveVisible(store).rep);
    const byId = new Map(links.map((l) => [l.id, l]));
    const aToB = byId.get(summaryLinkId("a1", "subB"));
    expect(aToB?.kind).toBe("summary");
    expect(aToB?.kind === "summary" && aToB.count).toBe(1);
    const hubToB = byId.get(summaryLinkId("hub", "subB"));
    expect(hubToB?.kind === "summary" && hubToB.count).toBe(2);
    expect(byId.get("l-hub-a1")?.kind).toBe("link");
  });

  test("summaries follow their links' direction and flag mixed directions", () => {
    const store = networkStore();
    const [s] = aggregateLinks(store, resolveVisible(store).rep);
    expect(s!.kind === "summary" && [s!.from, s!.to, s!.bidirectional]).toEqual(["hub", "city", false]);
    store.upsertLink({ id: "back", from: "b2", to: "hub" });
    const [t] = aggregateLinks(store, resolveVisible(store).rep);
    expect(t!.kind === "summary" && t!.bidirectional).toBe(true);
  });

  test("summary ids do not depend on link direction", () => {
    expect(summaryLinkId("x", "y")).toBe(summaryLinkId("y", "x"));
  });

  test("links to unknown items are dropped", () => {
    const store = networkStore({ city: true, subA: true, subB: true });
    store.upsertLink({ id: "dangling", from: "a1", to: "ghost" });
    const links = aggregateLinks(store, resolveVisible(store).rep);
    expect(links.find((l) => l.id === "dangling")).toBeUndefined();
  });
});

describe("deriveModel", () => {
  test("maps original link ids to the summary that carries them", () => {
    const m = deriveModel(networkStore());
    expect(m.linkOwner.get("l-hub-b2")).toBe(summaryLinkId("hub", "city"));
    expect(m.adjacency.get("hub")?.has("city")).toBe(true);
  });
});

describe("ChartStore", () => {
  test("style-only changes bump version but not structureVersion", () => {
    const s = new ChartStore();
    s.upsertNode({ id: "n", label: "a" });
    const sv = s.structureVersion;
    const v = s.version;
    s.upsertNode({ id: "n", label: "b" });
    expect(s.version).toBe(v + 1);
    expect(s.structureVersion).toBe(sv);
    s.upsertCombo({ id: "c" }, null, false);
    s.upsertCombo({ id: "c" }, null, true);
    expect(s.structureVersion).toBe(sv + 2);
  });

  test("re-parenting moves the child between parents", () => {
    const s = new ChartStore();
    s.upsertCombo({ id: "p1" });
    s.upsertCombo({ id: "p2" });
    s.upsertNode({ id: "n" }, "p1");
    s.upsertNode({ id: "n" }, "p2");
    expect(s.childrenOf.get("p1")).toBeUndefined();
    expect(s.childrenOf.get("p2")).toEqual(["n"]);
  });
});
