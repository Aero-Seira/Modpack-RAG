import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fixture } from "./fixtures.mjs";

const { runQuery } = createRequire(import.meta.url)("../tools/packages/snapshot/dist/index.js");
const directory = path.resolve(process.argv[2]);
const largeMembers = Array.from({ length: 240 }, (_, i) => "demo:extra_" + String(i).padStart(4, "0"));
const snapshot = fixture(path.join(directory, "snapshot"), "A", { extraItems: largeMembers.length });
const db = new DatabaseSync(snapshot);
const item = id => ({ item: id });
const itemStack = id => ({ id, count: 1 });
const tag = id => ({ tag: id });
const tagRef = id => ({ kind: "tag", registry: "minecraft:item", id });
const opaque = { type: "test:predicate", hint: "test:grain" };
const shapeless = "minecraft:crafting_shapeless";
const names = { grain: "谷物", flour: "面粉", mash: "麦浆", bread: "面包", tool: "磨具", other: "杂粮" };

// Populate snapshot facts only. Both cold projections and the shared index use the real adapters.
db.exec("BEGIN; UPDATE mods SET version='6.0.11' WHERE modid='create'");
const object = db.prepare("INSERT INTO objects VALUES (?,?,?,?,?,?)");
for (const id of Object.keys(names))
  object.run("item", "test:" + id, "test", "item.test." + id, "ok", "{}");
function addTag(id, members) {
  db.prepare("INSERT INTO tags VALUES ('minecraft:item',?,'ok',1)").run(id);
  const member = db.prepare("INSERT INTO tag_members VALUES ('minecraft:item',?,?)");
  for (const value of members) member.run(id, value);
}
addTag("test:grains", ["test:grain", "test:other"]);
addTag("test:used_empty", []);
addTag("test:unused_empty", []);
addTag("test:ab", ["demo:b", "demo:a"]);
addTag("test:bc", ["demo:b", "demo:c"]);
addTag("test:large", largeMembers);
function recipe(id, ingredients, output, type = shapeless) {
  const rid = "test:" + id;
  object.run("recipe", rid, "test", null, "ok", "{}");
  db.prepare("INSERT INTO recipes VALUES (?,?,?,'ok',NULL,NULL,NULL)")
    .run(rid, type === shapeless ? "minecraft:crafting" : type, type);
  const body = { type, ingredients, ...(type === "create:mixing" ? { results: [{ id: output }] } : { result: { id: output } }) };
  db.prepare("INSERT INTO expressions VALUES ('recipe',?,'runtime_codec','','Recipe.CODEC.encodeStart','ok',?,NULL)")
    .run(rid, JSON.stringify(body));
}
recipe("mill", [tag("test:grains"), item("test:tool")], "test:flour");
recipe("crush", [item("test:grain")], "test:flour");
recipe("soak", [item("test:grain")], "test:mash");
recipe("dry", [item("test:mash")], "test:flour");
recipe("bake", [item("test:flour")], "test:bread");
recipe("recover", [item("test:flour")], "test:grain");
recipe("shortcut", [item("test:grain")], "test:bread", "test:unknown");
recipe("broken", [tag("test:used_empty"), item("test:missing")], "demo:d");
recipe("large", [tag("test:large")], "demo:d");
recipe("mix", [{ type: "neoforge:tag", tag: "demo:water", amount: 500 }], "demo:d", "create:mixing");
const components = { type: "neoforge:components", items: ["demo:a", "demo:b"], components: { "minecraft:damage": 1 } };
const difference = subtracted => ({ type: "neoforge:difference", base: tag("test:ab"), subtracted });
recipe("predicates", [
  { item: "demo:a", count: 2 },
  tag("test:ab"),
  [tag("test:ab"), item("demo:b"), item("demo:c")],
  { type: "neoforge:intersection", children: [tag("test:ab"), tag("test:bc")] },
  difference(item("demo:b")),
  components,
  opaque,
  difference(opaque),
], "demo:d");
const observe = db.prepare("INSERT INTO observations VALUES (?,?,?,'fixture','ok',?)");
for (const [id, damage] of [["demo:a", 1], ["demo:b", 0]])
  observe.run("item", id, "/default_components", JSON.stringify({ "minecraft:damage": damage, "minecraft:max_stack_size": 1 }));
