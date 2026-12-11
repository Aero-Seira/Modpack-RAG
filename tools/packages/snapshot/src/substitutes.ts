import { canonical, key, parseJson, QueryError } from "./common";
import type { Options, Query } from "./query";
import type { Json, Ref } from "./types";

type Candidate = { kind: "item" | "fluid"; id: string };
type Match = {
  status: "verified" | "conditional" | "conditional_runtime_stack";
  counts: (number | null)[];
  via: Ref[];
  conditions: Json[];
};
type Predicate = (candidate: Candidate) => Match | null;

function record(value: unknown): value is Record<string, Json> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function distinct<T>(values: T[]): T[] {
  return [...new Map(values.map(value => [canonical(value), value])).values()];
}

function combine(predicates: Predicate[], intersection: boolean): Predicate {
  return candidate => {
    const matches = predicates.map(test => test(candidate)).filter((m): m is Match => m !== null);
    if (!matches.length || (intersection && matches.length !== predicates.length)) return null;
    if (matches.length === 1) return matches[0];
    const verified = (m: Match) => m.status === "verified";
    const certain = intersection ? matches.every(verified) : matches.some(verified);
    // Keep distinct alternatives disjunctive, including an unrestricted branch.
    const conditions = !intersection && matches.some(m => m.conditions.length)
      ? [{ kind: "alternatives", branches: matches.map(m => ({
          match_status: m.status, counts: m.counts, conditions: m.conditions,
        })) }]
      : distinct(matches.flatMap(m => m.conditions));
    return {
      status: certain ? "verified" : matches.some(m => m.status === "conditional")
        ? "conditional" : "conditional_runtime_stack",
      via: distinct(matches.flatMap(m => m.via)),
      counts: [...new Set(matches.flatMap(m => m.counts))],
      conditions,
    };
  };
}

