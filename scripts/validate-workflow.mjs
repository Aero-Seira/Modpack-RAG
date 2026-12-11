import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { fixture } from "./fixtures.mjs";
import { root } from "./check-environment.mjs";

const require = createRequire(import.meta.url);
const { runQuery } = require("../tools/packages/snapshot/dist/query.js");
const directory = path.resolve(
  process.argv[2] ??
    path.join(root, ".local/validation/workflow-" + Date.now()),
);
mkdirSync(directory, { recursive: true });
const snapshot = fixture(path.join(directory, "A"));
const after = fixture(path.join(directory, "B"), "B");
const db = new DatabaseSync(snapshot);
db.prepare("INSERT INTO observations VALUES (?,?,?,?,?,?)").run(
  "item",
  "demo:a",
  "/default_components",
  "fixture",
  "ok",
  JSON.stringify({ "minecraft:food": { nutrition: 6, saturation: 0.6 } }),
);
for (const [sourceId, stackIndex] of [
  ["tag:minecraft:item:demo:metals:0", 0],
  ["tag:minecraft:item:demo:metals:10", 10],
  ["tag:minecraft:item:demo:metals:2", 2],
  ["tag:minecraft:item:demo:metals_extra:0", 0],
])
  db.prepare("INSERT INTO sources VALUES (?,?,?,?,?,?,?)").run(
    sourceId,
    "resource_text",
    null,
    null,
    null,
    "unverified",
    JSON.stringify({ stack_index: stackIndex }),
  );