observe.run("recipe", "test:shortcut", "/display_inputs", JSON.stringify([{ slot: 0, candidates: [itemStack("test:grain"), itemStack("test:missing_display")] }]));
observe.run("recipe", "test:shortcut", "/display_result", JSON.stringify(itemStack("test:bread")));
for (const kind of ["item", "recipe"]) {
  const { n } = db.prepare("SELECT count(*) n FROM objects WHERE kind=?").get(kind);
  db.prepare("UPDATE capabilities SET attempted=?,retained=? WHERE domain=?").run(n, n, kind);
}
db.exec("COMMIT");
db.close();
const sha256 = createHash("sha256").update(readFileSync(snapshot)).digest("hex");
const publication = path.join(path.dirname(snapshot), "publication.json");
writeFileSync(publication, JSON.stringify({ ...JSON.parse(readFileSync(publication)), sha256 }));
const translations = { default: { zh_cn: {}, en_us: {} }, effective: { zh_cn: {}, en_us: {} } };
for (const [view, maps] of Object.entries(translations)) {
  for (const [id, label] of Object.entries(names)) {
    const text = view === "effective" && id === "other" ? names.grain : label;
    maps.zh_cn["item.test." + id] = { text, language: "zh_cn", fallback: false };
    maps.en_us["item.test." + id] = { text: id, language: "en_us", fallback: false };
  }
}
writeFileSync(path.join(path.dirname(snapshot), "supplement.json"), JSON.stringify({
  format: "modpack-rag.supplement", version: 2, snapshot_sha256: sha256,
  context: { language: "zh_cn" }, translations,
}));

const checks = [];
function check(name, fn) {
  fn();
  checks.push(name);
}
function request(...args) {
  return runQuery([...args, "--snapshot", snapshot, "--cache-dir", path.join(directory, "cache")]);
}
function call(...args) {
  const result = request(...args);
  assert.equal(result.error, undefined, JSON.stringify({ args, error: result.error }));
  assert.equal(result.snapshot.sha256, sha256);
  assert.equal(result.summary.current_game_state, "not_checked");
  assert.equal(result.summary.semantic_status, result.coverage.status);
  assert.equal(result.execution.finished, true);
  return result;
}
function invalid(...args) {
  const response = request(...args);
  assert.equal(response.error?.code, "INVALID_ARGUMENT", JSON.stringify(args));
  return response.error.message;
}

check("CLI advertises all three commands", () => {
  const help = runQuery(["--help"]).results[0];
  for (const command of ["audit", "path", "substitutes"]) assert.ok(help.commands.includes(command));
});

