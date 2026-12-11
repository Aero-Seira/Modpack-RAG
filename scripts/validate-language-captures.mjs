import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { runLoggedQuery } = require("../tools/packages/snapshot/dist/journal.js");
const root = path.resolve(process.argv[2]);
const captures = {};
for (const name of ["high", "swapped", "filter", "restored"]) {
  const report = JSON.parse(readFileSync(path.join(root, `capture-${name}.json`)));
  assert.equal(report.status, "passed");
  const supplement = JSON.parse(readFileSync(path.join(path.dirname(report.snapshot), "supplement.json")));
  assert.equal(supplement.snapshot_sha256, report.publication.sha256);
  assert.equal(supplement.version, 2);
  const db = new DatabaseSync(report.snapshot, { readOnly: true });
  const manifest = Object.fromEntries(db.prepare("SELECT key,value FROM manifest").all().map(r => [r.key, r.value]));
  db.close();
  captures[name] = { report, supplement, manifest };
}
const entry = (capture, view, lang, key) => captures[capture].supplement.translations[view][lang][key];
const iron = "item.minecraft.iron_ingot", gold = "item.minecraft.gold_ingot";
for (const name of Object.keys(captures)) {
  assert.equal(entry(name, "default", "zh_cn", iron).text, "铁锭");
  assert.equal(entry(name, "default", "en_us", iron).text, "Iron Ingot");
  assert.equal(captures[name].manifest.minecraft_version, "1.21.1");
  assert.equal(captures[name].manifest.neoforge_version, "21.1.233");
}
assert.equal(entry("high", "effective", "zh_cn", iron).text, "精炼铁锭");
assert.equal(entry("high", "effective", "en_us", iron).text, "Refined Iron Sample");
assert.equal(entry("swapped", "effective", "zh_cn", iron).text, "粗铁条");
assert.equal(entry("filter", "effective", "zh_cn", gold).text, "Fallback Gold");
assert.equal(entry("filter", "effective", "zh_cn", gold).language, "en_us");
assert.equal(entry("filter", "effective", "zh_cn", gold).fallback, true);
assert.equal(entry("filter", "default", "zh_cn", gold).text, "金锭");
assert.equal(entry("restored", "effective", "zh_cn", iron).text, "铁锭");
assert.equal(captures.restored.manifest.exporter_version, "1.2.0");
const high = captures.high.supplement;
assert.equal(high.resources[entry("high", "effective", "zh_cn", iron).source.resource].pack, "file/md-lang-high");
assert.notEqual(high.context.resource_body_sha256, captures.restored.supplement.context.resource_body_sha256);
const queries = [];
for (const text of ["铁锭", "精炼铁锭", "Iron Ingot", "Refined Iron Sample"]) {
  const result = runLoggedQuery(["find", "--snapshot", captures.high.report.snapshot, "--kind", "item", "--text", text,
    "--journal", path.join(root, "language-queries")]);
  assert.equal(result.error, undefined);
  assert.ok(result.results.some(r => r.id === "minecraft:iron_ingot"));
  queries.push({ text, ids: result.results.map(r => r.id), snapshot: result.snapshot });
}
const report = { status: "passed", scenarios: Object.keys(captures), queries,
  captures: Object.fromEntries(Object.entries(captures).map(([name, c]) => [name, {
    snapshot: c.report.publication, manifest: c.manifest, context: c.supplement.context,
  }])) };
writeFileSync(path.join(root, "capture-validation.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ status: report.status, scenarios: report.scenarios, queries: queries.length }));