function ingredientEvaluator(query: Query) {
  const db = query.snapshot.db;
  const tag = db.prepare("SELECT members_known FROM tags WHERE registry=? AND id=?");
  const members = db.prepare("SELECT member_id FROM tag_members WHERE registry=? AND tag_id=? ORDER BY member_id");
  const defaults = db.prepare(
    "SELECT value_json FROM observations WHERE kind='item' AND object_id=? AND pointer='/default_components' AND status='ok'",
  );
  const object = db.prepare("SELECT id,translation_key FROM objects WHERE kind=? AND id=?");
  const objects = new Map<string, { id: string; translation_key: string | null } | null>();
  function resolve(candidate: Candidate) {
    const id = key(candidate);
    if (!objects.has(id)) objects.set(id, object.get(candidate.kind, candidate.id) ?? null);
    return objects.get(id);
  }

  function defaultComponents(id: string) {
    const row = defaults.get(id);
    if (!row) return null;
    try {
      const value: unknown = parseJson(row.value_json);
      return record(value) ? value : null;
    } catch {
      return null;
    }
  }

  return (expression: Json) => {
    // Only positive, enumerable branches introduce IDs. Evaluate the whole predicate
    // for each ID so an unknown intersection child can constrain a known sibling.
    const pool = new Map<string, Candidate>();
    const opaque: Json[] = [];
    const unresolved = new Set<string>();
    function unknown(node: Json, reason: string): Predicate {
      opaque.push({ reason, expression: node });
      const pointer = record(node) ? node.pointer ?? null : null;
      return () => ({ status: "conditional", counts: [], via: [], conditions: [{ pointer, reason }] });
    }

    function compile(node: Json, positive: boolean): Predicate {
      if (!record(node)) return unknown(node, "Missing ingredient expression");
      const { kind, pointer } = node;
      if (kind === "empty") return () => null;
      if (kind === "item" || kind === "fluid" || kind === "tag") {
        if (typeof node.id !== "string" || !node.id)
          return unknown(node, "Missing ingredient ID");
        const via: Ref[] = [];
        const ids = new Set<string>();
        let target: Candidate["kind"];
        if (kind === "tag") {
          const registry = node.registry;
          if (registry !== "minecraft:item" && registry !== "minecraft:fluid")
            return unknown(node, "Unsupported tag registry");
          target = registry === "minecraft:item" ? "item" : "fluid";
          const row = tag.get(registry, node.id);
          if (!row?.members_known) {
            const test = unknown(node, row ? "Unknown tag membership" : "Unresolved tag");
            return candidate => candidate.kind === target ? test(candidate) : null;
          }
          via.push({ kind, registry, id: node.id });
          for (const row of members.all(registry, node.id)) ids.add(row.member_id);
        } else {
          target = kind;
          ids.add(node.id);
          const ref: Candidate = { kind, id: node.id };
          if (!resolve(ref)) unresolved.add(key(ref));
        }
        if (positive) for (const id of ids) {
          const ref: Candidate = { kind: target, id };
          pool.set(key(ref), ref);
        }
        const count = typeof node.count === "number" && Number.isSafeInteger(node.count) && node.count > 0
          ? node.count : null;
        return candidate => candidate.kind === target && ids.has(candidate.id)
          ? { status: count === null ? "conditional" : "verified", counts: [count], via, conditions: [] } : null;
      }
      if (kind === "alternatives" || kind === "intersection") {
        if (!Array.isArray(node.children) || (kind === "intersection" && !node.children.length))
          return unknown(node, "Missing ingredient branches");
        return combine(node.children.map(child => compile(child, positive)), kind === "intersection");
      }
      if (kind === "difference") {
        const base = compile(node.base, positive);
        const subtracted = compile(node.subtracted, false);
        return candidate => {
          const match = base(candidate);
          if (!match) return null;
          const excluded = subtracted(candidate);
          if (!excluded) return match;
          if (excluded.status === "verified") return null;
          return {
            ...match, status: "conditional",
            conditions: [...match.conditions, {
              kind, pointer, reason: "Exclusion depends on unresolved facts or stack components",
              subtracted: excluded.conditions,
            }],
          };
        };
      }
      if (kind === "components" && Array.isArray(node.items)) {
        const items = combine(node.items.map(id => {
          if (typeof id !== "string") return unknown(node, "Unsupported component item selector");
          return compile(id.startsWith("#")
            ? { kind: "tag", registry: "minecraft:item", id: id.slice(1), pointer, count: 1 }
            : { kind: "item", id, pointer, count: 1 }, positive);
        }), false);
        const { components, strict } = node;
        const required = record(components) && typeof strict === "boolean" &&
          Object.entries(components).every(([name, value]) => !!name && !name.startsWith("!") && value !== null)
          ? Object.entries(components) : null;
        if (!required) opaque.push({ reason: "Unsupported component predicate", expression: node });
        return candidate => {
          if (candidate.kind !== "item") return null;
          const match = items(candidate);
          if (!match) return null;
          // Strict compares with a default stack patched with the required components.
          // On a default stack both modes therefore compare just the specified keys.
          const data = defaultComponents(candidate.id);
          const satisfied = required && data
            ? required.every(([name, value]) =>
                Object.hasOwn(data, name) && canonical(data[name]) === canonical(value))
            : null;
          const condition = { kind, pointer, strict, components,
            default_stack: satisfied === null ? "unknown" : satisfied ? "match" : "mismatch" };
          return {
            ...match,
            status: satisfied === null || match.status === "conditional" ? "conditional"
              : satisfied ? "verified" : "conditional_runtime_stack",
            conditions: [...match.conditions, condition],
          };
        };
      }
      return unknown(node, "Unsupported ingredient predicate");
    }

    const test = compile(expression, true);
    const matches = [];
    for (const id of [...pool.keys()].sort()) {
      const candidate = pool.get(id)!;
      const match = test(candidate);
      // A purely opaque alternative supplies no positive evidence for an ID.
      if (!match?.counts.length) continue;
      const item = resolve(candidate);
      unresolved.delete(id);
      const count = match.counts.length === 1 ? match.counts[0] : null;
      if (count === null)
        match.conditions.push({ reason: "Unknown or ambiguous quantity", counts: match.counts });
      matches.push({ candidate, item, count, via: match.via, conditions: match.conditions,
        match_status: !item ? "unresolved" : count === null ? "conditional" : match.status });
    }
    // References in a disjoint intersection or an exclusion may never reach a result row.
    return { matches, opaque, unresolvedOutsideResults: unresolved.size };
  };
}