const auditChecks = ["missing_references", "empty_tags", "duplicate_names", "capture_diagnostics", "dangling_bindings", "unverified_adapters"];
check("audit accounts for every finding, evidence level and severity", () => {
  const args = ["audit", "--limit", "1000", "--bytes", "1000000"];
  const { results, audit, result_identity, execution, coverage } = call(...args);
  assert.equal(execution.truncated, false);
  assert.equal(coverage.status, "partial");
  assert.ok(coverage.domains.some(d => d.domain === "recipe"));
  assert.ok(coverage.unexplained > 0);
  assert.ok(coverage.gaps.some(g => g.includes("duplicate_names")));
  assert.equal(audit.scope_mod, null);
  assert.equal(audit.total_findings, results.length);
  assert.deepEqual(audit.checks_run, auditChecks);
  assert.deepEqual([...new Set(results.map(r => r.check))], auditChecks);
  for (const name of auditChecks)
    assert.equal(audit.counts_by_check[name], results.filter(r => r.check === name).length);
  for (const severity of ["error", "warning", "info"])
    assert.equal(audit.counts_by_severity[severity], results.filter(r => r.severity === severity).length);
  const missing = results.filter(r => r.check === "missing_references");
  const interpreted = missing.find(r => r.level === "interpreted" && r.target.id === "test:missing");
  assert.deepEqual(interpreted.source, { kind: "recipe", id: "test:broken" });
  assert.equal(interpreted.target.kind, "item");
  assert.equal(interpreted.severity, "error");
  assert.equal(interpreted.role, "input");
  assert.equal(interpreted.pointer, "/ingredients/1");
  assert.ok(interpreted.details_query);
  assert.ok(missing.some(r => r.level === "display_candidate" && r.target.id === "test:missing_display" && r.severity === "warning"));
  assert.ok(missing.some(r => r.level === "raw_reference" && r.target.id === "test:missing" && r.severity === "warning"));
  const empty = results.filter(r => r.check === "empty_tags");
  assert.deepEqual(empty.map(r => [r.registry, r.id, r.severity]), [["minecraft:item", "test:used_empty", "warning"]]);
  assert.equal(empty[0].referenced_by_count, 1);
  const diagnostic = results.find(r => r.check === "capture_diagnostics");
  assert.deepEqual([diagnostic.id, diagnostic.phase, diagnostic.status, diagnostic.code, diagnostic.severity],
    ["demo:unknown_1", "encoding", "failed", "ENCODE_FAILED", "warning"]);
  const binding = results.find(r => r.check === "dangling_bindings");
  assert.deepEqual(binding.source, { kind: "entity", id: "demo:mob" });
  assert.deepEqual(binding.target, { kind: "loot_table", id: "demo:missing" });
  assert.equal(binding.severity, "error");
  const adapters = results.filter(r => r.check === "unverified_adapters");
  assert.equal(adapters.length, 1);
  assert.deepEqual([adapters[0].adapter, adapters[0].count, adapters[0].severity], ["create-processing@2", 2, "info"]);
  assert.deepEqual(adapters[0].sample_rule_ids, ["demo:complex", "test:mix"]);
  assert.deepEqual(adapters[0].unverified_mod_versions, [{ mod_id: "create", installed: "6.0.11", verified: "6.0.10" }]);
  assert.match(result_identity, /^[a-f0-9]{64}$/);
  const repeat = call(...args);
  assert.equal(repeat.result_identity, result_identity);
  assert.deepEqual(repeat.results, results);
});

check("audit scopes exact duplicate names by translation view, language and namespace", () => {
  const args = ["audit", "--checks", "duplicate_names"];
  const { results, audit } = call(...args, "--mod", "test", "--lang", "zh_cn", "--name-view", "effective");
  assert.deepEqual(audit.checks_run, ["duplicate_names"]);
  assert.equal(audit.scope_mod, "test");
  assert.equal(results.length, 1);
  const [group] = results;
  assert.deepEqual(group.ids, ["test:grain", "test:other"]);
  assert.deepEqual([group.display_text, group.count, group.language, group.name_view, group.severity],
    ["谷物", 2, "zh_cn", "effective", "info"]);
  assert.equal(group.details_query.command, "compare");
  for (const filter of [["--mod", "demo"], ["--lang", "en_us"], ["--name-view", "default"]])
    assert.deepEqual(call(...args, ...filter).results, []);
  const subset = ["audit", "--checks", "capture_diagnostics,dangling_bindings"];
  assert.deepEqual(call(...subset, "--mod", "test").results, []);
  assert.deepEqual(call(...subset, "--mod", "demo").results.map(r => r.check), ["capture_diagnostics", "dangling_bindings"]);
  invalid("audit", "--checks", "empty_tags,unknown");
  invalid("audit", "--checks", "duplicate_names", "--name-view", "unknown");
  const versions = call("audit", "--checks", "unverified_adapters", "--mod", "test");
  assert.deepEqual(versions.results.map(r => [r.count, r.sample_rule_ids]), [[1, ["test:mix"]]]);
});

