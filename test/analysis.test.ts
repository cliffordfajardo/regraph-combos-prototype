import { describe, expect, test } from "bun:test";
import { groupByProperties, shortestPath } from "../src/lib/analysis";
import { deriveModel, summaryLinkId } from "../src/lib/model";
import { makeStore, networkStore } from "./fixtures";

describe("shortestPath", () => {
  test("traverse nodes walks the leaf graph even when combos are closed", () => {
    const m = deriveModel(networkStore());
    const p = shortestPath(m, "a2", "b2", { traverse: "nodes" });
    expect(p?.nodes).toEqual(["a2", "a1", "hub", "b2"]);
    expect(p?.links).toEqual(["l-a1-a2", "l-hub-a1", "l-hub-b2"]);
  });

  test("traverse combos walks the visible graph, so a closed combo is one hop", () => {
    const m = deriveModel(networkStore());
    const p = shortestPath(m, "a2", "hub", { traverse: "combos" });
    expect(p?.nodes).toEqual(["city", "hub"]);
    expect(p?.links).toEqual([summaryLinkId("city", "hub")]);
  });

  test("traverse combos uses summary links between open and closed parts", () => {
    const m = deriveModel(networkStore({ city: true, subA: true }));
    const p = shortestPath(m, "a2", "b1", { traverse: "combos" });
    expect(p?.nodes).toEqual(["a2", "a1", "subB"]);
  });

  test("a combo endpoint in node mode starts from any of its leaves", () => {
    const m = deriveModel(networkStore());
    const p = shortestPath(m, "subB", "a2", { traverse: "nodes" });
    expect(p?.nodes[0]).toBe("b1");
    expect(p?.nodes.at(-1)).toBe("a2");
    expect(p?.nodes).toHaveLength(3);
  });

  test("returns null for disconnected endpoints and a single node for from === to", () => {
    const m = deriveModel(makeStore([{ node: "x" }, { node: "y" }]));
    expect(shortestPath(m, "x", "y", { traverse: "nodes" })).toBeNull();
    expect(shortestPath(m, "x", "x", { traverse: "nodes" })).toEqual({ nodes: ["x"], links: [] });
  });
});

describe("groupByProperties", () => {
  const devices = [
    { id: "d1", data: { city: "Edinburgh", subnet: "91" } },
    { id: "d2", data: { city: "Edinburgh", subnet: "195" } },
    { id: "d3", data: { city: "London", subnet: "10" } },
    { id: "d4", data: { city: "Edinburgh", subnet: "91" } },
    { id: "d5", data: {} },
  ];

  test("level 1 groups by the first property only, in first-seen order", () => {
    const tree = groupByProperties(devices, ["city", "subnet"], 1);
    expect(tree.map((t) => (t.kind === "group" ? t.value : t.node.id))).toEqual([
      "Edinburgh",
      "London",
      "d5",
    ]);
    const edi = tree[0]!;
    expect(edi.kind === "group" && edi.children.map((c) => c.kind === "leaf" && c.node.id)).toEqual([
      "d1",
      "d2",
      "d4",
    ]);
  });

  test("level 2 nests groups with path-qualified keys", () => {
    const tree = groupByProperties(devices, ["city", "subnet"], 2);
    const edi = tree[0]!;
    if (edi.kind !== "group") throw new Error("expected group");
    expect(edi.children.map((c) => (c.kind === "group" ? c.key : "leaf"))).toEqual([
      "city=Edinburgh/subnet=91",
      "city=Edinburgh/subnet=195",
    ]);
    const s91 = edi.children[0]!;
    expect(s91.kind === "group" && s91.children.length).toBe(2);
    expect(s91.kind === "group" && s91.depth).toBe(1);
  });

  test("level 0 returns a flat list of leaves", () => {
    expect(groupByProperties(devices, ["city"], 0).every((t) => t.kind === "leaf")).toBe(true);
  });

  test("reads top-level fields when data lacks the property", () => {
    const tree = groupByProperties(
      [
        { id: "a", city: "X" },
        { id: "b", city: "X" },
      ],
      ["city"],
    );
    expect(tree).toHaveLength(1);
  });
});
