import type { Query } from "./query";
import type { Evidence, Ref } from "./types";
import { canonical, key, parseJson } from "./common";
import { nameVariants } from "./names";

export const FEATURE_VERSION = "item-features-3";
export interface ItemFeature {
  ref: Ref;
  object: any;
  names: any[];
  tags: string[];
  components: any;
  observations: Record<string, any>;
  uses: Evidence[];
  sources: Evidence[];
  slots: Map<string, Evidence[]>;
  documents: { view: string; text: string }[];
  source_context: string[];
  use_context: Map<string, string>;
}
const sessions = new WeakMap<Query, Map<string, ItemFeature>>();
export function meaningfulComponents(components: any): Record<string, any> {
  const populated = (value: any): boolean => {
    if (value === null || value === undefined || value === false || value === "" || value === 0) return false;
    if (Array.isArray(value)) return value.some(populated);
    if (typeof value === "object") return Object.values(value).some(populated);
    return true;
  };
  return Object.fromEntries(Object.entries(components ?? {}).filter(([key, value]) =>
    !["minecraft:max_stack_size", "minecraft:rarity", "minecraft:repair_cost"].includes(key) && populated(value)));
}

/** Evaluate the known ingredient AST against a captured default stack. null means missing facts. */
export function accepts(query: Query, node: any, item: ItemFeature): boolean | null {
  if (!node || typeof node !== "object") return null;
  if (node.kind === "item") return node.id === item.ref.id;
  if (node.kind === "tag") {
    if (node.registry !== "minecraft:item") return false;
    const row = query.snapshot.db.prepare("SELECT members_known FROM tags WHERE registry=? AND id=?")
      .get(node.registry, node.id);
    return !row?.members_known ? null : item.tags.includes(node.id);
  }
  if (node.kind === "empty" || node.kind === "fluid") return false;
  if (node.kind === "alternatives" || node.kind === "intersection") {
    const values = node.children.map((c: any) => accepts(query, c, item));
    if (node.kind === "alternatives") return values.includes(true) ? true : values.includes(null) ? null : false;
    return values.includes(false) ? false : values.includes(null) ? null : true;
  }
  if (node.kind === "difference") {
    const a = accepts(query, node.base, item), b = accepts(query, node.subtracted, item);
    return a === false || b === true ? false : a === null || b === null ? null : true;
  }
  // Component predicate serialization is retained; component matching requires codec-level semantics.
  if (node.kind === "components") return null;
  return null;
}

export function slotKey(e: Evidence): string {
  return canonical({ recipe: e.source, slot: e.slot, role: e.role, count: e.count, unit: e.unit });
}

export function features(query: Query, ids?: string[]): Map<string, ItemFeature> {
  const cached = sessions.get(query);
  if (cached) return cached;
  const items = new Map<string, ItemFeature>();
  const objects = ids ? [...new Set(ids)].flatMap(id => query.snapshot.objects({ kind: "item", id })) : query.snapshot.objects({ kind: "item" });
  for (const object of objects) {
    const ref: Ref = { kind: "item", id: object.id };
    items.set(object.id, { ref, object, names: nameVariants(query.snapshot.supplement, object.translation_key),
      tags: [], components: null, observations: {}, uses: [], sources: [], slots: new Map(), documents: [], source_context: [], use_context: new Map() });
  }
  for (const row of query.snapshot.db.prepare("SELECT tag_id,member_id FROM tag_members WHERE registry='minecraft:item' ORDER BY tag_id,member_id").all())
    items.get(row.member_id)?.tags.push(row.tag_id);
  for (const row of query.snapshot.db.prepare("SELECT object_id,pointer,status,value_json FROM observations WHERE kind='item' ORDER BY object_id,pointer").all()) {
    const item = items.get(row.object_id);
    if (item && row.status === "ok") {
      try { item.observations[row.pointer] = parseJson(row.value_json); } catch { /* Retained by show. */ }
    }
  }
  for (const item of items.values()) item.components = item.observations["/default_components"] ?? null;
  const consume = (edge: Evidence) => {
      if (edge.target.kind !== "item" || !edge.resolved) return;
      const item = items.get(edge.target.id);
      if (!item) return;
      if (["input", "catalyst", "container"].includes(edge.role)) item.uses.push(edge);
      if (edge.role === "output") item.sources.push(edge);
      if (edge.role !== "input" || edge.slot === null || edge.count === null || edge.count <= 0) return;
      if (!edge.conditions.every(n => accepts(query, n, item) === true)) return;
      const id = slotKey(edge), list = item.slots.get(id) ?? [];
      list.push(edge);
      item.slots.set(id, list);
  };
  if (ids) {
    for (const edge of query.edges([...items.values()].map(i => i.ref), "in", "interpreted")) {
      if (edge.source.kind === "recipe") consume(edge);
    }
  } else {
    const label = (ref: Ref) => {
      const target = items.get(ref.id);
      return target ? [...new Set(target.names.map(n => n.text)), ref.id].join(" / ") : ref.id;
    };
    // Build all item signatures in one pass over rules.
    for (const object of query.snapshot.objects({ kind: "recipe" })) {
      const edges = query.edges([{ kind: "recipe", id: object.id }], "out", "interpreted");
      for (const edge of edges) consume(edge);
      const inputs = [...new Set(edges.filter(e => e.role === "input").map(e => label(e.target)))].sort();
      if (inputs.length) for (const edge of edges.filter(e => e.role === "output"))
        items.get(edge.target.id)?.source_context.push(`Recipe ${object.id}; input candidates 原料: ${inputs.join(", ")}.`);
      for (const input of edges.filter(e => e.role === "input" && e.resolved))
        for (const output of edges.filter(e => e.role === "output" && e.resolved && (e.count === null || e.count > 0)))
          items.get(input.target.id)?.use_context.set(key(output.target), label(output.target));
    }
  }
  const readable = (id: string) => id.replaceAll(/[:_\/]/g, " ");
  for (const item of items.values()) {
    for (const view of ["default", "effective"]) {
      const names = [...new Set(item.names.filter(n => n.view === view).map(n => n.text))];
      if (names.length) item.documents.push({ view: "name:" + view, text: names.join(" / ") + ". " + readable(item.ref.id) });
    }
    if (!item.documents.length) item.documents.push({ view: "identity", text: readable(item.ref.id) });
    if (item.tags.length || item.uses.length || item.sources.length) {
      const uses = [...new Set(item.uses.map(e => readable(e.source.id)))].sort();
      const sources = [...new Set(item.sources.map(e => readable(e.source.id)))].sort();
      item.documents.push({ view: "function", text: `${readable(item.ref.id)}. Tags: ${item.tags.map(readable).join(", ")}. Used in: ${uses.join(", ")}. Produced by: ${sources.join(", ")}.` });
      for (const context of item.source_context) item.documents.push({ view: "sources", text: `${item.names.map(n => n.text).join(" / ")}. ${context}` });
      const outputs = [...item.use_context].sort(([a], [b]) => a.localeCompare(b, "en")).map(([, label]) => label);
      for (let offset = 0; offset < outputs.length; offset += 8)
        item.documents.push({ view: "uses", text: `${item.names.map(n => n.text).join(" / ")}. Used as an ingredient to make 用途、可用于制作: ${outputs.slice(offset, offset + 8).join(", ")}.` });
    }
    const identifying = [...new Set(item.names.map(n => n.text)), readable(item.ref.id)].join(" / ");
    const properties = meaningfulComponents(item.components);
    if (Object.keys(properties).length)
      item.documents.push({ view: "properties", text: `${identifying}. Components: ${canonical(properties)}` });
    const food = item.components?.["minecraft:food"];
    if (food) item.documents.push({ view: "properties", text: `${identifying}. Food 食物，可以吃，可食用. Nutrition 营养: ${canonical(food)}.` });
    const fuel = item.observations["/fuel"];
    if (fuel && Object.values(fuel).some(v => typeof v === "number" && v > 0))
      item.documents.push({ view: "properties", text: `${identifying}. Fuel 燃料; burns in a furnace 熔炉燃烧. Burn time ticks: ${canonical(fuel)}.` });
    const remainder = item.observations["/crafting_remainder"];
    if (remainder && !remainder.empty && remainder.id)
      item.documents.push({ view: "properties", text: `${identifying}. Crafting returns container 合成返还容器: ${remainder.id}.` });
  }
  if (!ids) sessions.set(query, items);
  return items;
}

