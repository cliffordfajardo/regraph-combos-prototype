import { leafDescendants, type ChartModel, type Id } from "./model";

export interface PathResult {
  nodes: Id[];
  links: Id[];
}

export interface ShortestPathOptions {
  /**
   * 'nodes': walk the underlying leaf graph, ignoring combo open/closed state.
   * 'combos': walk the graph as currently drawn, where a closed combo is a single hop.
   */
  traverse?: "nodes" | "combos";
}

type Adjacency = Map<Id, { to: Id; via: Id }[]>;

function addEdge(adj: Adjacency, a: Id, b: Id, via: Id) {
  let list = adj.get(a);
  if (!list) adj.set(a, (list = []));
  list.push({ to: b, via });
}

function bfs(adj: Adjacency, sources: Id[], targets: Set<Id>): PathResult | null {
  const prev = new Map<Id, { from: Id; via: Id } | null>();
  const queue: Id[] = [];
  for (const s of sources) {
    if (prev.has(s)) continue;
    prev.set(s, null);
    queue.push(s);
  }
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head]!;
    if (targets.has(cur)) {
      const nodes: Id[] = [];
      const links: Id[] = [];
      let step: Id | undefined = cur;
      while (step !== undefined) {
        nodes.push(step);
        const p = prev.get(step);
        if (!p) break;
        links.push(p.via);
        step = p.from;
      }
      return { nodes: nodes.reverse(), links: links.reverse() };
    }
    for (const e of adj.get(cur) ?? []) {
      if (prev.has(e.to)) continue;
      prev.set(e.to, { from: cur, via: e.via });
      queue.push(e.to);
    }
  }
  return null;
}

/** Unweighted shortest path (BFS). Returns null when the endpoints are disconnected. */
export function shortestPath(
  model: ChartModel,
  from: Id,
  to: Id,
  { traverse = "combos" }: ShortestPathOptions = {},
): PathResult | null {
  const { store, visibility } = model;
  const adj: Adjacency = new Map();

  if (traverse === "combos") {
    const a = visibility.rep.get(from);
    const b = visibility.rep.get(to);
    if (a === undefined || b === undefined) return null;
    for (const l of model.links) {
      addEdge(adj, l.from, l.to, l.id);
      addEdge(adj, l.to, l.from, l.id);
    }
    return bfs(adj, [a], new Set([b]));
  }

  for (const l of store.links.values()) {
    if (!store.items.has(l.from) || !store.items.has(l.to)) continue;
    addEdge(adj, l.from, l.to, l.id);
    addEdge(adj, l.to, l.from, l.id);
  }
  const endpoints = (id: Id) => {
    const leaves = leafDescendants(store, id);
    return leaves.length ? leaves : store.items.has(id) ? [id] : [];
  };
  const sources = endpoints(from);
  const targets = new Set(endpoints(to));
  if (!sources.length || !targets.size) return null;
  return bfs(adj, sources, targets);
}

export interface GroupNode<N> {
  kind: "group";
  /** Stable, path-qualified key, e.g. "city=Edinburgh/subnet=192.168.91.0". */
  key: string;
  property: string;
  value: string;
  depth: number;
  children: GroupTree<N>[];
}

export interface GroupLeaf<N> {
  kind: "leaf";
  node: N;
}

export type GroupTree<N> = GroupNode<N> | GroupLeaf<N>;

export interface Groupable {
  id: string;
  data?: Record<string, unknown> | unknown;
  [key: string]: unknown;
}

export function readProperty(node: Groupable, property: string): string | undefined {
  const data = node.data;
  const fromData =
    data && typeof data === "object" ? (data as Record<string, unknown>)[property] : undefined;
  const v = fromData ?? node[property];
  return v === undefined || v === null ? undefined : String(v);
}

/**
 * Groups nodes into nested groups by successive property values, `level` properties deep.
 * Nodes lacking a property stay ungrouped at that level. Group order follows first appearance.
 */
export function groupByProperties<N extends Groupable>(
  nodes: readonly N[],
  properties: readonly string[],
  level: number = properties.length,
): GroupTree<N>[] {
  const depthLimit = Math.max(0, Math.min(level, properties.length));

  const build = (items: readonly N[], depth: number, prefix: string): GroupTree<N>[] => {
    if (depth >= depthLimit) return items.map((node) => ({ kind: "leaf", node }));
    const property = properties[depth]!;
    const out: GroupTree<N>[] = [];
    const buckets = new Map<string, N[]>();
    const order: (string | N)[] = [];
    for (const node of items) {
      const value = readProperty(node, property);
      if (value === undefined) {
        order.push(node);
        continue;
      }
      let bucket = buckets.get(value);
      if (!bucket) {
        buckets.set(value, (bucket = []));
        order.push(value);
      }
      bucket.push(node);
    }
    for (const entry of order) {
      if (typeof entry !== "string") {
        out.push({ kind: "leaf", node: entry });
        continue;
      }
      const key = `${prefix}${property}=${entry}`;
      out.push({
        kind: "group",
        key,
        property,
        value: entry,
        depth,
        children: build(buckets.get(entry)!, depth + 1, `${key}/`),
      });
    }
    return out;
  };

  return build(nodes, 0, "");
}
