import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { runLoggedQuery } = require("../tools/packages/snapshot/dist/journal.js");
const [captureFile, semanticConfig, outputDirectory, suite = "development"] = process.argv.slice(2);
const capture = JSON.parse(readFileSync(captureFile));
const output = path.resolve(outputDirectory);
mkdirSync(output, { recursive: true });
// Fixed task targets, not a claim that all relevant items in the pack have been labelled.
const suites = { confirmation: [
  { text: "red powder used to build circuits", targets: ["minecraft:redstone"] },
  { text: "装着橙红色熔融岩石的桶", targets: ["minecraft:lava_bucket"] },
  { text: "a bottle containing sweet honey", targets: ["minecraft:honey_bottle"] },
  { text: "用来点火的燧石与铁工具", targets: ["minecraft:flint_and_steel"] },
  { text: "剪羊毛或者剪下树叶的工具", targets: ["minecraft:shears"] },
  { text: "made by smelting a raw chunk of copper", targets: ["minecraft:copper_ingot"] },
], holdout: [
  { text: "用于制造爆炸物的黑色粉末", targets: ["minecraft:gunpowder"] },
  { text: "made from sugar cane and used to write books", targets: ["minecraft:paper"] },
  { text: "透明的建筑材料，用沙子烧出来", targets: ["minecraft:glass"] },
  { text: "a shovel for digging dirt", targets: ["minecraft:iron_shovel", "minecraft:diamond_shovel"] },
  { text: "橙色、能种植也能吃的根茎", targets: ["minecraft:carrot"] },
  { text: "a gem used to make powerful blue tools", targets: ["minecraft:diamond"] },
  { text: "用铜制成的金属片", targets: ["create:copper_sheet"] },
  { text: "用于传递机械动力的齿轮", targets: ["create:cogwheel", "create:large_cogwheel"] },
], development: [
  { text: "面包烘焙所用的谷物粉末", targets: ["create:wheat_flour"] },
  { text: "可以制成面包的生面坯", targets: ["create:dough"] },
  { text: "burnable black mineral for a furnace", targets: ["minecraft:coal", "minecraft:charcoal"] },
  { text: "a bucket filled with water", targets: ["minecraft:water_bucket"] },
  { text: "甜味结晶，烘焙时用作原料", targets: ["minecraft:sugar"] },
  { text: "golden metal ingot", targets: ["minecraft:gold_ingot"] },
  { text: "由铜和锌制成的合金锭", targets: ["create:brass_ingot"] },
  { text: "精炼铁锭", targets: ["minecraft:iron_ingot"] },
  { text: "Iron Ingot", targets: ["minecraft:iron_ingot"] },
  { text: "拿来养鸡和种小麦的种子", targets: ["minecraft:wheat_seeds"] },
  { text: "a tool for breaking stone blocks", targets: ["minecraft:iron_pickaxe", "minecraft:diamond_pickaxe", "minecraft:stone_pickaxe"] },
  { text: "乳白色的饮用液体容器", targets: ["minecraft:milk_bucket"] },
] };
assert.ok(suite === "all" || suites[suite] || suite.endsWith('.json'), "Unknown evaluation suite");
const cases = suite.endsWith('.json') ? JSON.parse(readFileSync(suite, 'utf8')) : Object.entries(suites).filter(([name]) => suite === "all" || name === suite)
  .flatMap(([group, entries]) => entries.map(c => ({ ...c, group })));
assert.ok(Array.isArray(cases) && cases.length && cases.every(c => typeof c.text === 'string' && typeof c.group === 'string' && Array.isArray(c.targets) && c.targets.length && c.targets.every(t => typeof t === 'string')));
writeFileSync(path.join(output, "cases.json"), JSON.stringify(cases, null, 2));
const requests = cases.flatMap(c => ["lexical", "hybrid"].map(retrieval => ({ command: "similar", options: { text: c.text, retrieval, limit: 10, bytes: 100000 } })));
const requestFile = path.join(output, "requests.json");
writeFileSync(requestFile, JSON.stringify(requests, null, 2));
const started = performance.now();
const response = runLoggedQuery(["batch", "--snapshot", capture.snapshot, "--semantic-config", path.resolve(semanticConfig),
  "--cache-dir", path.resolve(path.dirname(captureFile), "real-model-cache"), "--journal", path.join(output, "queries"),
  "--input", requestFile, "--export", path.join(output, "responses.json")]);
assert.equal(response.error, undefined, JSON.stringify(response.error));
const result = JSON.parse(readFileSync(path.join(output, "responses.json")));
const metrics = cases.map((c, index) => {
  const modes = {};
  for (const [offset, mode] of ["lexical", "hybrid"].entries()) {
    const item = result.results[index * 2 + offset];
    assert.ok(item.results.length <= 10);
    const ids = item.results.map(r => r.ref.id);
    const recalled = c.targets.filter(id => ids.includes(id));
    const firstTarget = ids.findIndex(id => c.targets.includes(id));
    modes[mode] = { ids, recalled, recall_at_10: recalled.length / c.targets.length,
      reciprocal_rank_at_10: firstTarget < 0 ? 0 : 1 / (firstTarget + 1), target_hit_at_1: firstTarget === 0 ? 1 : 0,
      candidate_pool_truncated: item.discovery.candidate_pool_truncated };
  }
  return { ...c, ...modes };
});
const average = (mode, field = "recall_at_10", rows = metrics) => rows.reduce((n, c) => n + c[mode][field], 0) / rows.length;
const groups = Object.fromEntries([...new Set(cases.map(c => c.group))].map(group => {
  const rows = metrics.filter(c => c.group === group);
  const lexical = average("lexical", "recall_at_10", rows), hybrid = average("hybrid", "recall_at_10", rows);
  return [group, { tasks: rows.length, lexical, hybrid, passed: hybrid >= 0.8 && hybrid >= lexical }];
}));
const report = { status: Object.values(groups).every(g => g.passed) ? "passed" : "failed", groups,
  snapshot: result.snapshot, model: result.results[1].discovery.model, discovery: result.results[1].discovery, metrics,
  mean_target_recall_at_10: { lexical: average("lexical"), hybrid: average("hybrid") },
  mean_target_mrr_at_10: { lexical: average("lexical", "reciprocal_rank_at_10"), hybrid: average("hybrid", "reciprocal_rank_at_10") },
  target_hit_at_1: { lexical: average("lexical", "target_hit_at_1"), hybrid: average("hybrid", "target_hit_at_1") },
  elapsed_ms: performance.now() - started, agent_calls: 1, query_tasks: requests.length,
  suite, scope: `${cases.length} fixed tasks; explicitly named target recall, not exhaustive relevance or precision labels` };
writeFileSync(path.join(output, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ status: report.status, mean_target_recall_at_10: report.mean_target_recall_at_10, elapsed_ms: report.elapsed_ms }));
if (report.status !== "passed") process.exitCode = 1;