const route = ["path", "--from", "test:grain", "--to", "test:bread"];
check("path preserves converging shortest paths, longer paths, complete rules and evidence", () => {
  const { results, path: info, execution, coverage } = call(...route);
  assert.equal(info.reachable, true);
  assert.equal(info.depth_unit, "graph_edge");
  assert.deepEqual([info.found_paths, info.shortest_edges], [3, 4]);
  assert.ok(info.cycles_avoided > 0);
  assert.equal(execution.truncated, false);
  assert.equal(coverage.status, "partial");
  assert.ok(coverage.unexplained > 0);
  assert.deepEqual(results.map(r => [r.edge_count, r.step_count]), [[4, 2], [4, 2], [6, 3]]);
  assert.deepEqual(results.map(r => r.nodes.map(n => n.ref.id)), [
    ["test:grain", "test:crush", "test:flour", "test:bake", "test:bread"],
    ["test:grain", "test:mill", "test:flour", "test:bake", "test:bread"],
    ["test:grain", "test:soak", "test:mash", "test:dry", "test:flour", "test:bake", "test:bread"],
  ]);
  for (const { nodes, links, edge_count } of results) {
    assert.equal(new Set(nodes.map(n => JSON.stringify(n.ref))).size, edge_count + 1);
    assert.equal(links.length, edge_count);
    for (const [i, link] of links.entries()) {
      assert.deepEqual(link.from, nodes[i].ref);
      assert.deepEqual(link.to, nodes[i + 1].ref);
      assert.ok(link.evidence.length && link.evidence.every(e => e.resolved && e.level === "interpreted"));
    }
  }
  const mill = results[1].nodes[1].rule;
  assert.equal(mill.adapter, "vanilla@1");
  assert.deepEqual(mill.inputs.map(i => i.expression.id), ["test:grains", "test:tool"]);
  assert.deepEqual(results[1].links[0].evidence[0].via, [tagRef("test:grains")]);
  assert.deepEqual(call(...route).results, results);
});

check("path distinguishes exhausted search, identity and traversal limits", () => {
  const unreachable = ["path", "--from", "test:grain", "--to", "test:tool"];
  const none = call(...unreachable);
  assert.deepEqual(none.results, []);
  assert.equal(none.path.reachable, false);
  assert.equal(none.path.shortest_edges, null);
  assert.equal(none.execution.truncated, false);
  const same = call("path", "--from", "test:grain", "--to", "test:grain", "--max-depth", "0");
  assert.deepEqual(same.results.map(r => [r.edge_count, r.step_count, r.nodes.length, r.links]), [[0, 0, 1, []]]);
  assert.equal(same.path.shortest_edges, 0);
  for (const [flag, value, reason] of [
    ["--max-depth", "3", "depth"], ["--max-nodes", "1", "nodes"],
    ["--max-fanout", "1", "fanout"], ["--time-ms", "0", "time"],
  ]) {
    const bounded = call(...unreachable, flag, value);
    assert.equal(bounded.path.reachable, false);
    assert.equal(bounded.execution.truncated, true);
    assert.ok(bounded.execution.limits.includes(reason));
    assert.ok(bounded.execution.stops.some(s => s.reason === reason));
  }
  assert.equal(call(...route, "--max-depth", "3").path.reachable, false);
  const limited = call(...route, "--max-paths", "2", "--limit", "1");
  assert.equal(limited.path.found_paths, 2);
  assert.equal(limited.pagination.matched, 2);
  assert.ok(limited.execution.limits.includes("paths") && limited.execution.limits.includes("limit"));
  const next = call(...route, "--max-paths", "2", "--cursor", limited.pagination.next_cursor);
  assert.equal(next.pagination.next_cursor, null);
  assert.deepEqual(next.execution.limits, ["paths"]);
  assert.equal(next.execution.truncated, true);
  assert.equal(call(...route, "--max-paths", "3").execution.truncated, false);
});

check("path follows resolved loot bindings and validates typed endpoints and budgets", () => {
  const loot = call("path", "--from-kind", "block", "--from", "demo:unobtainable", "--to", "demo:iron_ingot");
  assert.deepEqual(loot.results[0].nodes.map(n => n.ref.kind), ["block", "loot_table", "item"]);
  assert.equal(loot.results[0].links[0].evidence[0].api, "Block.getLootTable");
  assert.ok(loot.results[0].links[1].evidence.some(e => e.conditions.length));
  const tags = ["path", "--from", "test:grains", "--from-kind", "tag", "--to", "test:grains", "--to-kind", "tag"];
  invalid(...tags);
  invalid(...tags, "--from-registry", "minecraft:item");
  const sameTag = call(...tags, "--from-registry", "minecraft:item", "--to-registry", "minecraft:item");
  assert.deepEqual(sameTag.results[0].nodes[0].ref, tagRef("test:grains"));
  invalid("path", "--from", "test:missing", "--to", "test:grain");
  invalid("path", "--from", "test:grain", "--to", "test:missing");
  invalid("path", "--from", "test:grain", "--to", "test:tool", "--name-view", "unknown");
  for (const [flag, value] of [["--max-depth", "33"], ["--max-paths", "0"], ["--max-paths", "51"],
    ["--max-nodes", "0"], ["--max-fanout", "0"], ["--time-ms", "60001"]])
    invalid(...route, flag, value);
});

