import type { Evidence, Ref } from "./types";
import { KIND_REGISTRIES } from "./types";
import { Snapshot } from "./reader";
import { escapePointer } from "./common";
/** Non-rule observations also contain useful references (components, data maps, block items). */
export function scanObjectReferences(snapshot: Snapshot): Evidence[] {
  const objects = snapshot.objects();
  const ids = new Map<string, Ref[]>();
  for (const o of objects) {
    const list = ids.get(o.id) ?? [];
    list.push({ kind: o.kind, id: o.id });
    ids.set(o.id, list);
  }
  const evidence: Evidence[] = [];
  const observation = snapshot.db.prepare(
    "SELECT * FROM observations WHERE kind=? AND object_id=?",
  );
  for (const o of objects.filter((o) =>
    ["item", "block", "fluid", "entity"].includes(o.kind),
  )) {
    const source: Ref = { kind: o.kind, id: o.id };
    const scan = (value: unknown, pointer: string, api: string) => {
      if (
        typeof value === "string" &&
        /^[a-z0-9_.-]+:[a-z0-9/._-]+$/.test(value)
      ) {
        for (const target of ids.get(value) ?? [
          { kind: "reference", id: value } as Ref,
        ])
          evidence.push({
            source,
            target,
            level: "raw_reference",
            role: "reference",
            slot: null,
            branch: "",
            pointer,
            api,
            representation: "runtime_observation",
            source_id: null,
            reference_type: "id",
            count: null,
            unit: null,
            conditions: [],
            functions: [],
            via: [],
            resolved: target.kind !== "reference",
            adapter: "observation-references@1",
          });
      } else if (value && typeof value === "object")
        for (const [k, v] of Object.entries(value))
          scan(v, pointer + "/" + escapePointer(k), api);
    };
    for (const row of observation.all(o.kind, o.id))
      if (row.value_json && ["ok", "partial"].includes(row.status))
        try {
          scan(JSON.parse(row.value_json), row.pointer, row.api);
        } catch {}
    scan(o.attributes, "/attributes", "captured attributes");
  }
  return evidence;
}