db.close();
const digest = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const publication = path.join(path.dirname(snapshot), "publication.json");
const pub = JSON.parse(readFileSync(publication));
pub.sha256 = digest(snapshot);
writeFileSync(publication, JSON.stringify(pub));
writeFileSync(
  path.join(path.dirname(snapshot), "supplement.json"),
  JSON.stringify({
    format: "modpack-rag.supplement",
    version: 1,
    snapshot_sha256: pub.sha256,
    context: { language: "zh_cn", resource_body_sha256: "fixture" },
    translations: { zh_cn: { "item.demo.a": "面团" } },
  }),
);
const cache = path.join(directory, "cache");
const call = (...args) => {
  const r = runQuery(["--snapshot", snapshot, "--cache-dir", cache, ...args]);
  assert.equal(r.error, undefined, JSON.stringify(r.error));
  return r;
};
const first = call("find", "--kind", "item", "--id", "demo:a");
assert.equal(first.coverage.status, "ok");
assert.ok(Buffer.byteLength(JSON.stringify(first)) < 2500);
assert.equal(existsSync(cache), false);
assert.equal(
  call("find", "--kind", "item", "--text", "面团").results[0].id,
  "demo:a",
);
assert.deepEqual(
  call("find", "--kind", "item", "--component", "minecraft:food").results.map(
    (x) => x.id,
  ),
  ["demo:a"],
);
assert.equal(
  call(
    "find",
    "--kind",
    "item",
    "--where",
    "/default_components#/minecraft:food/nutrition=6",
  ).pagination.matched,
  1,
);
assert.equal(
  call("find", "--kind", "item", "--has", "/default_components#/minecraft:food")
    .pagination.matched,
  1,
);
assert.equal(
  call(
    "show",
    "--kind",
    "item",
    "--id",
    "demo:a",
    "--observation",
    "/default_components",
    "--pointer",
    "/minecraft:food/nutrition",
  ).results[0].value,
  6,
);
assert.equal(
  call("show", "--kind", "recipe", "--id", "demo:production").results[0]
    .projection.outputs[0].id,
  "demo:c",
);
assert.equal(existsSync(cache), false);
assert.deepEqual(
  call(
    "show",
    "--kind",
    "tag",
    "--registry",
    "minecraft:item",
    "--id",
    "demo:metals",
  ).results[0].sources.map((s) => JSON.parse(s.details_json).stack_index),
  [0, 2, 10],
);
const refs = call(
  "references",
  "--kind",
  "item",
  "--id",
  "demo:iron_ingot",
  "--detail",
  "full",
  "--export",
  path.join(directory, "references.json"),
);
assert.ok(
  JSON.parse(readFileSync(refs.results[0].export_path)).results.some(
    (e) =>
      e.source.id === "demo:unknown_6" &&
      e.level === "raw_reference" &&
      e.via.some((t) => t.id === "demo:metals"),
  ),
);
assert.ok(
  !call(
    "references",
    "--kind",
    "item",
    "--id",
    "demo:iron_ingot",
    "--level",
    "interpreted",
  ).results.some((e) => e.source.id === "demo:unknown_6"),
);
assert.ok(
  call(
    "references",
    "--kind",
    "recipe",
    "--id",
    "demo:grid",
    "--direction",
    "out",
    "--level",
    "interpreted",
    "--detail",
    "full",
    "--bytes",
    "1000000",
  ).results.some(
    (e) => e.target.kind === "item" && e.via.some((t) => t.kind === "tag"),
  ),
);
const sources = call("sources", "--id", "demo:c");
assert.ok(
  sources.results.some(
    (r) =>
      r.source.id === "demo:production" && r.classification === "interpreted",
  ),
);
assert.ok(!sources.results.some((r) => r.source.id === "demo:cycle"));
const uses = call("uses", "--id", "demo:iron_ingot");
assert.ok(
  uses.results.some(
    (r) =>
      r.source.id === "demo:unknown_6" && r.classification === "needs_reading",
  ),
);
const overview = call("inspect", "--id", "demo:c");
assert.equal(overview.pagination.returned, 1);
assert.ok(overview.results[0].sources.matched > 0);
assert.equal(overview.results[0].sources.query.command, "sources");
assert.ok(overview.results[0].sources.preview.length <= 10);
const comparison = call("compare", "--id", "demo:a,demo:b");
assert.ok(
  comparison.results[0].shared_uses.some((r) => r.id === "demo:production"),
);
const indexFile = path.join(
  cache,
  readdirSync(cache).find((x) => x.endsWith(".sqlite")),
);
const index = new DatabaseSync(indexFile, { readOnly: true });
assert.equal(
  index
    .prepare(
      "SELECT count(*) AS n FROM records WHERE section='projections' AND json_type(body,'$.evidence') IS NOT NULL",
    )
    .get().n,
  0,
);
assert.ok(
  index
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name='records_target'",
    )
    .get(),
);
index.close();
const diff = runQuery([
  "diff",
  "--before",
  snapshot,
  "--after",
  after,
  "--cache-dir",
  cache,
  "--detail",
  "summary",
]);
assert.equal(diff.error, undefined);
assert.ok(
  diff.results.some(
    (r) =>
      r.ref.id === "demo:grid" &&
      r.changes.some((c) => c.fields.some((f) => f.pointer.includes("count"))),
  ),
);
const batchFile = path.join(directory, "batch.json");
writeFileSync(
  batchFile,
  JSON.stringify([
    { command: "find", options: { kind: "item", id: "demo:a" } },
    { command: "show", options: { kind: "recipe", id: "demo:production" } },
  ]),
);
const batch = call("batch", "--input", batchFile);
assert.equal(batch.results.length, 2);
assert.ok(batch.results.every((r) => r.snapshot.sha256 === pub.sha256));
// Exercise native JSON numbers through the public batch entry, not CLI string coercion.
writeFileSync(
  batchFile,
  JSON.stringify([
    { command: "find", options: { kind: "item", limit: 1, bytes: 8192 } },
    { command: "find", options: { kind: "item", limit: "1", bytes: "8192" } },
    {
      command: "trace",
      options: {
        kind: "item",
        id: "demo:a",
        "max-depth": 0,
        "max-nodes": 3,
        "max-fanout": 2,
        "time-ms": 0,
      },
    },
    {
      command: "show",
      options: { kind: "recipe", id: "demo:production", pointer: "" },
    },
  ]),
);
const numbered = call("batch", "--input", batchFile);
assert.equal(numbered.results.length, 4);
assert.ok(numbered.results.every(result => result.timing.elapsed_ms >= 0));
assert.deepEqual({ ...numbered.results[0], timing: undefined }, { ...numbered.results[1], timing: undefined });
assert.equal(numbered.results[0].pagination.returned, 1);
assert.equal(
  numbered.results[3].results[0].value.type,
  "minecraft:crafting_shapeless",
);
const invalidBatch = (request, fragments) => {
  writeFileSync(batchFile, JSON.stringify([{ command: "overview" }, request]));
  const result = runQuery([
    "--snapshot",
    snapshot,
    "batch",
    "--input",
    batchFile,
  ]);
  assert.equal(result.error?.code, "INVALID_ARGUMENT");
  for (const fragment of ["Batch request 2", ...fragments])
    assert.ok(result.error.message.includes(fragment), result.error.message);
};
invalidBatch({ command: "find", options: { limit: [] } }, [
  "(find)",
  "options.limit",
  "number",
  "array",
]);
invalidBatch({ command: "find", options: { text: 20 } }, [
  "options.text",
  "string",
  "number",
]);
invalidBatch({ command: "find", options: { snapshot: "elsewhere.sqlite" } }, [
  "options.snapshot",
  "outer batch command",
]);
invalidBatch({ command: "batch" }, ["(batch)", "run separately"]);
invalidBatch({ command: "find", options: [] }, ["options must be an object"]);
invalidBatch({ command: "find", options: { limit: 1.5 } }, [
  "(find)",
  "--limit",
  "1..10000",
  "1.5",
]);
invalidBatch({ command: "find", options: { limt: 20 } }, ["options.limt"]);
writeFileSync(batchFile, '[{"command":');
const malformed = runQuery([
  "--snapshot",
  snapshot,
  "batch",
  "--input",
  batchFile,
]);
assert.equal(malformed.error?.code, "INVALID_ARGUMENT");
assert.ok(
  malformed.error.message.includes("Invalid batch JSON") &&
    malformed.error.message.includes(batchFile),
);
const fields = path.join(directory, "fields.json");
const exp = call(
  "find",
  "--kind",
  "item",
  "--id",
  "demo:a",
  "--fields",
  "id,display_name.text",
  "--export",
  fields,
);
assert.equal(exp.results[0].export_path, fields);
assert.equal(
  JSON.parse(readFileSync(fields)).results[0]["display_name.text"],
  "面团",
);
const workspace = path.join(directory, "整合包 workspace");
mkdirSync(workspace, { recursive: true });
const cli = (args, cwd = workspace) => {
  const p = spawnSync(
    process.execPath,
    [path.join(root, "tools/scripts/agent-query.mjs"), ...args],
    { cwd, encoding: "utf8" },
  );
  assert.equal(p.status, 0, p.stdout + p.stderr);
  return JSON.parse(p.stdout);
};
const bound = cli(["use", "--snapshot", snapshot]);
assert.equal(bound.snapshot.sha256, pub.sha256);
const implicit = cli(["find", "--kind", "item", "--text", "面团"]);
assert.equal(implicit.results[0].id, "demo:a");
assert.ok(
  implicit.journal.response_path.startsWith(
    path.join(workspace, ".modpack-rag"),
  ),
);
assert.deepEqual(
  JSON.parse(readFileSync(implicit.journal.response_path)),
  implicit,
);
const legacyWorkspace = path.join(directory, "legacy workspace");
const legacyRoot = path.join(legacyWorkspace, "dl-exporter");
const legacySnapshot = fixture(path.join(legacyRoot, "A"), "A", { format: "modpack-data.snapshot" });
const legacyHash = digest(legacySnapshot);
writeFileSync(path.join(legacyRoot, "latest.json"), JSON.stringify({
  publication: "A/publication.json", uuid: pub.uuid, sha256: legacyHash,
}));
writeFileSync(path.join(legacyRoot, "A/supplement.json"), JSON.stringify({
  ...JSON.parse(readFileSync(path.join(path.dirname(snapshot), "supplement.json"))),
  format: "modpack-data.supplement", snapshot_sha256: legacyHash,
}));
const findLegacy = ["find", "--kind", "item", "--text", "面团"];
assert.equal(cli(findLegacy, legacyWorkspace).results[0].id, "demo:a");
const newContext = JSON.parse(readFileSync(path.join(legacyWorkspace, ".modpack-rag/context.json")));
assert.equal(newContext.format, "modpack-rag.workspace");
const oldContextDir = path.join(directory, "old binding", ".modpack-data");
mkdirSync(oldContextDir, { recursive: true });
writeFileSync(path.join(oldContextDir, "context.json"), JSON.stringify({
  ...newContext, format: "modpack-data.workspace",
}));
assert.equal(cli(findLegacy, path.dirname(oldContextDir)).snapshot.format, "modpack-data.snapshot");
cli(["use", "--snapshot", after], path.dirname(oldContextDir));
assert.equal(cli(["overview"], path.dirname(oldContextDir)).snapshot.sha256, digest(after));
const blocked = path.join(directory, "blocked");
writeFileSync(blocked, "not a directory");
const unrecorded = cli([
  "find",
  "--kind",
  "item",
  "--id",
  "demo:a",
  "--journal",
  blocked,
]);
assert.equal(unrecorded.results[0].id, "demo:a");
assert.equal(unrecorded.recording.status, "failed");
assert.equal(unrecorded.error, undefined);
const report = {
  status: "passed",
  checks: [
    "fact queries never create the model cache",
    "scoped compact response",
    "automatic language supplement",
    "component and JSON field filters",
    "single-rule projection without cache",
    "tag-mediated opaque recall remains a candidate",
    "sources and uses distinguish consumption from production",
    "shared-use comparison",
    "normalized indexed evidence",
    "field-level diff summary",
    "batch shares snapshot",
    "batch accepts JSON numbers and preserves strings",
    "batch errors identify request, option and remedy",
    "field selection and export",
    "legacy latest, context, snapshot and supplement discovery",
    "persistent workspace and automatic recording",
    "recording failure preserves results",
  ],
  snapshot_sha256: pub.sha256,
};
writeFileSync(
  path.join(directory, "report.json"),
  JSON.stringify(report, null, 2),
);
console.log(JSON.stringify(report));