const substitutes = (id, ...args) => call("substitutes", "--recipe", id, ...args);
check("substitutes expands sets per slot and preserves stack conditions and unknown predicates", () => {
  const { results, substitutes: info, coverage } = substitutes("test:predicates");
  const slots = info.evaluated_slots;
  const rows = slot => results.filter(r => r.slot === slot);
  assert.equal(info.explained, true);
  assert.equal(info.adapter, "vanilla@1");
  assert.deepEqual(slots.map(s => s.expression.kind),
    ["item", "tag", "alternatives", "intersection", "difference", "components", "opaque", "difference"]);
  assert.deepEqual(slots.map(s => rows(s.slot).map(r => r.candidate.id)), [
    ["demo:a"], ["demo:a", "demo:b"], ["demo:a", "demo:b", "demo:c"], ["demo:b"],
    ["demo:a"], ["demo:a", "demo:b"], [], ["demo:a", "demo:b"],
  ]);
  for (const s of slots) {
    assert.equal(s.candidate_count, rows(s.slot).length);
    assert.equal(s.candidate_count, s.verified_count + s.conditional_count + s.unresolved_count);
  }
  const [exact] = rows(0);
  assert.deepEqual([exact.recipe_id, exact.count, exact.unit, exact.resolved, exact.match_status],
    ["test:predicates", 2, "item", true, "verified"]);
  assert.deepEqual(rows(1)[0].via, [tagRef("test:ab")]);
  assert.deepEqual(rows(3)[0].via.map(t => t.id).sort(), ["test:ab", "test:bc"]);
  assert.deepEqual(rows(5).map(r => r.match_status), ["verified", "conditional_runtime_stack"]);
  assert.ok(rows(5)[1].conditions.length > 0);
  assert.equal(slots[5].verified_count, 1);
  assert.equal(slots[5].conditional_count, 1);
  assert.ok(["partial", "unknown"].includes(slots[6].evaluation_status));
  assert.deepEqual(slots[6].expression.expression, opaque);
  assert.ok(slots[6].opaque.length > 0);
  assert.ok(rows(7).every(r => r.match_status === "conditional" && r.conditions.length));
  assert.equal(coverage.status, "partial");
  assert.ok(coverage.gaps.length);
});

check("substitutes respects shaped slots, fluid quantities, unresolved IDs and recipe identity", () => {
  const grid = substitutes("demo:grid");
  assert.equal(grid.coverage.status, "ok");
  assert.deepEqual(grid.substitutes.evaluated_slots.map(s => s.candidate_count), [2, 0, 1, 0, 1, 0]);
  const blank = call("substitutes", "--id", "demo:grid", "--slot", "1");
  assert.deepEqual(blank.results, []);
  assert.deepEqual(blank.substitutes.evaluated_slots.map(s => [s.slot, s.evaluation_status]), [[1, "empty"]]);
  const filtered = substitutes("demo:grid", "--slot", "4");
  assert.deepEqual(filtered.results, grid.results.filter(r => r.slot === 4));
  for (const [recipe, slot, amount] of [["demo:complex", "2", 250], ["test:mix", "0", 500]]) {
    const fluid = substitutes(recipe, "--slot", slot);
    const [row] = fluid.results;
    assert.deepEqual(row.candidate, { kind: "fluid", id: "demo:water" });
    assert.deepEqual([row.count, row.unit], [amount, "mB"]);
    assert.equal(fluid.substitutes.adapter_version_status, "unverified_mod_version");
    if (recipe === "test:mix") assert.deepEqual(row.via, [{ kind: "tag", registry: "minecraft:fluid", id: "demo:water" }]);
  }
  const broken = substitutes("test:broken");
  assert.equal(broken.substitutes.evaluated_slots[0].candidate_count, 0);
  assert.equal(broken.substitutes.evaluated_slots[1].unresolved_count, 1);
  assert.equal(broken.results[0].resolved, false);
  assert.equal(broken.coverage.status, "partial");
  const unknown = substitutes("test:shortcut");
  assert.deepEqual(unknown.results, []);
  assert.equal(unknown.substitutes.explained, false);
  assert.equal(unknown.substitutes.adapter, null);
  assert.equal(unknown.substitutes.raw_expression.type, "test:unknown");
  assert.equal(unknown.coverage.status, "partial");
  assert.ok(unknown.coverage.gaps.length);
  invalid("substitutes");
  invalid("substitutes", "--recipe", "test:missing");
  for (const slot of ["-1", "1.5", "6"]) invalid("substitutes", "--id", "demo:grid", "--slot", slot);
});

