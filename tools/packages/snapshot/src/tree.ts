import { Query, Options, numeric, ref } from "./query";
import type { Ref, Evidence } from "./types";
import { canonical, hash, key, parseJson, QueryError } from "./common";

export function graphEdges(query: Query, identity: Ref, direction: string) {
  const rule = ["recipe", "loot_table"].includes(identity.kind);
  const evidence = query.edges([identity], rule ? "out" : "in", "interpreted");
  const grouped = new Map<string, { target: Ref; evidence: Evidence[] }>();
  for (const e of evidence) {
    if (!e.resolved || !["recipe", "loot_table"].includes(e.source.kind)) continue;
    const output = ["output", "loot"].includes(e.role) && (e.count === null || e.count > 0);
    const input = ["input", "catalyst", "container"].includes(e.role);
    const take = direction === "upstream" ? (rule ? input : output) : (rule ? output : input);
    if (!take) continue;
    const target = rule ? e.target : e.source;
    // Store expanded members for navigation; the tag expression remains on the recipe node.
    if (target.kind === "tag") continue;
    const k = key(target), group = grouped.get(k) ?? { target, evidence: [] };
    group.evidence.push(e); grouped.set(k, group);
  }
  const bindings = direction === "upstream" && identity.kind === "loot_table"
    ? query.snapshot.db.prepare("SELECT * FROM bindings WHERE target_kind='loot_table' AND target_id=? AND resolved=1 ORDER BY kind,source_id").all(identity.id)
    : direction === "downstream" && ["block", "entity"].includes(identity.kind)
      ? query.snapshot.db.prepare("SELECT * FROM bindings WHERE kind=? AND source_id=? AND target_kind='loot_table' AND resolved=1 ORDER BY target_id").all(identity.kind, identity.id)
      : [];
  for (const binding of bindings) {
    const source: Ref = { kind: binding.kind, id: binding.source_id };
    const target: Ref = { kind: "loot_table", id: binding.target_id };
    const adjacent = direction === "upstream" ? source : target;
    const details = parseJson(binding.evidence_json);
    const edge: Evidence = { source, target, level: "interpreted", role: "loot_table_binding", slot: null, branch: "", pointer: "",
      api: details?.api, count: null, unit: null, conditions: [], functions: [], via: [], resolved: true, adapter: "runtime_binding" };
    grouped.set(key(adjacent), { target: adjacent, evidence: [edge] });
  }
  return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b, "en")).map(([, e]) => e);
}

export function graphNode(query: Query, identity: Ref, options: Options) {
  const { kind, id } = identity;
  const object = query.snapshot.objects({ kind, id })[0];
  const node = { ref: identity, display_name: object ? query.name(object, options.lang, options["name-view"]) : null };
  if (kind !== "recipe" && kind !== "loot_table") return node;
  const projection = query.projection(identity);
  const rule = projection ? { adapter: projection.adapter, inputs: projection.inputs, outputs: projection.outputs,
    parameters: projection.parameters, input_status: projection.input_status, output_status: projection.output_status,
    unknown: projection.unknown, input_combination: kind === "recipe" ? "all_slots" : "loot_expression",
    slot_combination: "ingredient_expression" } : null;
  return {
    ...node, rule, details_query: { command: "show", options: { kind, id } },
    ...(kind === "loot_table" ? { bindings: query.snapshot.db.prepare(
      "SELECT * FROM bindings WHERE target_kind='loot_table' AND target_id=? ORDER BY kind,source_id").all(id) } : {}),
  };
}

