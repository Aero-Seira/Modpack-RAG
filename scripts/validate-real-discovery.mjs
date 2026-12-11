import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { runLoggedQuery } = require("../tools/packages/snapshot/dist/journal.js");
const [captureFile, directory] = process.argv.slice(2);
const capture = JSON.parse(readFileSync(captureFile));
const root = path.resolve(directory); mkdirSync(root, { recursive: true });
const requests = [
  { command: "similar", options: { id: "minecraft:oak_planks", retrieval: "structural", limit: 30, bytes: 1000000 } },
  { command: "compare", options: { id: "minecraft:oak_planks,minecraft:birch_planks", detail: "full", fields: "pairwise", bytes: 10000000 } },
  { command: "tree", options: { id: "create:brass_ingot", direction: "upstream", "max-depth": 2, "max-nodes": 200, limit: 200, bytes: 1000000 } },
  { command: "duplicates", options: { mod: "create", "max-pairs": 10000, limit: 10000, bytes: 10000000, fields: "refs,reasons,classification,score" } },
  { command: "show", options: { kind: "recipe", id: "create:mixing/brass_ingot", bytes: 1000000 } },
];
writeFileSync(path.join(root, "requests.json"), JSON.stringify(requests, null, 2));
const started = performance.now();
const response = runLoggedQuery(["batch", "--snapshot", capture.snapshot,
  "--cache-dir", path.resolve(path.dirname(captureFile), "real-model-cache"), "--journal", path.join(root, "queries"),
  "--input", path.join(root, "requests.json"), "--export", path.join(root, "responses.json")]);
assert.equal(response.error, undefined, JSON.stringify(response.error));
const full = JSON.parse(readFileSync(path.join(root, "responses.json")));
const [similar, compare, tree, duplicates, recipe] = full.results;
assert.ok(similar.results.some(r => r.ref.id === "minecraft:birch_planks" && r.comparison.shared_slot_count > 0));
const pair = compare.results[0].pairwise[0];
assert.ok(pair.shared_slots.length > 0);
for (const slot of pair.shared_slots) {
  assert.equal(slot.acceptance, "interpreted_ingredient");
  assert.ok(slot.evidence.every(side => side.every(e => e.slot === slot.slot && e.role === "input")));
}
const rule = tree.results.find(r => r.ref.id === "create:mixing/brass_ingot" && r.ref.kind === "recipe");
assert.ok(rule); assert.equal(rule.rule.input_combination, "all_slots");
for (const id of ["minecraft:copper_ingot", "create:zinc_ingot"])
  assert.ok(rule.links.some(l => l.to.id === id));
const codec = JSON.parse(recipe.results[0].expressions.find(e => e.representation === "runtime_codec").body);
assert.deepEqual(codec.ingredients, [{ tag: "c:ingots/copper" }, { tag: "c:ingots/zinc" }]);
assert.equal(codec.heat_requirement, "heated");
assert.deepEqual(codec.results, [{ id: "create:brass_ingot", count: 2 }]);
for (const link of rule.links) for (const evidence of link.evidence)
  assert.ok(evidence.via.some(ref => ["c:ingots/copper", "c:ingots/zinc"].includes(ref.id)));
assert.equal(duplicates.discovery.candidate_pool_truncated, false);
assert.ok(duplicates.results.length > 0);
assert.ok(duplicates.results.every(r => r.reasons.length && r.classification === "review_pair"));
assert.equal(new Set(full.results.map(r => r.snapshot.sha256)).size, 1);
const report = { status: "passed", snapshot: full.snapshot, elapsed_ms: performance.now() - started,
  agent_calls: 1, query_tasks: requests.length, shared_plank_slots: pair.shared_slots.length,
  tree: tree.graph, duplicate_pairs: duplicates.pagination.matched,
  checks: ["shared slots with evidence", "upstream copper/zinc and full input expression", "raw codec cross-check",
    "duplicate reasons and bounded candidate count", "single snapshot batch"] };
writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
