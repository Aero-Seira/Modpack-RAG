import { Query, Options } from "./query";
import { key, canonical, QueryError } from "./common";
import { KIND_REGISTRIES } from "./types";
function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        next[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    previous = next;
  }
  return previous[b.length];
}
export function lookup(query: Query, options: Options): any {
  if (!options.id) return {};
  const input = options.id;
  const exists = query
    .allObjects({ kind: options.kind, id: input, registry: options.registry })
    .some(
      (o) =>
        o.id === input &&
        (!options.kind || o.kind === options.kind) &&
        (!options.registry ||
          (o.registry ?? o.attributes.registry) === options.registry),
    );
  if (exists)
    return {
      lookup: {
        input,
        exists,
        matches_filter: query.filtered(options).length > 0,
        candidates: [],
        pool_truncated: false,
        list_truncated: false,
        pool_size: 0,
      },
    };
  const pool = query
    .filtered({ ...options, id: "" })
    .sort(
      (a, b) =>
        Number(b.namespace === input.split(":")[0]) -
          Number(a.namespace === input.split(":")[0]) ||
        a.id.localeCompare(b.id, "en"),
    );
  const candidates = pool
    .slice(0, 1000)
    .map((o) => ({
      kind: o.kind,
      id: o.id,
      registry: o.registry,
      score:
        1 -
        distance(input.slice(0, 256), o.id.slice(0, 256)) /
          Math.max(input.length, o.id.length, 1),
    }))
    .filter((o) => o.score >= 0.35)
    .sort((a, b) => b.score - a.score || key(a).localeCompare(key(b), "en"));
  return {
    lookup: {
      input,
      exists: false,
      candidates: candidates.slice(0, 5),
      pool_truncated: pool.length > 1000,
      list_truncated: candidates.length > 5,
      pool_size: Math.min(pool.length, 1000),
      pool_available: pool.length,
    },
  };
}
export function facets(query: Query, options: Options): any[] {
  if (!["mod", "tag", "type"].includes(options.facet))
    throw new QueryError("INVALID_ARGUMENT", "--facet must be mod/tag/type");
  const filter = { ...options };
  delete filter[options.facet];
  const objects = query.filtered(filter);
  const groups = new Map<string, any>();
  const recipeType = options.facet === "type" && query.snapshot.db.prepare("SELECT runtime_type FROM recipes WHERE id=?");
  const memberTags = options.facet === "tag" && query.snapshot.db.prepare(
    "SELECT tag_id AS value,registry FROM tag_members WHERE registry=? AND member_id=? ORDER BY tag_id",
  );
  for (const object of objects) {
    let values: any[] = [];
    if (options.facet === "mod") values = [{ value: object.namespace }];
    if (recipeType) {
      const type =
        object.kind === "recipe"
          ? recipeType.get(object.id)?.runtime_type
          : (object.attributes.serializer ?? object.attributes.type);
      if (type) values = [{ value: type }];
    }
    if (memberTags) {
      const registry =
        KIND_REGISTRIES[object.kind as keyof typeof KIND_REGISTRIES];
      if (registry)
        values = memberTags.all(registry, object.id);
    }
    for (const value of values) {
      const id = canonical(value);
      if (!groups.has(id)) groups.set(id, { ...value, count: 0 });
      groups.get(id).count++;
    }
  }
  return [...groups.values()].sort((a, b) =>
    canonical(a).localeCompare(canonical(b), "en"),
  );
}
export function setOperation(query: Query, options: Options): any[] {
  if (!["union", "difference"].includes(options.operation))
    throw new QueryError(
      "INVALID_ARGUMENT",
      "--operation must be union/difference",
    );
  let left: Options, right: Options;
  try {
    left = JSON.parse(options.left);
    right = JSON.parse(options.right);
  } catch {
    throw new QueryError(
      "INVALID_ARGUMENT",
      "--left/--right must be filter JSON",
    );
  }
  const allowed = [
    "kind",
    "id",
    "registry",
    "text",
    "mod",
    "tag",
    "type",
    "property",
    "parameter",
    "lang",
    "component",
    "has",
    "where",
  ];
  for (const filter of [left, right])
    if (
      !filter ||
      Array.isArray(filter) ||
      typeof filter !== "object" ||
      Object.entries(filter).some(
        ([k, v]) => !allowed.includes(k) || typeof v !== "string",
      )
    )
      throw new QueryError("INVALID_ARGUMENT", "Invalid set filter");
  const asRef = (o: any) =>
    o.kind === "tag"
      ? { kind: o.kind, registry: o.registry, id: o.id }
      : { kind: o.kind, id: o.id };
  const l = new Map(query.filtered(left).map((o) => [key(asRef(o)), o]));
  const r = new Map(query.filtered(right).map((o) => [key(asRef(o)), o]));
  const ids =
    options.operation === "union"
      ? new Set([...l.keys(), ...r.keys()])
      : new Set([...l.keys()].filter((id) => !r.has(id)));
  return [...ids]
    .sort()
    .map((id) => ({
      ...(l.get(id) || r.get(id)),
      set_evidence: {
        left: l.get(id)?.match ?? null,
        right: r.get(id)?.match ?? null,
        operation: options.operation,
      },
    }));
}
