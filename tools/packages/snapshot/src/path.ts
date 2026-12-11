import { canonical, hash, key, QueryError } from "./common";
import { numeric, ref, type Options, type Query } from "./query";
import { graphEdges, graphNode } from "./tree";
import type { Evidence, Ref } from "./types";

interface Prefix {
  ref: Ref;
  id: string;
  depth: number;
  parent?: Prefix;
  evidence: Evidence[];
}

function endpoint(query: Query, options: Options, side: "from" | "to"): Ref {
  const kind = options[side + "-kind"] ?? "item";
  const id = options[side];
  const registry = options[side + "-registry"];
  if (!id) throw new QueryError("INVALID_ARGUMENT", `path requires --${side}`);
  if (kind === "tag" && !registry)
    throw new QueryError("INVALID_ARGUMENT", `Tag requires --${side}-registry`);
  const identity = ref({ kind, id, registry });
  if (!query.allObjects({ kind, id, registry: kind === "tag" ? registry : "" }).length)
    throw new QueryError("INVALID_ARGUMENT", `Path --${side} does not exist: ${kind} ${id}`);
  return identity;
}

function contains(prefix: Prefix, id: string): boolean {
  for (let p: Prefix | undefined = prefix; p; p = p.parent)
    if (p.id === id) return true;
  return false;
}

export function path(query: Query, options: Options) {
  const from = endpoint(query, options, "from"), to = endpoint(query, options, "to");
  const maxDepth = numeric(options, "max-depth", 8, 0, 32);
  const maxPaths = numeric(options, "max-paths", 5, 1, 50);
  const maxNodes = numeric(options, "max-nodes", 1000, 1, 100000);
  const maxFanout = numeric(options, "max-fanout", 100, 1, 100000);
  const time = numeric(options, "time-ms", 5000, 0, 60000);
  const goal = key(to);
  const root: Prefix = { ref: from, id: key(from), depth: 0, evidence: [] };
  const found: Prefix[] = [];
  const limits = new Set<string>();
  const stops: { node: Ref; reason: string; target: Ref | null }[] = [];
  const stop = (node: Ref, reason: string, target: Ref | null = null) => {
    limits.add(reason);
    stops.push({ node, reason, target });
  };

  // Count each admitted prefix, including converging arrivals, against the node
  // budget. Share only adjacency and parent links, never a global visited set.
  let explored = 1, cycles = 0;
  const queue: Prefix[] = [];
  if (root.id === goal) found.push(root);
  else {
    query.requireModel();
    queue.push(root);
  }
  const adjacency = new Map<string, ReturnType<typeof graphEdges>>();
  const deadline = performance.now() + time;
  search: for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    if (performance.now() >= deadline) { stop(current.ref, "time"); break; }
    let edges = adjacency.get(current.id);
    if (!edges) {
      // When first seen at the depth limit, all subsequent visits are also
      // at the limit. Keep just enough targets to look past every ancestor.
      const cap = current.depth === maxDepth ? Math.min(maxDepth, maxFanout) : maxFanout;
      edges = graphEdges(query, current.ref, "downstream").slice(0, cap + 1);
      adjacency.set(current.id, edges);
    }
    if (performance.now() >= deadline) { stop(current.ref, "time"); break; }
    for (const [index, edge] of edges.entries()) {
      const { target, evidence } = edge;
      if (performance.now() >= deadline) { stop(current.ref, "time", target); break search; }
      const id = key(target);
      if (index >= maxFanout) { stop(current.ref, "fanout", target); break; }
      if (contains(current, id)) { cycles++; continue; }
      if (current.depth >= maxDepth) { stop(current.ref, "depth", target); break; }
      // Report a path limit only after witnessing another complete simple path.
      if (id === goal && found.length === maxPaths) { stop(current.ref, "paths", target); break search; }
      if (explored >= maxNodes) { stop(current.ref, "nodes", target); break search; }
      const next = { ref: target, id, depth: current.depth + 1, parent: current, evidence };
      explored++;
      if (id === goal) found.push(next);
      else queue.push(next);
    }
  }

  // Only hydrate rules and names for returned paths, outside the traversal timer.
  const details = new Map<string, ReturnType<typeof graphNode>>();
  const results = found.map((end, path_index) => {
    const chain: Prefix[] = [];
    for (let p: Prefix | undefined = end; p; p = p.parent) chain.push(p);
    chain.reverse();
    const nodes = chain.map(p => {
      if (!details.has(p.id)) details.set(p.id, graphNode(query, p.ref, options));
      return details.get(p.id)!;
    });
    const links = chain.slice(1).map(p => ({ from: p.parent!.ref, to: p.ref, evidence: p.evidence }));
    const steps = end.depth ? nodes.filter(n => ["recipe", "loot_table"].includes(n.ref.kind)).length : 0;
    return { path_index, edge_count: end.depth, step_count: steps, nodes, links };
  });
  return { results, extra: {
    path: { from, to, reachable: results.length > 0, found_paths: results.length,
      shortest_edges: results[0]?.edge_count ?? null, explored_nodes: explored,
      cycles_avoided: cycles, depth_unit: "graph_edge" },
    result_identity: hash(canonical(results)),
    execution: { finished: true, truncated: !!limits.size, limits: [...limits].sort(), stops },
  } };
}
