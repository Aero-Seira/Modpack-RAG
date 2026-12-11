import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { runQuery } = require("../tools/packages/snapshot/dist/query.js");
const root = path.resolve(process.argv[2]);
const results = [];
for (const mode of ["server", "client"]) {
  const capture = JSON.parse(
    readFileSync(path.join(root, mode, "capture-report.json")),
  );
  assert.equal(capture.status, "passed");
  const snapshot = path.resolve(capture.snapshot);
  const db = new DatabaseSync(snapshot, { readOnly: true });
  const observation = (id, pointer) =>
    JSON.parse(
      db
        .prepare(
          "SELECT value_json FROM observations WHERE kind=? AND object_id=? AND pointer=?",
        )
        .get("item", id, pointer).value_json,
    );
  assert.equal(
    observation("minecraft:diamond", "/fuel")["minecraft:smelting"],
    1234,
  );
  assert.equal(
    observation("minecraft:milk_bucket", "/crafting_remainder").id,
    "minecraft:bucket",
  );
  const expr = (id) =>
    JSON.parse(
      db
        .prepare(
          "SELECT body FROM expressions WHERE kind='data_map' AND object_id=? AND representation='runtime_codec'",
        )
        .get(id).body,
    );
  assert.equal(
    expr("neoforge:minecraft/item/furnace_fuels")["minecraft:diamond"]
      .burn_time,
    1234,
  );
  assert.equal(
    expr("neoforge:minecraft/item/compostables")["minecraft:diamond"].chance,
    0.7,
  );
  const sources = db
    .prepare(
      "SELECT pack_id,details_json FROM sources WHERE source_id LIKE 'tag:minecraft:item:md_review:materials:%' ORDER BY source_id",
    )
    .all();
  assert.deepEqual(
    sources.map((s) => s.pack_id),
    ["file/review-base", "file/review-overlay"],
  );
  assert.deepEqual(
    sources.map((s) => JSON.parse(s.details_json).stack_index),
    [0, 1],
  );
  assert.deepEqual(
    db
      .prepare(
        "SELECT member_id FROM tag_members WHERE registry='minecraft:item' AND tag_id='md_review:materials' ORDER BY member_id",
      )
      .all()
      .map((r) => r.member_id),
    ["minecraft:cobblestone", "minecraft:stone"],
  );
  const version = db
    .prepare("SELECT value FROM manifest WHERE key='exporter_version'")
    .get().value;
  assert.equal(version, "1.1.0");
  const timing = JSON.parse(
    readFileSync(path.join(path.dirname(snapshot), "timings.json")),
  );
  assert.equal(timing.exporter_version, version);
  const maps = db
    .prepare(
      "SELECT count(*) AS n,sum(status<>'ok') AS failures FROM objects WHERE kind='data_map'",
    )
    .get();
  assert.equal(maps.failures, 0);
  db.close();
  const command =
    mode === "client"
      ? ["find", "--kind", "item", "--text", "铁锭"]
      : ["find", "--kind", "data_map"];
  const query = runQuery(["--snapshot", snapshot, ...command]);
  assert.equal(query.error, undefined);
  if (mode === "client") {
    assert.ok(query.results.some((r) => r.id === "minecraft:iron_ingot"));
    assert.ok(query.snapshot.supplement_sha256);
  }
  const row = {
    mode,
    snapshot,
    snapshot_identity: query.snapshot,
    maps: maps.n,
    checks: [
      "final data maps including datapack changes",
      "effective default-stack fuel",
      "full crafting remainder",
      "ordered tag resource stack and final members",
      "single source exporter version",
      ...(mode === "client"
        ? ["automatic client supplement", "Chinese name lookup"]
        : []),
    ],
  };
  results.push(row);
}
const report = { status: "passed", captures: results };
writeFileSync(
  path.join(root, "capture-validation.json"),
  JSON.stringify(report, null, 2),
);
console.log(JSON.stringify(report));
