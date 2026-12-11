import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { cpSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fixture } from "./fixtures.mjs";
import { embeddingFixture, rerankerFixture } from "./semantic-fixtures.mjs";

const require = createRequire(import.meta.url);
const { runQuery } = require("../tools/packages/snapshot/dist/query.js");
const { validateVector } = require("../tools/packages/snapshot/dist/semantic.js");
const directory = path.resolve(process.argv[2]);
mkdirSync(directory, { recursive: true });
const snapshot = fixture(path.join(directory, "snapshot"));
const db = new DatabaseSync(snapshot);
const object = db.prepare("INSERT INTO objects VALUES (?,?,?,?,?,?)");
const expression = db.prepare("INSERT INTO expressions VALUES (?,?,?,?,?,?,?,?)");
const names = {
  flour: ["小麦粉", "Wheat Flour"], flour_alt: ["面粉", "Ground Grain"],
  chalk: ["小麦粉", "Chalk Powder"], bread: ["面包", "Bread"],
  dough: ["面团", "Dough"], toast: ["烤面包", "Toast"],
  rye: ["黑麦粉", "Rye Flour"], tool: ["研磨工具", "Grinding Tool"],
};
for (const [id] of Object.entries(names)) {
  object.run("item", "test:" + id, "test", "item.test." + id, "ok", "{}");
  if (!["chalk", "tool"].includes(id)) db.prepare("INSERT INTO observations VALUES (?,?,?,?,?,?)").run(
    "item", "test:" + id, "/default_components", "fixture", "ok", JSON.stringify({ "minecraft:food": { nutrition: id.includes("flour") ? 1 : 5, saturation: 0.6 } }));
}
for (const id of ["chalk", "tool"]) db.prepare("INSERT INTO observations VALUES (?,?,?,?,?,?)").run(
  "item", "test:" + id, "/default_components", "fixture", "ok", JSON.stringify({
    "minecraft:max_stack_size": 64, "minecraft:rarity": "common", "minecraft:repair_cost": 0,
    "minecraft:lore": [], "minecraft:enchantments": { levels: {} }, "minecraft:attribute_modifiers": { modifiers: [] },
  }));
db.prepare("INSERT INTO tags VALUES (?,?,?,?)").run("minecraft:item", "test:flours", "ok", 1);
for (const id of ["flour", "flour_alt", "rye"]) db.prepare("INSERT INTO tag_members VALUES (?,?,?)").run("minecraft:item", "test:flours", "test:" + id);
function recipe(id, ingredients, result) {
  const rid = "test:" + id;
  object.run("recipe", rid, "test", null, "ok", "{}");
  db.prepare("INSERT INTO recipes VALUES (?,?,?,?,?,?,?)").run(rid, "minecraft:crafting", "minecraft:crafting_shapeless", "ok", null, null, null);
  expression.run("recipe", rid, "runtime_codec", "", "fixture", "ok", JSON.stringify({ type: "minecraft:crafting_shapeless", ingredients, result: { id: "test:" + result, count: 1 } }), null);
}
recipe("dough", [{ tag: "test:flours" }, { item: "test:tool" }], "dough");
recipe("bread", [{ item: "test:dough" }], "bread");
recipe("direct_bread", [{ tag: "test:flours" }], "bread");
recipe("toast", [{ item: "test:bread" }], "toast");
recipe("crumbs", [{ item: "test:toast" }], "flour");
recipe("conditional", [{ type: "neoforge:components", items: ["test:flour", "test:chalk"], components: { "minecraft:damage": 1 } }], "dough");
for (const kind of ["item", "recipe"]) {
  const n = db.prepare("SELECT count(*) n FROM objects WHERE kind=?").get(kind).n;
  db.prepare("UPDATE capabilities SET attempted=?,retained=? WHERE domain=?").run(n, n, kind);
}
db.close();
const sha256 = createHash("sha256").update(readFileSync(snapshot)).digest("hex");
const pubFile = path.join(path.dirname(snapshot), "publication.json");
const pub = JSON.parse(readFileSync(pubFile)); pub.sha256 = sha256; writeFileSync(pubFile, JSON.stringify(pub));
const supplement = { format: "modpack-rag.supplement", version: 2, snapshot_sha256: sha256,
  context: { language: "zh_cn", resource_body_sha256: "fixture-v2" }, translations: { default: { zh_cn: {}, en_us: {} }, effective: { zh_cn: {}, en_us: {} } } };