export function compareFeatures(a: ItemFeature, b: ItemFeature): any {
  const sharedSlots = [...a.slots.keys()].filter(k => b.slots.has(k)).sort();
  const conditional: any[] = [];
  const groupInputs = (item: ItemFeature) => {
    const groups = new Map<string, Evidence[]>();
    for (const edge of item.uses) if (edge.role === "input" && edge.slot !== null) {
      const id = slotKey(edge), list = groups.get(id) ?? []; list.push(edge); groups.set(id, list);
    }
    return groups;
  };
  const leftInputs = groupInputs(a), rightInputs = groupInputs(b);
  for (const id of [...leftInputs.keys()].sort()) if (rightInputs.has(id) && !sharedSlots.includes(id))
    conditional.push({ ...JSON.parse(id), acceptance: "requires_condition_check", evidence: [leftInputs.get(id), rightInputs.get(id)] });
  const useIds = (item: ItemFeature) => new Set(item.uses.map(e => key(e.source)));
  const left = useIds(a), right = useIds(b);
  const sharedRecipes = [...left].filter(k => right.has(k)).sort();
  const differences: any[] = [];
  const compare = (l: any, r: any, path: string) => {
    if (canonical(l) === canonical(r)) return;
    if (l && r && typeof l === "object" && typeof r === "object" && !Array.isArray(l) && !Array.isArray(r)) {
      for (const field of [...new Set([...Object.keys(l), ...Object.keys(r)])].sort())
        compare(l[field], r[field], path + "/" + field.replaceAll("~", "~0").replaceAll("/", "~1"));
    } else differences.push({ pointer: path, left: l ?? null, right: r ?? null });
  };
  compare(a.object.attributes, b.object.attributes, "/attributes");
  compare(a.observations, b.observations, "/observations");
  return {
    refs: [a.ref, b.ref],
    shared_slots: sharedSlots.map(k => ({ ...JSON.parse(k), acceptance: "interpreted_ingredient", evidence: [a.slots.get(k), b.slots.get(k)] })),
    conditional_shared_slots: conditional,
    shared_recipe_count: sharedRecipes.length,
    shared_recipes: sharedRecipes.map(k => JSON.parse(k)),
    shared_tags: a.tags.filter(t => b.tags.includes(t)),
    exclusive_uses: [
      { ref: a.ref, rules: [...left].filter(k => !right.has(k)).sort().map(k => JSON.parse(k)) },
      { ref: b.ref, rules: [...right].filter(k => !left.has(k)).sort().map(k => JSON.parse(k)) },
    ],
    property_differences: differences,
    slot_overlap: sharedSlots.length / Math.max(new Set([...a.slots.keys(), ...b.slots.keys()]).size, 1),
  };
}
