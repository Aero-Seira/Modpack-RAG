import { canonical, hash, key, parseJson, QueryError } from "./common";
import type { Options, Query } from "./query";
import type { Projection, Ref } from "./types";

const checks = [
  "missing_references", "empty_tags", "duplicate_names",
  "capture_diagnostics", "dangling_bindings", "unverified_adapters",
] as const;
const severities = ["error", "warning", "info"] as const;
type Finding = {
  check: typeof checks[number];
  severity: typeof severities[number];
  [field: string]: unknown;
};

function show(identity: { kind: string; id: string; registry?: string }) {
  return { command: "show", options: identity };
}

// The capture uses registry/id for tag member failures and just id for
// resource failures. A bare tag ID is insufficient for a show request.
function diagnosticRef(kind: string, id: string): { kind: string; id: string; registry?: string } {
  if (kind === "tag") {
    const match = /^(.+)\/([^:/]+:.+)$/.exec(id);
    if (match) return { kind, registry: match[1], id: match[2] };
  }
  return { kind, id };
}

function* ruleProjections(query: Query, mod?: string) {
  const store = query.store;
  const rows = query.snapshot.db.prepare(
    "SELECT kind,id FROM objects WHERE kind IN ('recipe','loot_table')" +
    (mod ? " AND namespace=?" : "") + " ORDER BY kind,id",
  );
  for (const row of rows.iterate(...(mod ? [mod] : []))) {
    const projection = store.projection({ kind: row.kind, id: row.id }, false);
    if (projection) yield projection;
  }
}

