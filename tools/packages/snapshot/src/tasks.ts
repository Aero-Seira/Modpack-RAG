import type { Query, Options } from "./query";
import { features, compareFeatures } from "./features";
import { compactComparison } from "./discovery";
import type { Evidence, Ref } from "./types";
import { KIND_REGISTRIES, OBJECT_KINDS } from "./types";
import { key, parseJson, QueryError, canonical } from "./common";
function identities(options: Options): Ref[] {
  const kind = options.kind ?? "item";
  if (![...OBJECT_KINDS, "tag"].includes(kind as any))
    throw new QueryError("INVALID_ARGUMENT", "Unknown object kind");
  if (!options.id) throw new QueryError("INVALID_ARGUMENT", "--id is required");
  return [...new Set(options.id.split(",").map((id) => id.trim()))].map(
    (id) => {
      if (!id) throw new QueryError("INVALID_ARGUMENT", "Empty ID");
      if (kind === "tag" && !options.registry)
        throw new QueryError("INVALID_ARGUMENT", "Tag requires --registry");
      return {
        kind,
        id,
        ...(kind === "tag" ? { registry: options.registry } : {}),
      } as Ref;
    },
  );
}
export function related(
  query: Query,
  options: Options,
  mode: "sources" | "uses",
): any[] {
  const refs = identities(options);
  const edges = query.edges(refs, "in");
  const groups = new Map<string, Evidence[]>();
  for (const edge of edges) {
    const k = key(edge.source);
    const list = groups.get(k) ?? [];
    list.push(edge);
    groups.set(k, list);
  }
  const wanted =
    mode === "sources"
      ? ["output", "loot"]
      : ["input", "catalyst", "container"];
  const results: any[] = [];
  for (const list of groups.values()) {
    const source = list[0].source;
    const relevant = list.filter((e) => wanted.includes(e.role));
    const projection = query.store.projection(source, false);
    if (!relevant.length) {
      const opposite = list.some(
        (e) =>
          e.level === "interpreted" &&
          (mode === "sources"
            ? ["input", "catalyst", "container"]
            : ["output", "loot"]
          ).includes(e.role),
      );
      if (
        opposite &&
        (mode === "sources"
          ? projection?.output_status
          : projection?.input_status) === "ok"
      )
        continue;
      if (!list.some((e) => e.level === "raw_reference")) continue;
    }
    const evidence = relevant.length
      ? relevant
      : list.filter((e) => e.level === "raw_reference");
    const classification = evidence.some((e) => e.level === "interpreted")
      ? "interpreted"
      : evidence.some((e) => e.level === "display_candidate")
        ? "display_candidate"
        : "needs_reading";
    const recipe =
      source.kind === "recipe"
        ? query.snapshot.db
            .prepare(
              "SELECT id,runtime_type,serializer FROM recipes WHERE id=?",
            )
            .get(source.id)
        : null;
    const expressions = query.snapshot.db
      .prepare(
        "SELECT representation,acquisition,status,body,source_id FROM expressions WHERE kind=? AND object_id=? ORDER BY representation",
      )
      .all(source.kind, source.id);
    const preferred = expressions.filter(
      (e: any) => e.representation === "runtime_codec",
    );
    const expression = (preferred.length ? preferred : expressions).map(
      (e: any) => {
        let value;
        try {
          value = parseJson(e.body);
        } catch {
          value = e.body;
        }
        if (
          source.kind === "data_map" &&
          options.detail !== "full" &&
          value &&
          typeof value === "object"
        ) {
          const entryKeys = [
            ...new Set(
              evidence
                .filter((edge) => edge.representation === e.representation)
                .map((edge) =>
                  edge.pointer
                    .split("/")[1]
                    ?.replace(/~1/g, "/")
                    .replace(/~0/g, "~"),
                )
                .filter(
                  (id) => id && Object.prototype.hasOwnProperty.call(value, id),
                ),
            ),
          ];
          if (entryKeys.length)
            return {
              ...e,
              body: Object.fromEntries(entryKeys.map((id) => [id, value[id]])),
              scope: "matching_entries",
            };
        }
        return { ...e, body: value };
      },
    );
    const callers =
      source.kind === "loot_table"
        ? query
            .edges([source], "in")
            .filter(
              (e) =>
                e.role === "binding" ||
                (e.level === "raw_reference" &&
                  e.source.kind === "loot_modifier"),
            )
        : [];
    results.push({
      source,
      classification,
      recipe,
      evidence,
      expression,
      callers,
      parameters: projection?.parameters ?? {},
      unknown:
        projection?.unknown.map((u) => ({
          pointer: u.pointer,
          reason: u.reason,
        })) ?? [],
      ...(options.detail === "full"
        ? {
            details: query.show({
              kind: source.kind,
              id: source.id,
              ...(source.kind === "tag" ? { registry: source.registry } : {}),
            })[0],
          }
        : {}),
    });
  }
  return results.sort((a, b) =>
    key(a.source).localeCompare(key(b.source), "en"),
  );
}
/** An overview includes counts and a small navigable preview, never whole rule bodies. */
function preview(rows: any[], options: Options, command: "sources" | "uses") {
  const by_classification: Record<string, number> = {};
  for (const row of rows)
    by_classification[row.classification] =
      (by_classification[row.classification] ?? 0) + 1;
  return {
    matched: rows.length,
    by_classification,
    preview: rows
      .slice(0, 10)
      .map((row) => ({
        source: row.source,
        classification: row.classification,
        recipe: row.recipe,
      })),
    preview_truncated: rows.length > 10,
    query: {
      command,
      options: {
        kind: options.kind ?? "item",
        id: options.id,
        ...(options.registry ? { registry: options.registry } : {}),
      },
    },
  };
}
export function inspect(query: Query, options: Options): any[] {
  return identities(options).map((identity) => {
    const config = { ...options, kind: identity.kind, id: identity.id };
    const object = query.show(config)[0];
    if (!object.exists) return object;
    const registry =
      identity.kind === "tag"
        ? identity.registry
        : identity.kind === "reference"
          ? null
          : KIND_REGISTRIES[identity.kind];
    const tags = registry
      ? query.snapshot.db
          .prepare(
            "SELECT tag_id FROM tag_members WHERE registry=? AND member_id=? ORDER BY tag_id",
          )
          .all(registry, identity.id)
          .map((t: any) => t.tag_id)
      : [];
    return {
      object,
      tags,
      sources:
        options.detail === "full"
          ? related(query, config, "sources")
          : preview(related(query, config, "sources"), config, "sources"),
      uses:
        options.detail === "full"
          ? related(query, config, "uses")
          : preview(related(query, config, "uses"), config, "uses"),
    };
  });
}
export function compare(query: Query, options: Options): any[] {
  const refs = identities(options);
  if (refs.length < 2)
    throw new QueryError(
      "INVALID_ARGUMENT",
      "compare requires at least two comma-separated IDs",
    );
  const objects = refs.map(
    (r) => query.show({ ...options, kind: r.kind, id: r.id })[0],
  );
  const uses = refs.map((r) =>
    related(query, { ...options, kind: r.kind, id: r.id }, "uses"),
  );
  const sets = uses.map(
    (rows) =>
      new Set(
        rows
          .filter((r) => r.classification === "interpreted")
          .map((r) => key(r.source)),
      ),
  );
  const common = [...sets[0]].filter((k) => sets.every((s) => s.has(k)));
  const names = [
    ...new Set(objects.flatMap((o) => Object.keys(o.attributes ?? {}))),
  ];
  const attributes = names
    .filter(
      (name) =>
        new Set(objects.map((o) => canonical(o.attributes?.[name]))).size > 1,
    )
    .map((name) => ({
      name,
      values: objects.map((o) => ({
        id: o.ref.id,
        value: o.attributes?.[name] ?? null,
      })),
    }));
  const itemFeatures = refs.every(r => r.kind === "item") ? features(query, refs.map(r => r.id)) : null;
  const pairs: any[] = [];
  if (itemFeatures) for (let i = 0; i < refs.length; i++) for (let j = i + 1; j < refs.length; j++) {
    const a = itemFeatures.get(refs[i].id), b = itemFeatures.get(refs[j].id);
    if (a && b) pairs.push(compactComparison(compareFeatures(a, b), options.detail === "full"));
  }
  return [
    {
      objects,
      attribute_differences: attributes,
      pairwise: pairs,
      shared_uses: common.map((k) => JSON.parse(k)),
      uses: refs.map((r, i) => ({
        ref: r,
        rules:
          options.detail === "full"
            ? uses[i]
            : preview(uses[i], { ...options, kind: r.kind, id: r.id }, "uses"),
      })),
      note: "Shared uses identify comparison groups; slot, components and quantities remain in each rule expression.",
    },
  ];
}
export function summarizeDiff(changes: any[]): any[] {
  const grouped = new Map<string, any>();
  for (const change of changes) {
    const k = key(change.ref);
    if (!grouped.has(k))
      grouped.set(k, { ref: change.ref, layers: [], changes: [] });
    const row = grouped.get(k);
    if (!row.layers.includes(change.layer)) row.layers.push(change.layer);
    const fields = (a: any, b: any, pointer = ""): any[] => {
      if (canonical(a) === canonical(b)) return [];
      if (
        a &&
        b &&
        typeof a === "object" &&
        typeof b === "object" &&
        !Array.isArray(a) &&
        !Array.isArray(b)
      )
        return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(
          (k) =>
            fields(
              a[k],
              b[k],
              pointer + "/" + k.replace(/~/g, "~0").replace(/\//g, "~1"),
            ),
        );
      return [{ pointer, before: a ?? null, after: b ?? null }];
    };
    row.changes.push({
      layer: change.layer,
      fields: fields(change.before, change.after),
    });
  }
  return [...grouped.values()];
}