/** A graph of rule applications. Node visitation never removes a second connecting edge. */
export function tree(query: Query, options: Options): any {
  const direction = options.direction ?? "upstream";
  if (!["upstream", "downstream"].includes(direction))
    throw new QueryError("INVALID_ARGUMENT", "tree --direction must be upstream or downstream");
  const seed = ref({ ...options, kind: options.kind ?? "item" });
  const detail = query.show({ kind: seed.kind, id: seed.id, ...(seed.kind === "tag" ? { registry: seed.registry } : {}), projection: "none" })[0];
  if (!detail.exists) throw new QueryError("INVALID_ARGUMENT", "Tree root does not exist: " + seed.id);
  const maxDepth = numeric(options, "max-depth", 4, 0, 100);
  const maxNodes = numeric(options, "max-nodes", 250, 1, 100000);
  const maxFanout = numeric(options, "max-fanout", 100, 1, 100000);
  const time = numeric(options, "time-ms", 5000, 0, 60000);
  query.requireModel();
  const nodes = new Map<string, any>();
  const queue: any[] = [];
  const stops: any[] = [];
  const limits = new Set<string>();
  const add = (identity: Ref, depth: number) => {
    const node = { ref: identity, depth, links: [] as any[], frontier: [] as any[] };
    nodes.set(key(identity), node); queue.push(node); return node;
  };
  add(seed, 0);
  const stop = (node: any, reason: string, target?: Ref) => {
    limits.add(reason);
    const boundary = { reason, target: target ?? null,
      continue_with: { command: "tree", options: { kind: node.ref.kind, id: node.ref.id, direction,
        ...(node.ref.registry ? { registry: node.ref.registry } : {}) } } };
    node.frontier.push(boundary); stops.push({ node: node.ref, ...boundary });
  };
  const start = performance.now();
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    if (performance.now() - start >= time) {
      for (const pending of queue.slice(i)) stop(pending, "time");
      break;
    }
    const edges = graphEdges(query, node.ref, direction);
    if (node.depth >= maxDepth) { if (edges.length) stop(node, "depth"); continue; }
    for (let j = 0; j < edges.length; j++) {
      const edge = edges[j];
      if (j >= maxFanout) { stop(node, "fanout", edge.target); continue; }
      if (performance.now() - start >= time) { stop(node, "time", edge.target); continue; }
      if (!nodes.has(key(edge.target))) {
        if (nodes.size >= maxNodes) { stop(node, "nodes", edge.target); continue; }
        add(edge.target, node.depth + 1);
      }
      node.links.push({ to: edge.target, evidence: edge.evidence });
    }
  }
  // Iterative strongly connected components: preserve cycles without recursion depth limits.
  const visited = new Set<string>(), finish: string[] = [];
  const reverse = new Map([...nodes.keys()].map(id => [id, [] as string[]]));
  for (const [id, node] of nodes) for (const link of node.links) reverse.get(key(link.to))!.push(id);
  for (const id of nodes.keys()) {
    if (visited.has(id)) continue;
    visited.add(id);
    const stack = [{ id, next: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1], links = nodes.get(frame.id).links;
      if (frame.next >= links.length) { finish.push(frame.id); stack.pop(); continue; }
      const next = key(links[frame.next++].to);
      if (!visited.has(next)) { visited.add(next); stack.push({ id: next, next: 0 }); }
    }
  }
  let cycleId = 0;
  visited.clear();
  for (const id of finish.reverse()) {
    if (visited.has(id)) continue;
    const members: string[] = [], stack = [id]; visited.add(id);
    while (stack.length) {
      const next = stack.pop()!; members.push(next);
      for (const parent of reverse.get(next)!) if (!visited.has(parent)) { visited.add(parent); stack.push(parent); }
    }
    if (members.length > 1 || nodes.get(id).links.some((link: any) => key(link.to) === id)) {
      const group = ++cycleId;
      for (const member of members) nodes.get(member).cycle_group = group;
    }
  }
  for (const node of nodes.values()) Object.assign(node, graphNode(query, node.ref, options));
  const results = [...nodes.values()];
  return { results, extra: {
    graph: { roots: [seed], direction, node_count: nodes.size,
      edge_count: results.reduce((n, r) => n + r.links.length, 0), cycle_groups: cycleId,
      depth_unit: "graph_edge", interpretation: "rule_dependencies" },
    result_identity: hash(canonical(results)),
    execution: { finished: true, truncated: !!limits.size, limits: [...limits].sort(), stops },
  } };
}
