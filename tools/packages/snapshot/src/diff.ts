import { Query, Options } from "./query";
import { canonical, hash, key, parseJson } from "./common";
import type { Ref } from "./types";
function expressionFingerprint(row: any): any {
  if (row.body === null) return { status: row.status, body: null };
  try {
    return { status: row.status, json: parseJson(row.body) };
  } catch {
    return { status: row.status, raw: row.body, diagnostic: "INVALID_JSON" };
  }
}
export function diff(
  before: Query,
  after: Query,
  options: Options,
): {
  results: any[];
  comparison: any;
} {
  before.requireModel();
  after.requireModel();
  const changes: any[] = [];
  const matches = (ref: any) =>
    (!options.kind || ref.kind === options.kind) &&
    (!options.id || ref.id === options.id);
  const event = (
    ref: any,
    layer: string,
    old: any,
    next: any,
    reason?: string,
  ) => {
    if (matches(ref) && canonical(old) !== canonical(next))
      changes.push({
        ref,
        layer,
        before: old ?? null,
        after: next ?? null,
        ...(reason ? { reason } : {}),
      });
  };
  const identity = (o: any) =>
    o.kind === "tag"
      ? { kind: o.kind, registry: o.registry, id: o.id }
      : { kind: o.kind, id: o.id };
  const oldObjects = new Map(
    before.allObjects().map((o) => [key(identity(o)), o]),
  );
  const newObjects = new Map(
    after.allObjects().map((o) => [key(identity(o)), o]),
  );
  for (const id of [
    ...new Set([...oldObjects.keys(), ...newObjects.keys()]),
  ].sort()) {
    const a = oldObjects.get(id),
      b = newObjects.get(id),
      ref = identity(a || b);
    event(ref, "object", a ?? null, b ?? null);
  }
  for (const kind of ["expressions", "observations", "bindings"]) {
    const rows = (q: Query) =>
      q.snapshot.rows(kind).map((row) => {
        const ref: Ref = {
          kind: (kind === "bindings" ? row.kind : row.kind) as any,
          id: kind === "bindings" ? row.source_id : row.object_id,
        };
        const identifier = canonical({
          ref,
          representation: row.representation ?? null,
          pointer: row.pointer ?? null,
          target: row.target_id ?? null,
        });
        const value =
          kind === "expressions"
            ? {
                representation: row.representation,
                pointer: row.pointer,
                acquisition: row.acquisition,
                ...expressionFingerprint(row),
              }
            : kind === "observations"
              ? {
                  pointer: row.pointer,
                  api: row.api,
                  status: row.status,
                  value:
                    row.value_json === null ? null : parseJson(row.value_json),
                }
              : row;
        return [identifier, { ref, value }] as const;
      });
    const a = new Map(rows(before)),
      b = new Map(rows(after));
    for (const id of [...new Set([...a.keys(), ...b.keys()])].sort()) {
      const row = a.get(id) || b.get(id);
      event(row!.ref, kind, a.get(id)?.value ?? null, b.get(id)?.value ?? null);
    }
  }
  const oldProjection = new Map(
      before.model.projections.map((p) => [key(p.source), p]),
    ),
    newProjection = new Map(
      after.model.projections.map((p) => [key(p.source), p]),
    );
  for (const id of [
    ...new Set([...oldProjection.keys(), ...newProjection.keys()]),
  ].sort()) {
    const a = oldProjection.get(id),
      b = newProjection.get(id),
      ref = (a || b)!.source;
    if (a && b && a.adapter !== b.adapter)
      event(
        ref,
        "adapter",
        a.adapter,
        b.adapter,
        "Both snapshots rebuilt with the current projection version; selected serializer/version adapter differs",
      );
    event(ref, "projection", a ?? null, b ?? null);
    const tags = [
      ...new Map(
        [...(a?.evidence || []), ...(b?.evidence || [])]
          .flatMap((e) => [e.target, ...e.via])
          .filter((t) => t.kind === "tag")
          .map((t) => [key(t), t]),
      ).values(),
    ];
    for (const tag of tags) {
      const members = (q: Query, p: any) => ({
        tag,
        evidence_levels: [
          ...new Set(
            (p?.evidence || [])
              .filter(
                (e: any) =>
                  key(e.target) === key(tag) ||
                  e.via.some((t: Ref) => key(t) === key(tag)),
              )
              .map((e: any) => e.level),
          ),
        ].sort(),
        state:
          q.snapshot.db
            .prepare(
              "SELECT status,members_known FROM tags WHERE registry=? AND id=?",
            )
            .get((tag as any).registry, tag.id) ?? null,
        members: q.snapshot.db
          .prepare(
            "SELECT member_id FROM tag_members WHERE registry=? AND tag_id=? ORDER BY member_id",
          )
          .all((tag as any).registry, tag.id)
          .map((r: any) => r.member_id),
      });
      event(ref, "tag_dependency", members(before, a), members(after, b));
    }
  }
  const oldTags = new Map(
    before.snapshot
      .rows("tags")
      .map((t) => [key({ kind: "tag", registry: t.registry, id: t.id }), t]),
  );
  const newTags = new Map(
    after.snapshot
      .rows("tags")
      .map((t) => [key({ kind: "tag", registry: t.registry, id: t.id }), t]),
  );
  for (const id of [
    ...new Set([...oldTags.keys(), ...newTags.keys()]),
  ].sort()) {
    const t = oldTags.get(id) || newTags.get(id);
    const members = (q: Query) =>
      q.snapshot.db
        .prepare(
          "SELECT member_id FROM tag_members WHERE registry=? AND tag_id=? ORDER BY member_id",
        )
        .all(t.registry, t.id)
        .map((r: any) => r.member_id);
    event(
      { kind: "tag", registry: t.registry, id: t.id },
      "tag_members",
      members(before),
      members(after),
    );
  }
  const oldCoverage = new Map(
      before.coverage().domains.map((d) => [d.domain, d]),
    ),
    newCoverage = new Map(after.coverage().domains.map((d) => [d.domain, d]));
  for (const domain of [
    ...new Set([...oldCoverage.keys(), ...newCoverage.keys()]),
  ].sort())
    event(
      { kind: domain, id: domain },
      "coverage",
      oldCoverage.get(domain) ?? null,
      newCoverage.get(domain) ?? null,
    );
  const metadata = [];
  const summarize = (value: any) =>
    typeof value === "string" && Buffer.byteLength(value) > 200
      ? { sha256: hash(value), bytes: Buffer.byteLength(value) }
      : (value ?? null);
  for (const name of [
    ...new Set([
      ...Object.keys(before.snapshot.manifest),
      ...Object.keys(after.snapshot.manifest),
    ]),
  ].sort())
    if (before.snapshot.manifest[name] !== after.snapshot.manifest[name])
      metadata.push({
        key: name,
        before: summarize(before.snapshot.manifest[name]),
        after: summarize(after.snapshot.manifest[name]),
      });
  const comparison = {
    before: before.snapshot.identity,
    after: after.snapshot.identity,
    reprojection: {
      version: after.snapshot.identity.projection_version,
      comparable:
        before.snapshot.identity.projection_version ===
        after.snapshot.identity.projection_version,
    },
    metadata_changes: metadata,
    mod_changes:
      canonical(before.snapshot.rows("mods")) ===
      canonical(after.snapshot.rows("mods"))
        ? null
        : {
            before: before.snapshot.rows("mods"),
            after: after.snapshot.rows("mods"),
          },
  };
  changes.sort((a, b) => canonical(a).localeCompare(canonical(b), "en"));
  return { results: changes, comparison };
}