check("substitutes pages a large tag under 64 KiB and exports all projected fields", () => {
  const args = ["substitutes", "--recipe", "test:large", "--limit", "500"];
  const first = call(...args);
  assert.ok(first.execution.limits.includes("bytes"));
  assert.ok(first.pagination.next_cursor);
  assert.equal(request(...args, "--slot", "0", "--cursor", first.pagination.next_cursor).error?.code, "CURSOR_MISMATCH");
  const ids = [];
  let page = first;
  for (;;) {
    assert.ok(Buffer.byteLength(JSON.stringify(page) + "\n") <= 65536);
    assert.equal(page.pagination.matched, largeMembers.length);
    assert.equal(page.summary.offset, ids.length);
    assert.ok(page.results.length > 0);
    ids.push(...page.results.map(r => r.candidate.id));
    assert.ok(ids.length <= largeMembers.length);
    if (!page.pagination.next_cursor) break;
    page = call(...args, "--cursor", page.pagination.next_cursor);
  }
  assert.deepEqual(ids, largeMembers);
  const file = path.join(directory, "members.json");
  const exported = substitutes("test:large", "--fields", "slot,candidate.id", "--limit", "1", "--export", file);
  assert.equal(exported.exported_count, largeMembers.length);
  const saved = JSON.parse(readFileSync(file));
  assert.equal(saved.summary.scope, "export");
  assert.equal(saved.snapshot.sha256, sha256);
  assert.deepEqual(saved.results, largeMembers.map(id => ({ slot: 0, "candidate.id": id })));
});

check("batch shares the index, preserves coverage per request and accepts numeric slot and path limits", () => {
  const input = path.join(directory, "batch.json");
  const queries = [
    { command: "audit", options: { checks: "duplicate_names", mod: "test" } },
    { command: "path", options: { from: "test:grain", to: "test:bread", "max-paths": 1 } },
    { command: "substitutes", options: { recipe: "test:shortcut" } },
    { command: "substitutes", options: { recipe: "test:mill", slot: 0 } },
    { command: "audit", options: { checks: "duplicate_names", mod: "test" } },
  ];
  writeFileSync(input, JSON.stringify(queries));
  const batch = call("batch", "--input", input, "--lang", "zh_cn", "--name-view", "default");
  assert.equal(batch.results.length, queries.length);
  assert.ok(batch.results.every(r => r.snapshot.sha256 === sha256));
  const [names, paths, unsupported, mill, repeatedNames] = batch.results;
  assert.equal(names.audit.total_findings, 0);
  assert.equal(names.coverage.status, "ok");
  assert.deepEqual(repeatedNames.coverage, names.coverage);
  assert.equal(paths.results.length, 1);
  assert.deepEqual(paths.execution.limits, ["paths"]);
  assert.equal(paths.results[0].nodes[0].display_name.view, "default");
  assert.equal(batch.execution.truncated, true);
  assert.deepEqual(batch.execution.stops, [{ request: 1, reason: "request_truncated" }]);
  assert.equal(unsupported.coverage.status, "partial");
  assert.equal(mill.coverage.status, "ok");
  assert.equal(mill.coverage.unexplained, 0);
  assert.deepEqual(mill.results.map(r => [r.slot, r.display_name.text]), [[0, "谷物"], [0, "杂粮"]]);
  for (const [index, key] of [[1, "max-paths"], [3, "slot"]]) {
    const { command, options } = queries[index];
    writeFileSync(input, JSON.stringify([queries[0], { command, options: { ...options, [key]: false } }]));
    const message = invalid("batch", "--input", input);
    assert.ok(message.includes("Batch request 2") && message.includes("options." + key));
  }
});

const report = { status: "passed", checks, snapshot, sha256 };
writeFileSync(path.join(directory, "report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report));
