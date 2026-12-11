import {
  ADAPTER_VERSION,
  canonical,
  escapePointer,
  key,
  parseJson,
} from "./common";
import type {
  Evidence,
  FactObject,
  Json,
  Projection,
  Ref,
  Status,
} from "./types";
import { KIND_REGISTRIES, WORLDGEN_REGISTRIES } from "./types";
import { Snapshot } from "./reader";
export const adapterRegistry = [
  {
    id: "vanilla@1",
    minecraft: ["1.21.1"],
    modVersions: { minecraft: "1.21.1" },
    serializers: [
      "crafting_shaped",
      "crafting_shapeless",
      "smelting",
      "blasting",
      "smoking",
      "campfire_cooking",
      "stonecutting",
    ].map((s) => "minecraft:" + s),
    fields: [
      "pattern",
      "key",
      "ingredients",
      "ingredient",
      "result",
      "experience",
      "cookingtime",
      "group",
      "category",
      "show_notification",
    ],
  },
  {
    id: "create-processing@2",
    minecraft: ["1.21.1"],
    modVersions: { create: "6.0.10" },
    serializers: [
      "mixing",
      "compacting",
      "crushing",
      "milling",
      "cutting",
      "pressing",
      "splashing",
      "haunting",
      "filling",
      "emptying",
      "deploying",
    ].map((s) => "create:" + s),
    fields: [
      "ingredients",
      "results",
      "processing_time",
      "heat_requirement",
      "keep_held_item",
    ],
  },
  {
    id: "farmersdelight-cooking@1",
    minecraft: ["1.21.1"],
    modVersions: { farmersdelight: "1.3.4" },
    serializers: ["farmersdelight:cooking"],
    fields: [
      "group",
      "recipe_book_tab",
      "ingredients",
      "result",
      "container",
      "experience",
      "cookingtime",
    ],
  },
  {
    id: "kaleidoscope-pot@1",
    minecraft: ["1.21.1"],
    modVersions: { kaleidoscope_cookery: "1.6.0-neoforge+mc1.21.1" },
    serializers: ["kaleidoscope_cookery:pot"],
    fields: ["ingredients", "result", "carrier", "time", "stir_fry_count"],
  },
  {
    id: "kaleidoscope-stockpot@1",
    minecraft: ["1.21.1"],
    modVersions: { kaleidoscope_cookery: "1.6.0-neoforge+mc1.21.1" },
    serializers: ["kaleidoscope_cookery:stockpot"],
    fields: [
      "ingredients",
      "result",
      "carrier",
      "time",
      "soup_base",
      "cooking_texture",
      "finished_texture",
      "cooking_bubble_color",
      "finished_bubble_color",
    ],
  },
  {
    id: "farm-and-charm-stove@1",
    minecraft: ["1.21.1"],
    modVersions: { farm_and_charm: "1.1.28", foundation: "1.0.6" },
    serializers: ["farm_and_charm:stove"],
    fields: ["ingredients", "result", "experience", "requiresLearning"],
  },
  {
    id: "farm-and-charm-mincer@1",
    minecraft: ["1.21.1"],
    modVersions: { farm_and_charm: "1.1.28" },
    serializers: ["farm_and_charm:mincer"],
    fields: ["ingredient", "result", "recipe_type", "experience"],
  },
  {
    id: "loot-structure@1",
    minecraft: ["1.21.1"],
    modVersions: { minecraft: "1.21.1" },
    serializers: ["minecraft:loot_table"],
    fields: [
      "pools",
      "entries",
      "children",
      "conditions",
      "functions",
      "rolls",
      "bonus_rolls",
      "type",
      "name",
      "value",
      "expand",
      "weight",
      "quality",
    ],
  },
];
const registryKind: Record<string, any> = Object.fromEntries(
  Object.entries(KIND_REGISTRIES).map(([kind, registry]) => [registry, kind]),
);
export interface Model {
  projections: Projection[];
  evidence: Evidence[];
  diagnostics: any[];
  version: string;
}
const contexts = new WeakMap<Snapshot, ReturnType<typeof projectionContext>>();
function projectionContext(snapshot: Snapshot) {
  const objects = snapshot.objects();
  const known = new Set(objects.map((o) => key({ kind: o.kind, id: o.id })));
  const ids = new Map<string, FactObject[]>();
  for (const o of objects) ids.set(o.id, [...(ids.get(o.id) || []), o]);
  const tags = new Map(
    snapshot
      .rows("tags")
      .map((t) => [key({ kind: "tag", registry: t.registry, id: t.id }), t]),
  );
  const members = new Map<string, string[]>();
  for (const t of snapshot.rows("tag_members")) {
    const k = key({ kind: "tag", registry: t.registry, id: t.tag_id });
    members.set(k, [...(members.get(k) || []), t.member_id]);
  }
  const recipes = new Map(snapshot.rows("recipes").map((r) => [r.id, r]));
  const mods = Object.fromEntries(
    snapshot.rows("mods").map((m) => [m.modid, m.version]),
  );
  const objectsByKey = new Map(
    objects.map((o) => [key({ kind: o.kind, id: o.id }), o]),
  );
  const expressionFor = snapshot.db.prepare(
    "SELECT * FROM expressions WHERE kind=? AND object_id=? AND representation='runtime_codec'",
  );
  return {
    objects,
    objectsByKey,
    known,
    ids,
    tags,
    members,
    recipes,
    mods,
    expressionFor,
  };
}
export function projectSnapshot(
  snapshot: Snapshot,
  selectedRefs?: Ref[],
  expandTags = true,
): Model {
  let context = contexts.get(snapshot);
  if (!context) {
    context = projectionContext(snapshot);
    contexts.set(snapshot, context);
  }
  const {
    objects,
    objectsByKey,
    known,
    ids,
    tags,
    members,
    recipes,
    mods,
    expressionFor,
  } = context;
  const selected = selectedRefs
    ? selectedRefs.flatMap((ref) => {
        const object = objectsByKey.get(key(ref));
        return object ? [object] : [];
      })
    : objects;
  const model: Model = {
    projections: [],
    evidence: [],
    diagnostics: [],
    version: ADAPTER_VERSION,
  };
  const resolved = (ref: Ref) =>
    ref.kind === "tag" ? tags.has(key(ref)) : known.has(key(ref));
  for (const object of selected.filter((o) =>
    [
      "recipe",
      "loot_table",
      "loot_modifier",
      "data_map",
      ...Object.keys(WORLDGEN_REGISTRIES),
    ].includes(o.kind),
  )) {
    const source: Ref = { kind: object.kind, id: object.id };
    const expression = expressionFor.get(object.kind, object.id);
    const recipe =
      object.kind === "recipe" ? recipes.get(object.id) : undefined;
    const projection: Projection = {
      source,
      adapter: "unsupported",
      input_status: "unavailable",
      output_status: "unavailable",
      parameter_status: "unavailable",
      inputs: [],
      outputs: [],
      parameters: {},
      unknown: [],
      evidence: [],
    };
    const unknown = (pointer: string, reason: string, expression: any) =>
      projection.unknown.push({
        pointer,
        reason,
        expression: expression ?? null,
      });
    function edge(
      target: Ref,
      role: string,
      pointer: string,
      slot: number | null,
      count: number | null = 1,
      unit: string | null = "item",
      conditions: Json[] = [],
      branch = "",
      via: Ref[] = [],
      level: Evidence["level"] = "interpreted",
      functions: Json[] = [],
    ) {
      projection.evidence.push({
        source,
        target,
        level,
        role,
        slot,
        branch,
        pointer,
        count,
        unit,
        conditions,
        functions,
        via,
        resolved: resolved(target),
        adapter: projection.adapter,
      });
      if (target.kind !== "reference" && !resolved(target))
        model.diagnostics.push({
          source,
          pointer,
          code: "UNRESOLVED_REFERENCE",
          target,
        });
    }
    function parseIngredient(value: any, pointer: string): any {
      if (value === null) return { kind: "empty", pointer };
      if (Array.isArray(value))
        return {
          kind: "alternatives",
          children: value.map((v, i) => parseIngredient(v, pointer + "/" + i)),
          pointer,
        };
      if (typeof value !== "object") {
        unknown(pointer, "Unsupported ingredient", value);
        return { kind: "opaque", expression: value, pointer };
      }
      const type = value.type;
      if (type === "neoforge:intersection" && Array.isArray(value.children))
        return {
          kind: "intersection",
          children: value.children.map((v: any, i: number) =>
            parseIngredient(v, pointer + "/children/" + i),
          ),
          pointer,
        };
      if (type === "neoforge:difference")
        return {
          kind: "difference",
          base: parseIngredient(value.base, pointer + "/base"),
          subtracted: parseIngredient(
            value.subtracted,
            pointer + "/subtracted",
          ),
          pointer,
        };
      if (type === "neoforge:components")
        return {
          kind: "components",
          items: Array.isArray(value.items) ? value.items : [value.items],
          components: value.components ?? {},
          strict: value.strict ?? false,
          pointer,
        };
      if (type && !["neoforge:single", "neoforge:tag"].includes(type)) {
        unknown(pointer, "Unsupported ingredient predicate", value);
        return { kind: "opaque", expression: value, pointer };
      }
      if (value.fluid)
        return {
          kind: "fluid",
          id: value.fluid,
          count: value.amount ?? null,
          unit: "mB",
          pointer,
        };
      if (value.tag)
        return {
          kind: "tag",
          registry:
            value.amount !== undefined ? "minecraft:fluid" : "minecraft:item",
          id: value.tag,
          count: value.amount ?? 1,
          pointer,
        };
      if (value.item)
        return {
          kind: "item",
          id: value.item,
          count: value.count ?? 1,
          pointer,
        };
      unknown(pointer, "Unrecognized ingredient fields", value);
      return { kind: "opaque", expression: value, pointer };
    }
    function candidates(node: any): Set<string> | null {
      if (node.kind === "item") return new Set([node.id]);
      if (node.kind === "tag") {
        const ref: Ref = { kind: "tag", registry: node.registry, id: node.id };
        const t = tags.get(key(ref));
        return t?.members_known ? new Set(members.get(key(ref)) || []) : null;
      }
      if (node.kind === "components") {
        if (!node.items.every((i: any) => typeof i === "string")) return null;
        const values: string[] = [];
        for (const id of node.items) {
          if (id.startsWith("#")) {
            const tag = key({
              kind: "tag",
              registry: "minecraft:item",
              id: id.slice(1),
            });
            if (!tags.get(tag)?.members_known) return null;
            values.push(...(members.get(tag) || []));
          } else values.push(id);
        }
        return new Set(values);
      }
      if (["intersection", "alternatives"].includes(node.kind)) {
        const sets = node.children.map(candidates);
        if (sets.some((s: any) => s === null)) return null;
        if (node.kind === "alternatives")
          return new Set(sets.flatMap((s: Set<string>) => [...s]));
        return new Set(
          [...(sets[0] || [])].filter((id: any) =>
            sets.every((s: Set<string>) => s.has(id)),
          ),
        );
      }
      if (node.kind === "difference") {
        if (
          canonical(node.subtracted).includes('"components"') ||
          canonical(node.subtracted).includes('"opaque"')
        )
          return null;
        const a = candidates(node.base),
          b = candidates(node.subtracted);
        if (!a || !b) return null;
        return new Set([...a].filter((id) => !b.has(id)));
      }
      return node.kind === "empty" ? new Set() : null;
    }
    function ingredientEdges(
      node: any,
      slot: number,
      root: any = node,
      branch = "",
      via: Ref[] = [],
    ) {
      if (node.kind === "empty" || node.kind === "opaque") return;
      if (node.kind === "alternatives") {
        node.children.forEach((c: any, i: number) =>
          ingredientEdges(c, slot, root, branch + "/" + i, via),
        );
        return;
      }
      if (["intersection", "difference", "components"].includes(node.kind)) {
        const pool = candidates(node);
        if (pool === null) {
          unknown(node.pointer, "Predicate membership is unknown", node);
          return;
        }
        const tagPath: Ref[] = [];
        const gather = (n: any) => {
          if (n.kind === "tag")
            tagPath.push({ kind: "tag", registry: n.registry, id: n.id });
          if (n.kind === "components")
            for (const id of n.items.filter(
              (i: any) => typeof i === "string" && i.startsWith("#"),
            ))
              tagPath.push({
                kind: "tag",
                registry: "minecraft:item",
                id: id.slice(1),
              });
          for (const c of n.children || []) gather(c);
          if (n.base) gather(n.base);
        };
        gather(node);
        for (const id of [...pool].sort())
          edge(
            { kind: "item", id },
            "input",
            node.pointer,
            slot,
            1,
            "item",
            [root],
            branch,
            [...via, ...tagPath],
          );
        // Keep referenced tags as predicate references without declaring every member a valid input.
        const walk = (n: any) => {
          if (n.kind === "tag")
            edge(
              { kind: "tag", registry: n.registry, id: n.id },
              "predicate",
              n.pointer,
              slot,
              null,
              null,
              [root],
              branch,
              via,
            );
          for (const c of n.children || []) walk(c);
          if (n.base) walk(n.base);
          if (n.subtracted) walk(n.subtracted);
        };
        walk(node);
        return;
      }
      if (node.kind === "tag") {
        const ref: Ref = { kind: "tag", registry: node.registry, id: node.id };
        edge(
          ref,
          "input",
          node.pointer,
          slot,
          node.count,
          registryKind[node.registry] === "fluid" ? "mB" : "item",
          [],
          branch,
          via,
        );
        const t = tags.get(key(ref));
        if (!t?.members_known) {
          unknown(node.pointer, "Tag membership unavailable", node);
          return;
        }
        if (expandTags)
          for (const id of members.get(key(ref)) || [])
            edge(
              { kind: registryKind[node.registry], id },
              "input",
              node.pointer,
              slot,
              node.count,
              registryKind[node.registry] === "fluid" ? "mB" : "item",
              [],
              branch,
              [...via, ref],
            );
        return;
      }
      edge(
        { kind: node.kind === "fluid" ? "fluid" : "item", id: node.id },
        "input",
        node.pointer,
        slot,
        node.count,
        node.unit ?? "item",
        [],
        branch,
        via,
      );
    }
    let body: any = null;
    try {
      body = expression?.body == null ? null : parseJson(expression.body);
    } catch {
      unknown("", "Invalid encoded JSON", expression.body);
    }
    const selected = adapterRegistry.find(
      (a) =>
        a.minecraft.includes(snapshot.manifest.minecraft_version) &&
        a.serializers.includes(
          object.kind === "loot_table"
            ? "minecraft:loot_table"
            : recipe?.serializer,
        ) &&
        Object.keys(a.modVersions).every(id => Object.hasOwn(mods, id)),
    );
    if (selected) {
      const differences = Object.entries(selected.modVersions)
        .filter(([id, verified]) => mods[id] !== verified)
        .map(([mod_id, verified]) => ({ mod_id, installed: mods[mod_id], verified }));
      projection.adapter_version_status = differences.length ? "unverified_mod_version" : "verified";
      if (differences.length) projection.unverified_mod_versions = differences;
    }
    if (selected && body !== null && expression?.status === "ok") {
      projection.adapter = selected.id;
      try {
        if (object.kind === "recipe") {
          if (body.type !== recipe.serializer) {
            unknown("/type", "Encoded type and serializer disagree", body.type);
          }
          const isCreate = selected.id.startsWith("create");
          const allowed = new Set([
            ...selected.fields,
            "type",
            "neoforge:conditions",
          ]);
          for (const field of Object.keys(body))
            if (!allowed.has(field))
              unknown(
                "/" + escapePointer(field),
                "Unsupported top-level field",
                body[field],
              );
          const inputEntries: {
            value: any;
            pointer: string;
            slot: number;
          }[] = [];
          if (recipe.serializer === "minecraft:crafting_shaped") {
            if (
              !Array.isArray(body.pattern) ||
              !body.key ||
              !body.pattern.length
            )
              throw Error("Invalid shaped pattern");
            const width = body.pattern[0].length;
            if (
              body.pattern.some(
                (r: any) => typeof r !== "string" || r.length !== width,
              )
            )
              throw Error("Non-rectangular pattern");
            projection.parameters.width = width;
            projection.parameters.height = body.pattern.length;
            body.pattern.forEach((r: string, row: number) =>
              [...r].forEach((symbol, col) =>
                inputEntries.push({
                  value:
                    symbol === " "
                      ? null
                      : (body.key[symbol] ?? { unknown_symbol: symbol }),
                  pointer:
                    symbol === " "
                      ? "/pattern/" + row
                      : "/key/" + escapePointer(symbol),
                  slot: row * width + col,
                }),
              ),
            );
          } else if (Array.isArray(body.ingredients))
            body.ingredients.forEach((v: any, i: number) =>
              inputEntries.push({
                value: v,
                pointer: "/ingredients/" + i,
                slot: i,
              }),
            );
          else if (body.ingredient !== undefined)
            inputEntries.push({
              value: body.ingredient,
              pointer: "/ingredient",
              slot: 0,
            });
          else throw Error("Required ingredient field missing");
          for (const entry of inputEntries) {
            const node = parseIngredient(entry.value, entry.pointer);
            projection.inputs.push({ slot: entry.slot, expression: node });
            ingredientEdges(node, entry.slot);
          }
          const outputs = isCreate ? body.results : [body.result];
          if (!Array.isArray(outputs)) throw Error("Result list unavailable");
          outputs.forEach((value: any, slot: number) => {
            const pointer = isCreate ? "/results/" + slot : "/result";
            const result = typeof value === "string" ? { id: value } : value;
            if (!result || (!result.id && !result.fluid)) {
              unknown(pointer, "Unsupported result", value);
              return;
            }
            const kind =
              result.fluid || (isCreate && result.amount !== undefined)
                ? "fluid"
                : "item";
            const id = result.fluid ?? result.id;
            const count =
              kind === "fluid" ? (result.amount ?? null) : (result.count ?? 1);
            const chance = result.chance ?? 1;
            projection.outputs.push({
              slot,
              kind,
              id,
              count,
              chance,
              components: result.components ?? null,
              mode: "fixed",
              pointer,
            });
            edge(
              { kind, id },
              "output",
              pointer,
              slot,
              count,
              kind === "fluid" ? "mB" : "item",
              chance === 1 ? [] : [{ chance }],
            );
            if (count === null || count <= 0)
              model.diagnostics.push({
                source,
                pointer,
                code: "ANOMALOUS_QUANTITY",
                value: count,
              });
            for (const f of Object.keys(result))
              if (
                ![
                  "id",
                  "fluid",
                  "count",
                  "amount",
                  "chance",
                  "components",
                ].includes(f)
              )
                unknown(
                  pointer + "/" + escapePointer(f),
                  "Unsupported output field",
                  result[f],
                );
          });
          for (const field of [
            "experience",
            "cookingtime",
            "processing_time",
            "heat_requirement",
            "keep_held_item",
          ])
            if (body[field] !== undefined)
              projection.parameters[field] = body[field];
          const defaulted: string[] = [];
          const parameter = (name: string, fallback: Json) => {
            projection.parameters[name] = body[name] ?? fallback;
            if (body[name] === undefined) defaulted.push(name);
          };
          // Containers are auxiliary serving requirements, not ordinary ingredient
          // slots. A declared carrier does not imply one container per whole batch.
          const container = (value: any, ptr: string) => {
            const node = parseIngredient(value, ptr);
            projection.parameters[ptr.slice(1)] = node;
            const start = projection.evidence.length;
            ingredientEdges(node, -1);
            for (const e of projection.evidence.slice(start)) {
              e.role = "container";
              e.slot = null;
            }
          };
          if (selected.id === "farmersdelight-cooking@1") {
            parameter("cookingtime", 200);
            parameter("experience", 0);
            parameter("recipe_book_tab", "misc");
            projection.parameters.input_match = "unordered";
            if (body.container) {
              container(
                { item: body.container.id, count: body.container.count ?? 1 },
                "/container",
              );
              projection.parameters.container_stack = body.container;
              if (body.container.components)
                unknown(
                  "/container/components",
                  "Serving container component matching is not interpreted",
                  body.container.components,
                );
            } else {
              const observed = snapshot.db
                .prepare(
                  "SELECT value_json FROM observations WHERE kind='recipe' AND object_id=? AND pointer='/result_remainder' AND status='ok'",
                )
                .get(object.id);
              const remainder = observed
                ? parseJson(observed.value_json)
                : null;
              projection.parameters.container = {
                mode: "output_crafting_remainder",
                value: remainder,
              };
              if (remainder?.id && !remainder.empty)
                container(
                  { item: remainder.id, count: remainder.count ?? 1 },
                  "/container",
                );
              if (!observed)
                unknown(
                  "/container",
                  "Output crafting remainder was not observed",
                  null,
                );
            }
          }
          if (selected.id.startsWith("kaleidoscope-")) {
            const stockpot = selected.id === "kaleidoscope-stockpot@1";
            parameter("time", stockpot ? 300 : 200);
            projection.parameters.input_match = "unordered";
            if (stockpot) {
              parameter("soup_base", "minecraft:water");
              if (body.carrier === undefined) defaulted.push("carrier");
              container(body.carrier ?? { item: "minecraft:bowl" }, "/carrier");
              for (const name of [
                "cooking_texture",
                "finished_texture",
                "cooking_bubble_color",
                "finished_bubble_color",
              ])
                if (body[name] !== undefined)
                  projection.parameters[name] = body[name];
              for (const e of projection.evidence)
                e.conditions.push({
                  soup_base: projection.parameters.soup_base,
                });
            } else {
              parameter("stir_fry_count", 3);
              if (body.carrier !== undefined)
                container(body.carrier, "/carrier");
              else {
                projection.parameters.carrier = { kind: "empty" };
                defaulted.push("carrier");
              }
            }
          }
          if (selected.id.startsWith("farm-and-charm-")) {
            projection.parameters.processing_time = null;
            unknown(
              "/processing_time",
              "Timing and fuel/machine state are outside this recipe codec",
              null,
            );
            if (selected.id === "farm-and-charm-mincer@1") {
              parameter("experience", 0);
              projection.parameters.recipe_type = body.recipe_type;
            } else {
              projection.parameters.requiresLearning = body.requiresLearning;
              projection.parameters.input_match = "unordered";
              projection.parameters.machine_input_slots = [1, 2, 3];
              for (const e of projection.evidence)
                if (body.requiresLearning)
                  e.conditions.push({ requires_learning: true });
              for (const output of projection.outputs)
                (output as any).mode = "fixed_identity_dynamic_components";
              unknown(
                "/result/components",
                "Stove may merge ingredient effects into the output; final components depend on inputs",
                body.result.components ?? null,
              );
            }
          }
          if (defaulted.length)
            projection.parameters.defaulted_fields = defaulted;
          if (body["neoforge:conditions"])
            projection.parameters.conditions = body["neoforge:conditions"];
          if (Array.isArray(body["neoforge:conditions"]))
            for (const e of projection.evidence)
              e.conditions.push(...body["neoforge:conditions"]);
          if (body.keep_held_item === true)
            for (const e of projection.evidence.filter(
              (e) => e.role === "input" && e.slot === 1,
            ))
              e.role = "catalyst";
        } else {
          const walk = (
            entry: any,
            ptr: string,
            conditions: Json[],
            functions: Json[],
            branch: string,
          ) => {
            if (!entry || typeof entry !== "object") {
              unknown(ptr, "Invalid loot entry", entry);
              return;
            }
            const cond = [...conditions, ...(entry.conditions || [])],
              fn = [...functions, ...(entry.functions || [])];
            const safeFunctions = new Set(
              [
                "set_count",
                "limit_count",
                "apply_bonus",
                "explosion_decay",
                "enchanted_count_increase",
                "enchant_randomly",
                "enchant_with_levels",
                "set_enchantments",
                "set_name",
                "set_lore",
                "copy_name",
                "copy_custom_data",
                "set_custom_data",
                "set_components",
                "copy_components",
                "set_damage",
                "set_attributes",
                "fill_player_head",
                "set_potion",
                "exploration_map",
                "set_stew_effect",
                "set_contents",
                "set_loot_table",
                "copy_state",
                "set_banner_pattern",
              ].map((s) => "minecraft:" + s),
            );
            if (fn.some((f: any) => !safeFunctions.has(f.function))) {
              unknown(
                ptr,
                "Loot function can change item identity or is unsupported",
                entry,
              );
              return;
            }
            const type = entry.type;
            if (type === "minecraft:item" && typeof entry.name === "string")
              edge(
                { kind: "item", id: entry.name },
                "loot",
                ptr,
                null,
                null,
                "item",
                cond,
                branch,
                [],
                "interpreted",
                fn,
              );
            else if (
              type === "minecraft:tag" &&
              typeof entry.name === "string"
            ) {
              const ref: Ref = {
                kind: "tag",
                registry: "minecraft:item",
                id: entry.name,
              };
              edge(
                ref,
                "loot",
                ptr,
                null,
                null,
                "item",
                cond,
                branch,
                [],
                "interpreted",
                fn,
              );
              if (tags.get(key(ref))?.members_known) {
                if (expandTags)
                  for (const id of members.get(key(ref)) || [])
                    edge(
                      { kind: "item", id },
                      "loot",
                      ptr,
                      null,
                      null,
                      "item",
                      cond,
                      branch,
                      [ref],
                      "interpreted",
                      fn,
                    );
              } else unknown(ptr, "Loot tag membership unknown", entry);
            } else if (
              type === "minecraft:loot_table" &&
              typeof (entry.value ?? entry.name) === "string"
            )
              edge(
                { kind: "loot_table", id: entry.value ?? entry.name },
                "loot_reference",
                ptr,
                null,
                null,
                null,
                cond,
                branch,
                [],
                "interpreted",
                fn,
              );
            else if (
              [
                "minecraft:alternatives",
                "minecraft:sequence",
                "minecraft:group",
              ].includes(type) &&
              Array.isArray(entry.children)
            )
              entry.children.forEach((c: any, i: number) =>
                walk(
                  c,
                  ptr + "/children/" + i,
                  cond,
                  fn,
                  branch + "/" + type + ":" + i,
                ),
              );
            else if (type !== "minecraft:empty")
              unknown(ptr, "Unknown loot entry", entry);
          };
          for (const [i, pool] of (body.pools || []).entries()) {
            projection.parameters["pool_" + i] = {
              rolls: pool.rolls ?? null,
              bonus_rolls: pool.bonus_rolls ?? null,
            };
            for (const [j, entry] of (pool.entries || []).entries())
              walk(
                entry,
                `/pools/${i}/entries/${j}`,
                pool.conditions || [],
                [...(body.functions || []), ...(pool.functions || [])],
                String(i),
              );
          }
        }
        projection.input_status = projection.unknown.some(
          (u) =>
            u.pointer.includes("ingredient") || u.pointer.startsWith("/key"),
        )
          ? "partial"
          : "ok";
        projection.output_status = projection.unknown.some((u) =>
          u.pointer.startsWith("/result"),
        )
          ? "partial"
          : "ok";
        if (object.kind === "loot_table" && projection.unknown.length)
          projection.output_status = "partial";
        projection.parameter_status = projection.unknown.length
          ? "partial"
          : "ok";
      } catch (error: any) {
        unknown("", error.message, body);
        projection.input_status = "partial";
        projection.output_status = "partial";
        projection.parameter_status = "partial";
      }
    } else
      unknown(
        "",
        selected
          ? "Encoding is unavailable or partial"
          : object.kind in WORLDGEN_REGISTRIES
            ? "Worldgen definition has no semantic adapter"
            : "Unsupported serializer or version",
        null,
      );
    // Lexical clues survive missing targets and unsupported serializers. Unknown
    // registry/type stays a reference rather than being guessed as an item tag.
    const raw = (
      target: Ref,
      ptr: string,
      e: any,
      reference_type: "tag" | "id",
    ) => {
      edge(
        target,
        "reference",
        ptr,
        null,
        null,
        null,
        [],
        "",
        [],
        "raw_reference",
      );
      Object.assign(projection.evidence[projection.evidence.length - 1], {
        representation: e.representation,
        source_id: e.source_id,
        reference_type,
      });
      if (e.api)
        projection.evidence[projection.evidence.length - 1].api = e.api;
    };
    const scanBody = (body: string | null, e: any, basePointer = "") => {
      const scan = (value: any, ptr: string) => {
        if (typeof value === "string") {
          const tag = value.startsWith("#") || ptr.endsWith("/tag");
          const id = value.startsWith("#") ? value.slice(1) : value;
          if (!/^[a-z0-9_.-]+:[a-z0-9/._-]+$/.test(id)) return;
          const targets: Ref[] = tag
            ? [...tags.values()]
                .filter((t) => t.id === id)
                .map((t) => ({ kind: "tag", registry: t.registry, id }))
            : (ids.get(id) || []).map((o) => ({ kind: o.kind, id }));
          for (const target of [
            ...targets,
            ...(tag || !targets.length
              ? [{ kind: "reference", id } as Ref]
              : []),
          ])
            raw(target, ptr, e, tag ? "tag" : "id");
        } else if (value && typeof value === "object")
          for (const [k, v] of Object.entries(value)) {
            scan(k, ptr + "/" + escapePointer(k) + "/@key");
            scan(v, ptr + "/" + escapePointer(k));
          }
      };
      try {
        scan(parseJson(body), basePointer);
      } catch {
        // Invalid JSON has no trustworthy field path; retain known-ID clues.
        if (typeof body === "string")
          for (const id of [...ids.keys()].filter((id) => body.includes(id)))
            for (const candidate of ids.get(id) || [])
              raw({ kind: candidate.kind, id }, basePointer, e, "id");
      }
    };
    for (const e of snapshot.db
      .prepare(
        "SELECT * FROM expressions WHERE kind=? AND object_id=? ORDER BY representation,pointer",
      )
      .all(object.kind, object.id)) {
      scanBody(e.body, e);
    }
    for (const observation of snapshot.db
      .prepare("SELECT * FROM observations WHERE kind=? AND object_id=?")
      .all(object.kind, object.id)) {
      if (
        object.kind in WORLDGEN_REGISTRIES &&
        ["ok", "partial"].includes(observation.status) &&
        observation.value_json !== null
      )
        scanBody(
          observation.value_json,
          {
            representation: "runtime_observation",
            source_id: null,
            api: observation.api,
          },
          observation.pointer,
        );
      if (observation.status !== "ok" || observation.value_json === null)
        continue;
      try {
        const value = parseJson(observation.value_json);
        if (observation.pointer === "/display_inputs")
          for (const slot of value)
            for (const c of slot.candidates || [])
              edge(
                { kind: "item", id: c.id },
                "input",
                observation.pointer,
                slot.slot,
                c.count ?? null,
                "item",
                [],
                "",
                [],
                "display_candidate",
              );
        if (
          observation.pointer === "/display_result" &&
          value.id &&
          !value.empty
        )
          edge(
            { kind: "item", id: value.id },
            "output",
            observation.pointer,
            0,
            value.count ?? null,
            "item",
            [],
            "",
            [],
            "display_candidate",
          );
      } catch {
        model.diagnostics.push({
          source,
          code: "INVALID_OBSERVATION",
          pointer: observation.pointer,
        });
      }
    }
    model.projections.push(projection);
    model.evidence.push(...projection.evidence);
  }
  for (const binding of snapshot.rows("bindings"))
    model.evidence.push({
      source: { kind: binding.kind, id: binding.source_id },
      target: { kind: binding.target_kind, id: binding.target_id },
      level: "interpreted",
      role: "binding",
      slot: null,
      branch: "",
      pointer: "",
      api: parseJson(binding.evidence_json)?.api,
      count: null,
      unit: null,
      conditions: [],
      functions: [],
      via: [],
      resolved: !!binding.resolved,
      adapter: "runtime-binding@1",
    });
  const lootEdges = model.evidence.filter(
    (e) => e.source.kind === "loot_table" && e.level === "interpreted",
  );
  const byLoot = new Map<string, Evidence[]>();
  for (const e of lootEdges)
    byLoot.set(key(e.source), [...(byLoot.get(key(e.source)) || []), e]);
  for (const p of model.projections.filter(
    (p) => p.source.kind === "loot_table",
  )) {
    let expanded = 0;
    const walk = (
      current: Ref,
      visited: Set<string>,
      conditions: Json[],
      functions: Json[],
      via: Ref[],
      path: {
        object: Ref;
        pointer: string;
      }[],
    ) => {
      for (const e of byLoot.get(key(current)) || []) {
        if (++expanded > 10000) {
          if (expanded === 10001) {
            p.unknown.push({
              pointer: "",
              reason: "LOOT_EXPANSION_LIMIT",
              expression: null,
            });
            p.output_status = "partial";
          }
          return;
        }
        const nextPath = [...path, { object: current, pointer: e.pointer }];
        if (e.role === "loot_reference") {
          if (visited.has(key(e.target)) || via.length >= 16) {
            const reason = visited.has(key(e.target))
              ? "LOOT_CYCLE"
              : "LOOT_DEPTH_LIMIT";
            model.diagnostics.push({
              source: p.source,
              pointer: e.pointer,
              code: reason,
              path: nextPath,
            });
            p.unknown.push({
              pointer: path[0]?.pointer ?? e.pointer,
              reason,
              expression: e.target as any,
            });
            p.output_status = "partial";
            continue;
          }
          walk(
            e.target,
            new Set([...visited, key(e.target)]),
            [...conditions, ...e.conditions],
            [...functions, ...e.functions],
            [...via, e.target],
            nextPath,
          );
        } else if (via.length) {
          const derived = {
            ...e,
            source: p.source,
            pointer: path[0].pointer,
            conditions: [...conditions, ...e.conditions],
            functions: [...functions, ...e.functions],
            via: [...via, ...e.via],
            path: nextPath,
          };
          p.evidence.push(derived);
          model.evidence.push(derived);
        }
      }
    };
    walk(p.source, new Set([key(p.source)]), [], [], [], []);
  }
  const sorted = <T>(rows: T[]) =>
    rows
      .map((value) => ({ value, sort: canonical(value) }))
      .sort((a, b) => a.sort.localeCompare(b.sort, "en"))
      .map((row) => row.value);
  for (const p of model.projections) {
    p.evidence = sorted(p.evidence);
    p.unknown = sorted(p.unknown);
  }
  model.projections.sort((a, b) =>
    key(a.source).localeCompare(key(b.source), "en"),
  );
  model.evidence = sorted(model.evidence);
  return model;
}