export function substitutes(query: Query, options: Options) {
  const recipe_id = options.recipe ?? options.id;
  if (!recipe_id || (options.id !== undefined && options.id !== recipe_id))
    throw new QueryError("INVALID_ARGUMENT", "Specify one recipe ID with --recipe or --id");
  const selected = options.slot === undefined ? null : Number(options.slot);
  if (selected !== null && (!String(options.slot).trim() || !Number.isSafeInteger(selected) || selected < 0))
    throw new QueryError("INVALID_ARGUMENT", "--slot must be a non-negative integer");
  if (!["default", "effective"].includes(options["name-view"] ?? "effective"))
    throw new QueryError("INVALID_ARGUMENT", "--name-view must be default or effective");
  if (!query.snapshot.objects({ kind: "recipe", id: recipe_id }).length)
    throw new QueryError("INVALID_ARGUMENT", "Recipe does not exist: " + recipe_id);
  const projection = query.projection({ kind: "recipe", id: recipe_id });
  const coverage = query.coverage("show", { kind: "recipe", id: recipe_id });
  function gap(reason: string) {
    coverage.status = "partial";
    coverage.gaps.push(reason);
  }
  if (!projection?.adapter || projection.adapter === "unsupported") {
    const row = query.snapshot.db.prepare(
      "SELECT body FROM expressions WHERE kind='recipe' AND object_id=? AND representation='runtime_codec' ORDER BY pointer LIMIT 1",
    ).get(recipe_id);
    let raw_expression = row?.body ?? null;
    try { raw_expression = parseJson(raw_expression); } catch { /* Preserve malformed codec text. */ }
    coverage.unexplained = 1;
    gap("Recipe inputs have no interpreted projection. Inspect the runtime codec expression with show.");
    return { results: [], extra: { coverage, substitutes: {
      recipe_id, adapter: null, explained: false, slots: [], evaluated_slots: [], raw_expression,
    } } };
  }

  const inputs = (projection.inputs as { slot: number; expression: Json }[])
    .filter(input => selected === null || selected === input.slot)
    .sort((a, b) => a.slot - b.slot);
  if (selected !== null && !inputs.length)
    throw new QueryError("INVALID_ARGUMENT", "Recipe has no input slot " + selected);
  if (projection.adapter_version_status === "unverified_mod_version")
    gap("Recipe adapter has not been verified for the installed mod version");
  const parameters = projection.parameters;
  const conditions = Array.isArray(parameters.conditions) ? [...parameters.conditions] : [];
  if (parameters.soup_base !== undefined) conditions.push({ soup_base: parameters.soup_base });
  if (parameters.requiresLearning) conditions.push({ requires_learning: true });
  if (parameters.heat_requirement !== undefined) conditions.push({ heat_requirement: parameters.heat_requirement });

  const evaluate = ingredientEvaluator(query);
  const results = [];
  const evaluated_slots = [];
  for (const { slot, expression } of inputs) {
    const { matches, opaque, unresolvedOutsideResults } = evaluate(expression);
    let verified_count = 0, unresolved_count = 0;
    for (const { candidate, item, count, via, match_status, conditions: predicates } of matches) {
      if (!item) unresolved_count++;
      else if (match_status === "verified") verified_count++;
      results.push({ recipe_id, slot, candidate,
        display_name: item ? query.name(item, options.lang, options["name-view"]) : null,
        resolved: !!item, count, unit: candidate.kind === "fluid" ? "mB" : "item",
        match_status, conditions: [...conditions, ...predicates], via });
    }
    const candidate_count = matches.length;
    const conditional_count = candidate_count - verified_count - unresolved_count;
    const unresolvedRefs = unresolved_count + unresolvedOutsideResults;
    const incomplete = opaque.length || conditional_count || unresolvedRefs;
    if (incomplete)
      gap(`Slot ${slot} has ${opaque.length} unknown predicates, ${conditional_count} conditional candidates and ${unresolvedRefs} unresolved references`);
    const evaluation_status = candidate_count
      ? (incomplete ? "partial" : "ok")
      : (incomplete ? "unknown" : "empty");
    evaluated_slots.push({ slot, expression,
      evaluation_status,
      candidate_count, verified_count, conditional_count, unresolved_count, opaque });
  }
  return { results, extra: { coverage, substitutes: {
    recipe_id, adapter: projection.adapter, adapter_version_status: projection.adapter_version_status ?? null,
    explained: true, evaluated_slots,
  } } };
}