for (const [id, [zh, en]] of Object.entries(names)) for (const view of ["default", "effective"]) {
  for (const [language, text] of [["zh_cn", zh], ["en_us", en]]) supplement.translations[view][language]["item.test." + id] =
    { text: view === "effective" && id === "flour" && language === "zh_cn" ? "烘焙白粉" : text, language, fallback: false,
      source: { pack: view === "default" ? "mod/test" : "file/test" } };
}
writeFileSync(path.join(path.dirname(snapshot), "supplement.json"), JSON.stringify(supplement));
const cache = path.join(directory, "cache");
const call = (command, ...args) => {
  const result = runQuery([command, "--snapshot", snapshot, "--cache-dir", cache, "--bytes", "1000000", ...args]);
  assert.equal(result.error, undefined, JSON.stringify(result.error));
  return result;
};
const checks = [];
function check(name, fn) { fn(); checks.push(name); }
check("default/effective aliases retain identity and provenance", () => {
  const a = call("find", "--kind", "item", "--text", "烘焙白粉");
  assert.deepEqual(a.results.map(r => r.id), ["test:flour"]);
  assert.equal(a.results[0].match.names[0].view, "effective");
  const b = call("find", "--kind", "item", "--text", "小麦粉");
  assert.deepEqual(b.results.map(r => r.id), ["test:chalk", "test:flour"]);
  assert.equal(call("show", "--kind", "item", "--id", "test:flour", "--name-view", "default").results[0].display_name.text, "小麦粉");
});
check("same-slot alternatives beat same-name and different-slot co-occurrence", () => {
  const rows = call("similar", "--id", "test:flour", "--retrieval", "structural").results;
  assert.ok(["test:flour_alt", "test:rye"].includes(rows[0].ref.id));
  assert.ok(!rows.some(r => r.ref.id === "test:chalk"));
  const pair = call("compare", "--id", "test:flour,test:tool", "--detail", "full").results[0].pairwise[0];
  assert.ok(pair.shared_recipes.some(r => r.id === "test:dough"));
  assert.equal(pair.shared_slots.length, 0);
});
check("component predicates remain conditional rather than interchangeable", () => {
  const pair = call("compare", "--id", "test:flour,test:chalk", "--detail", "full").results[0].pairwise[0];
  assert.equal(pair.shared_slots.length, 0);
  assert.ok(pair.conditional_shared_slots.some(s => s.recipe.id === "test:conditional"));
});
check("duplicate buckets retain precise reasons and exclude empty/common defaults", () => {
  const rows = call("duplicates", "--mod", "test").results;
  assert.ok(rows.some(r => r.refs.some(v => v.id === "test:flour") && r.refs.some(v => v.id === "test:flour_alt")));
  assert.ok(!rows.some(r => r.refs.some(v => v.id === "test:chalk")));
  assert.equal(call("duplicates", "--mod", "demo").results.some(r => r.reasons.includes("matching_default_components")), false);
  const bounded = call("duplicates", "--mod", "test", "--max-pairs", "1");
  assert.ok(bounded.execution.truncated);
  assert.ok(bounded.results[0].reasons.includes("shared_input_slots"));
});
check("tree preserves both merging paths, required slots, alternatives and cycles", () => {
  const result = call("tree", "--id", "test:flour", "--direction", "downstream", "--max-depth", "10");
  const rows = result.results;
  assert.equal(rows.filter(r => r.ref.id === "test:bread" && r.ref.kind === "item").length, 1);
  assert.equal(rows.flatMap(r => r.links).filter(l => l.to.kind === "item" && l.to.id === "test:bread").length, 2);
  assert.ok(rows.some(r => r.cycle_group));
  const rule = rows.find(r => r.ref.kind === "recipe" && r.ref.id === "test:dough").rule;
  assert.equal(rule.inputs.length, 2); assert.equal(rule.input_combination, "all_slots");
  const upstream = call("tree", "--id", "test:bread", "--max-depth", "4");
  assert.ok(upstream.results.some(r => r.ref.id === "test:tool"));
  for (const [flag, value, reason] of [["max-depth", "0", "depth"], ["max-nodes", "1", "nodes"], ["max-fanout", "1", "fanout"], ["time-ms", "0", "time"]])
    assert.ok(call("tree", "--id", "test:flour", "--direction", "downstream", "--" + flag, value).execution.limits.includes(reason));
});
check("stable pagination and snapshot/name identity binding", () => {
  const a = call("similar", "--id", "test:flour", "--retrieval", "lexical", "--limit", "1");
  assert.ok(a.pagination.next_cursor);
  const b = call("similar", "--id", "test:flour", "--retrieval", "lexical", "--limit", "1", "--cursor", a.pagination.next_cursor);
  assert.notEqual(a.results[0].ref.id, b.results[0].ref.id);
  assert.equal(runQuery(["similar", "--snapshot", snapshot, "--id", "test:rye", "--retrieval", "lexical", "--cursor", a.pagination.next_cursor]).error.code, "CURSOR_MISMATCH");
});
check("loot trees retain block bindings and condition evidence", () => {
  const upstream = call("tree", "--id", "demo:iron_ingot", "--max-depth", "3");
  assert.ok(upstream.results.some(r => r.ref.kind === "block" && r.ref.id === "demo:unobtainable"));
  const downstream = call("tree", "--kind", "block", "--id", "demo:unobtainable", "--direction", "downstream", "--max-depth", "3");
  assert.ok(downstream.results.some(r => r.ref.id === "demo:iron_ingot"));
  assert.ok(downstream.results.flatMap(r => r.links).flatMap(l => l.evidence).some(e => e.conditions.length));
});
check("vector validation rejects wrong dimensions, non-finite and zero values", () => {
  for (const vector of [[0, 0], [1], [NaN, 1], [Infinity, 2]]) assert.throws(() => validateVector(vector, 2));
  assert.deepEqual(validateVector([3, 4], 2), [0.6, 0.8]);
});
check("clean installation uses local auto recall and requires configuration for hybrid", () => {
  const install = path.join(directory, "clean/tools/packages/snapshot/dist");
  cpSync(path.dirname(require.resolve("../tools/packages/snapshot/dist/query.js")), install, { recursive: true });
  const localQuery = require(path.join(install, "query.js")).runQuery;
  const args = ["similar", "--workspace", directory, "--snapshot", snapshot, "--cache-dir", cache];
  const vars = ["MODPACK_RAG_SEMANTIC_CONFIG", "MODPACK_DATA_SEMANTIC_CONFIG"];
  const saved = vars.map(key => process.env[key]);
  try {
    vars.forEach(key => delete process.env[key]);
    const result = localQuery([...args, "--text", "Wheat Flour"]);
    assert.equal(result.results[0].ref.id, "test:flour");
    assert.equal(result.discovery.retrieval_requested, "auto");
    assert.equal(result.discovery.retrieval_used, "lexical");
    assert.equal(result.discovery.semantic_fallback, true);
    assert.equal(result.coverage.semantic_fallback, true);
    assert.match(result.coverage.setup_hint, /setup-api/);
    assert.deepEqual(localQuery([...args, "--id", "test:flour"]).discovery.channels, ["lexical", "structure"]);
    assert.equal(localQuery([...args, "--text", "grain", "--retrieval", "hybrid"]).error.code, "SEMANTIC_UNAVAILABLE");
  } finally {
    vars.forEach((key,i) => { if (saved[i] !== undefined) process.env[key] = saved[i]; });
  }
});
check("explicit hybrid retrieval reports missing configuration", () => {
  assert.equal(runQuery(["similar", "--snapshot", snapshot, "--id", "test:flour", "--retrieval", "hybrid", "--semantic-config", path.join(directory, "missing.json")]).error.code, "SEMANTIC_UNAVAILABLE");
});
check("synthetic provider: cache, model identity, corruption recovery, pagination and batch", () => {
  const settings = embeddingFixture(directory);
  const worker = settings.command[1];
  const config = path.join(directory, "semantic.json");
  writeFileSync(config, JSON.stringify(settings));
  const first = call("semantic-index", "--mod", "test", "--semantic-config", config);
  assert.ok(first.results[0].generated > 0);
  assert.equal(call("semantic-index", "--mod", "test", "--semantic-config", config).results[0].generated, 0);
  const fusion = call("similar", "--text", "grain", "--mod", "test", "--semantic-config", config);
  assert.equal(fusion.discovery.rerank_status, "not_configured");
  assert.equal(fusion.results[0].score_kind, "reciprocal_rank_fusion");
  assert.ok(fusion.discovery.channels.includes("vector"));
  const page = call("similar", "--id", "test:flour", "--mod", "test", "--semantic-config", config, "--limit", "1");
  const repeat = call("similar", "--id", "test:flour", "--mod", "test", "--semantic-config", config, "--limit", "1");
  assert.equal(page.result_identity, repeat.result_identity);
  const second = call("similar", "--id", "test:flour", "--mod", "test", "--semantic-config", config, "--limit", "1", "--cursor", page.pagination.next_cursor);
  assert.notEqual(page.results[0].ref.id, second.results[0].ref.id);
  const vectors = new DatabaseSync(path.join(cache, "vectors.sqlite"));
  vectors.exec("UPDATE api_vectors SET body='corrupted'"); vectors.close();
  assert.ok(call("semantic-index", "--mod", "test", "--semantic-config", config).results[0].generated > 0);
  const requests = path.join(directory, "batch.json");
  writeFileSync(requests, JSON.stringify([{ command: "similar", options: { id: "test:flour", mod: "test", limit: 2, "candidate-limit": 5 } },
    { command: "tree", options: { id: "test:bread", "max-depth": 2 } }]));
  const batch = call("batch", "--input", requests, "--semantic-config", config);
  assert.equal(batch.results[0].discovery.model.id, settings.model_id);
  assert.ok(batch.results[1].graph);
  const workspace = path.join(directory, "pack workspace");
  call("use", "--workspace", workspace);
  writeFileSync(path.join(workspace, ".modpack-rag/semantic.json"), JSON.stringify(settings));
  const automatic = runQuery(["batch", "--workspace", workspace, "--input", requests, "--name-view", "default"]);
  assert.equal(automatic.error, undefined, JSON.stringify(automatic.error));
  assert.equal(automatic.results[0].discovery.model.id, settings.model_id);
  assert.equal(automatic.results[0].results[0].display_name.view, "default");
  settings.reranker = rerankerFixture(directory);
  const reranker = settings.reranker.command[1];
  writeFileSync(config, JSON.stringify(settings));
  assert.equal(call("semantic-index", "--mod", "test", "--semantic-config", config).results[0].generated, 0);
  const reranked = call("similar", "--text", "grain", "--mod", "test", "--semantic-config", config);
  assert.equal(reranked.results[0].ref.id, "test:flour_alt");
  assert.equal(reranked.results[0].score_kind, "api_relevance");
  const exact = call("similar", "--text", "烘焙白粉", "--mod", "test", "--semantic-config", config);
  assert.equal(exact.results[0].ref.id, "test:flour");
  assert.equal(exact.results[0].exact_name_match, true);
  settings.reranker.identity_weight = 0;
  writeFileSync(config, JSON.stringify(settings));
  const contextual = call("similar", "--text", "grain", "--mod", "test", "--semantic-config", config);
  assert.equal(contextual.discovery.reranker.weights.identity, 0);
  assert.equal(contextual.results[0].rerank_components.identity, null);
  settings.reranker.identity_weight = 0;
  writeFileSync(config, JSON.stringify(settings));
  const rerankedRepeat = call("similar", "--text", "grain", "--mod", "test", "--semantic-config", config);
  assert.equal(reranked.result_identity, rerankedRepeat.result_identity);
  const scoreDb = new DatabaseSync(path.join(cache, "vectors.sqlite"));
  scoreDb.exec("UPDATE rerank_batches SET body='broken'"); scoreDb.close();
  assert.equal(call("similar", "--text", "grain", "--mod", "test", "--semantic-config", config).results[0].ref.id, "test:flour_alt");
  writeFileSync(reranker, `process.stdout.write(JSON.stringify({model_id:'wrong',revision:'wrong',scores:[]}));`);
  assert.equal(runQuery(["similar", "--snapshot", snapshot, "--cache-dir", cache, "--text", "grain", "--mod", "test", "--semantic-config", config]).error.code, "SEMANTIC_INVALID_SCORE");
  writeFileSync(reranker, `setTimeout(()=>{},5000);`);
  settings.reranker.timeout_ms = 200;
  writeFileSync(config, JSON.stringify(settings));
  assert.equal(runQuery(["similar", "--snapshot", snapshot, "--cache-dir", cache, "--text", "grain", "--mod", "test", "--semantic-config", config]).error.code, "SEMANTIC_UNAVAILABLE");
  delete settings.reranker;
  settings.revision = "fixture-2"; writeFileSync(config, JSON.stringify(settings));
  assert.ok(call("semantic-index", "--mod", "test", "--semantic-config", config).results[0].generated > 0);
  writeFileSync(worker, `process.stdout.write(JSON.stringify({model_id:'wrong',revision:'wrong',vectors:[]}));`);
  const broken = runQuery(["similar", "--snapshot", snapshot, "--cache-dir", cache, "--id", "test:flour", "--semantic-config", config]);
  assert.equal(broken.error.code, "SEMANTIC_INVALID_VECTOR");
  settings.timeout_ms = 0; writeFileSync(config, JSON.stringify(settings));
  assert.equal(runQuery(["semantic-index", "--snapshot", snapshot, "--semantic-config", config]).error.code, "INVALID_ARGUMENT");
});
writeFileSync(path.join(directory, "report.json"), JSON.stringify({ status: "passed", checks, snapshot, sha256 }, null, 2));
console.log(JSON.stringify({ status: "passed", checks, snapshot, sha256 }));