export function audit(query: Query, options: Options) {
  const requested = options.checks?.split(",").map(s => s.trim());
  for (const name of requested ?? []) {
    if (!checks.some(check => check === name))
      throw new QueryError("INVALID_ARGUMENT", `Unknown audit check: ${name}`);
  }
  const selected = checks.filter(check => !requested || requested.includes(check));
  const inScope = (id: string) => !options.mod || id.startsWith(options.mod + ":");
  const counts = Object.fromEntries(selected.map(check => [check, 0]));
  const bySeverity = { error: 0, warning: 0, info: 0 };
  const findings: { order: string; finding: Finding }[] = [];
  const add = (identity: unknown, finding: Finding) => {
    counts[finding.check]++;
    bySeverity[finding.severity]++;
    const order = canonical([checks.indexOf(finding.check), severities.indexOf(finding.severity), identity]);
    findings.push({ order, finding });
  };

  const empty = new Map<string, { registry: string; id: string; sources: Map<string, Ref> }>();
  if (selected.includes("empty_tags")) {
    const rows = query.snapshot.db.prepare(`
      SELECT registry,id FROM tags AS t WHERE members_known=1 AND NOT EXISTS (
        SELECT 1 FROM tag_members AS m WHERE m.registry=t.registry AND m.tag_id=t.id
      )`);
    for (const { registry, id } of rows.iterate()) {
      if (inScope(id)) empty.set(key({ kind: "tag", registry, id }), { registry, id, sources: new Map() });
    }
  }

  // Query caches the store's bulk read across a batch. Unlike edges(), it
  // preserves individual evidence records without synthesizing tag members.
  const missing = selected.includes("missing_references");
  const model = missing || empty.size ? query.model : undefined;
  for (const edge of model?.evidence ?? []) {
    const { source, target, level, role, pointer, via } = edge;
    if (missing && edge.resolved === false && inScope(source.id)) {
      add([source, target, level, role, pointer, via], {
        check: "missing_references", severity: level === "interpreted" ? "error" : "warning",
        source, target, level, role, pointer, via, details_query: show(source),
      });
    }
    if (!empty.size || (target.kind !== "tag" && !via.length)) continue;
    for (const tag of [target, ...via]) {
      if (tag.kind === "tag") empty.get(key(tag))?.sources.set(key(source), source);
    }
  }
  for (const { registry, id, sources } of empty.values()) {
    if (!sources.size) continue;
    add([registry, id], {
      check: "empty_tags", severity: "warning", registry, id, referenced_by_count: sources.size,
      sample_sources: [...sources.keys()].sort().slice(0, 5).map(k => sources.get(k)!),
      details_query: show({ kind: "tag", registry, id }),
    });
  }

  let unavailableNames = 0;
  if (selected.includes("duplicate_names")) {
    const groups = new Map<string, string[]>();
    const language = options.lang ?? query.snapshot.supplement?.context?.language ?? "zh_cn";
    const name_view = options["name-view"] ?? "effective";
    const items = query.snapshot.db.prepare("SELECT id,translation_key FROM objects WHERE kind='item' ORDER BY id");
    for (const item of items.iterate()) {
      const name = query.name(item, language, name_view);
      if (!name.available || !name.text.trim()) {
        if (inScope(item.id)) unavailableNames++;
        continue;
      }
      const group = groups.get(name.text) ?? [];
      group.push(item.id);
      groups.set(name.text, group);
    }
    // Keep both sides of cross-namespace collisions involving the selected mod.
    for (const [display_text, ids] of groups) {
      if (ids.length < 2 || !ids.some(inScope)) continue;
      add(ids, {
        check: "duplicate_names", severity: "info", display_text, language, name_view,
        count: ids.length, ids, mods: [...new Set(ids.map(id => id.split(":")[0]))].sort(),
        details_query: { command: "compare", options: {
          id: ids.slice(0, 5).join(","), lang: language, "name-view": name_view,
        } },
      });
    }
  }

  if (selected.includes("capture_diagnostics")) {
    for (const row of query.snapshot.rows("diagnostics")) {
      const { kind, object_id: id, phase, status, pointer, code, message } = row;
      const source = diagnosticRef(kind, id);
      if (!inScope(source.id)) continue;
      const details_query = source.kind === "tag" && !source.registry
        ? { command: "find", options: { kind, id } } : show(source);
      add([source, row.seq], {
        check: "capture_diagnostics", severity: "warning", kind, id, phase, status, pointer, code, message, details_query,
      });
    }
  }

  if (selected.includes("dangling_bindings")) {
    for (const row of query.snapshot.db.prepare("SELECT * FROM bindings WHERE resolved=0").iterate()) {
      if (!inScope(row.source_id)) continue;
      const source: Ref = { kind: row.kind, id: row.source_id };
      const target: Ref = { kind: row.target_kind, id: row.target_id };
      const details = parseJson(row.evidence_json);
      add([source, target], {
        check: "dangling_bindings", severity: "error", source, target,
        relation: details?.relation ?? "loot_table_binding", api: details?.api ?? null, details_query: show(source),
      });
    }
  }

  if (selected.includes("unverified_adapters")) {
    const groups = new Map<string, {
      adapter: string; unverified_mod_versions: Projection["unverified_mod_versions"]; ids: string[];
    }>();
    for (const p of model?.projections ?? ruleProjections(query, options.mod)) {
      if (p.adapter_version_status !== "unverified_mod_version" || p.adapter === "unsupported" || !inScope(p.source.id)) continue;
      const { adapter, unverified_mod_versions } = p;
      const groupKey = canonical([adapter, unverified_mod_versions]);
      const group = groups.get(groupKey) ?? { adapter, unverified_mod_versions, ids: [] };
      group.ids.push(p.source.id);
      groups.set(groupKey, group);
    }
    for (const { adapter, unverified_mod_versions, ids } of groups.values()) {
      add([adapter, unverified_mod_versions], {
        check: "unverified_adapters", severity: "info", adapter, unverified_mod_versions,
        count: ids.length, sample_rule_ids: ids.sort().slice(0, 5),
      });
    }
  }

  const results = findings.sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0).map(row => row.finding);
  return { results, extra: {
    audit: { checks_run: selected, scope_mod: options.mod ?? null, total_findings: results.length,
      counts_by_check: counts, counts_by_severity: bySeverity },
    result_identity: hash(canonical(results)),
    ...(unavailableNames ? { coverage: { status: "partial", gaps: [
      ...query.coverage("audit", options).gaps, `${unavailableNames} items lack a usable display name for duplicate_names`,
    ] } } : {}),
  } };
}
