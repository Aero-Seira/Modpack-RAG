import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { root } from "./check-environment.mjs";
import { fixture } from "./fixtures.mjs";

const output = path.resolve(process.argv[2] ?? tmpdir());
mkdirSync(output, { recursive: true });
const directory = mkdtempSync(path.join(output, "mcp-"));
const workspace = path.join(directory, "pack workspace");
const journal = path.join(directory, "journal");
const cache = path.join(directory, "cache");
const before = fixture(path.join(directory, "before"));
const after = fixture(path.join(directory, "after"), "B");
const read = file => JSON.parse(readFileSync(file, "utf8"));
const publication = file => read(path.join(path.dirname(file), "publication.json"));

// The query kernel searches both the workspace and the installation for API
// profiles. Bind a fresh workspace and copy only the entrypoint and built code.
const install = path.join(directory, "clean install");
const entry = "tools/scripts/mcp-server.mjs";
for (const file of [entry, "tools/packages/snapshot/dist"])
  cpSync(path.join(root, file), path.join(install, file), { recursive: true });

const required = {
  bind_snapshot: ["snapshot"], overview: [], find: [], show: ["kind", "id"],
  inspect: ["id"], sources: ["id"], uses: ["id"], similar: [], compare: ["ids"],
  duplicates: [], tree: ["id"], path: ["from", "to"], substitutes: ["recipe"],
  audit: [], diff: ["before", "after"], references: ["kind", "id"], facets: ["facet"],
};
const called = new Set();
let frames = 0;
async function session(flags, test) {
  const child = spawn(process.execPath, [entry, ...flags], {
    cwd: install, stdio: "pipe", timeout: 30000,
    env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
  });
  const closed = once(child, "close");
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const send = request => child.stdin.write((typeof request === "string" ? request : JSON.stringify(request)) + "\n");
  async function receive(id, code) {
    const line = await lines.next();
    assert.equal(line.done, false, "Missing response. " + stderr);
    const frame = JSON.parse(line.value);
    assert.deepEqual(Object.keys(frame).sort(), code ? ["error", "id", "jsonrpc"] : ["id", "jsonrpc", "result"]);
    assert.equal(frame.jsonrpc, "2.0");
    assert.equal(frame.id, id);
    if (code) {
      assert.equal(frame.error.code, code);
      assert.equal(typeof frame.error.message, "string");
    }
    frames++;
    return frame.result;
  }
  let next = 0;
  function rpc(method, params, code, id = next++) {
    send({ jsonrpc: "2.0", id, method, params });
    return receive(id, code);
  }
  async function call(tool, args = {}, error) {
    const result = await rpc("tools/call", { name: "modpack_" + tool, arguments: args });
    const body = result.structuredContent;
    assert.deepEqual(result.content, [{ type: "text", text: JSON.stringify(body) }]);
    assert.equal(result.isError, Boolean(error), JSON.stringify(body.error));
    assert.equal(body.error?.code, error);
    assert.equal(body.execution.finished, true);
    assert.deepEqual(read(body.journal.response_path), body);
    if (!error) called.add(tool);
    return body;
  }
  try {
    await test({ send, receive, rpc, call });
    child.stdin.end();
    assert.equal((await lines.next()).done, true, "Unexpected stdout after last response");
    assert.deepEqual(await closed, [0, null], stderr);
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
}

const defaults = ["--workspace", workspace, "--cache-dir", cache, "--journal", journal];
await session(defaults, async ({ send, receive, rpc, call }) => {
  for (const protocolVersion of ["2025-06-18", "2025-03-26", "2024-11-05", "unknown"]) {
    const result = await rpc("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "1" } });
    assert.deepEqual(result, {
      protocolVersion: protocolVersion === "unknown" ? "2025-03-26" : protocolVersion,
      serverInfo: { name: "modpack-rag", version: "1.3.0" }, capabilities: { tools: {} },
    });
  }
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 10 } });
  assert.deepEqual(await rpc("ping", undefined, undefined, "alive"), {});
  const { tools } = await rpc("tools/list");
  assert.deepEqual(tools.map(t => t.name).sort(), Object.keys(required).map(t => "modpack_" + t).sort());
  for (const { name, description, inputSchema, annotations } of tools) {
    assert.ok(description.trim());
    assert.equal(inputSchema.type, "object");
    assert.equal(inputSchema.additionalProperties, false);
    assert.deepEqual(inputSchema.required, required[name.slice("modpack_".length)]);
    for (const key of ["workspace", "snapshot", "supplement", "semantic_config", "cache_dir", "journal", ...inputSchema.required])
      assert.ok(Object.hasOwn(inputSchema.properties, key), name + "." + key);
    for (const schema of Object.values(inputSchema.properties))
      assert.ok(["string", "integer"].includes(schema.type) || schema.anyOf?.some(s => s.type === "array"));
    assert.equal(annotations.readOnlyHint, name !== "modpack_bind_snapshot");
    assert.equal(annotations.openWorldHint, name === "modpack_similar");
  }

  const bound = await call("bind_snapshot", { snapshot: before });
  assert.equal(read(path.join(workspace, ".modpack-rag/context.json")).sha256, publication(before).sha256);
  const overview = await call("overview");
  assert.equal(overview.snapshot.sha256, bound.snapshot.sha256);
  assert.ok(overview.results.length);
  const item = { kind: "item", id: "demo:a" };
  const found = await call("find", { ...item, fields: "id,kind" });
  assert.deepEqual(found.results, [item]);
  const first = await call("find", { kind: "item", limit: 1 });
  assert.ok(first.pagination.next_cursor);
  const second = await call("find", { kind: "item", limit: 1, cursor: first.pagination.next_cursor });
  assert.notEqual(first.results[0].id, second.results[0].id);
  assert.equal((await call("show", item)).results[0].ref.id, item.id);
  await call("inspect", { id: item.id });
  await call("sources", { id: "demo:c" });
  await call("uses", item);
  const similar = await call("similar", { text: "needle", retrieval: "auto", profile: "name", candidate_limit: 5 });
  assert.equal(similar.discovery.retrieval_used, "lexical");
  assert.equal(similar.discovery.semantic_fallback, true);
  assert.equal(similar.results[0].ref.id, "demo:needle");
  for (const ids of [["demo:a", "demo:b"], "demo:a,demo:b"])
    assert.equal((await call("compare", { ids })).results[0].pairwise.length, 1);
  await call("duplicates", { max_pairs: 5 });
  await call("tree", { id: item.id, direction: "downstream", max_depth: 0 });
  const route = await call("path", {
    from: item.id, from_kind: "item", to: "demo:c", to_kind: "item",
    max_depth: 2, max_nodes: 50, max_fanout: 10, max_paths: 1, time_ms: 5000,
  });
  assert.equal(route.path.shortest_edges, 2);
  const substitutes = await call("substitutes", { recipe: "demo:production", slot: 0 });
  assert.deepEqual(substitutes.results.map(r => r.candidate.id), ["demo:a"]);
  const checks = ["capture_diagnostics", "dangling_bindings"];
  for (const value of [checks, checks.join(",")])
    assert.deepEqual((await call("audit", { checks: value })).audit.checks_run, checks);
  const diff = await call("diff", { before, after, kind: "item", id: "demo:added", detail: "summary" });
  assert.equal(diff.snapshot.sha256, publication(after).sha256);
  assert.ok(diff.results.length);
  await call("references", { ...item, direction: "in", level: "interpreted", detail: "sources" });
  const file = path.join(directory, "facets export.json");
  await call("facets", { facet: "mod", kind: "item", export: file });
  assert.ok(read(file).results.length);

  await call("substitutes", { recipe: "demo:missing" }, "INVALID_ARGUMENT");
  await call("path", { from: "demo:missing", to: item.id }, "INVALID_ARGUMENT");
  const log = path.join(journal, "journal.jsonl");
  const prior = readFileSync(log, "utf8");
  send({ jsonrpc: "2.0", method: "tools/call", params: { name: "modpack_overview" } });
  for (const [name, args] of [
    ["missing", {}], ["path", { from: item.id }], ["show", { id: item.id }],
    ["overview", null], ["overview", []], ["find", { limit: "2" }], ["find", { limit: 1.2 }],
    ["find", { text: "--journal" }], ["find", { text: false }], ["find", { name_view: "other" }],
    ["find", { "cache-dir": cache }], ["find", { constructor: "x" }], ["find", { ["__proto__"]: {} }],
    ["audit", { checks: [false] }], ["compare", { ids: ["demo:a", 1] }], ["substitutes", { recipe: "x", slot: -1 }],
  ]) await rpc("tools/call", { name: "modpack_" + name, arguments: args }, -32602);
  await rpc("tools/call", [], -32602);
  await rpc("missing", {}, -32601);
  send({ jsonrpc: "2.0", method: 42 });
  await receive(null, -32600);
  send("{broken");
  await receive(null, -32700);
  assert.deepEqual(await rpc("ping"), {});
  assert.equal(readFileSync(log, "utf8"), prior);
});

function supplement(snapshot, label) {
  const file = path.join(path.dirname(snapshot), "names.json");
  writeFileSync(file, JSON.stringify({
    format: "modpack-rag.supplement", version: 2, snapshot_sha256: publication(snapshot).sha256,
    translations: {
      default: { en_us: { "item.demo.a": { text: label, language: "en_us" } } },
      effective: { zh_cn: { "item.demo.a": { text: "物品" + label, language: "zh_cn" } } },
    },
  }));
  return file;
}
const flags = [...defaults, "--snapshot", before, "--supplement", supplement(before, "A"),
  "--lang", "en_us", "--name-view", "default", "--semantic-config", path.join(directory, "unused.json")];
await session(flags, async ({ call }) => {
  const query = { kind: "item", id: "demo:a" };
  const overrides = {
    workspace: path.join(directory, "other workspace"), snapshot: after, supplement: supplement(after, "B"),
    cache_dir: path.join(directory, "other cache"), journal: path.join(directory, "other journal"),
    lang: "zh_cn", name_view: "effective", semantic_config: path.join(directory, "other.json"),
  };
  const changed = await call("find", { ...query, ...overrides });
  assert.equal(changed.results[0].display_name.text, "物品B");
  const { command } = read(path.join(overrides.journal, "journal.jsonl"));
  assert.equal(command.args[0], "find");
  for (const [key, value] of Object.entries(overrides)) {
    const flag = "--" + key.replaceAll("_", "-");
    assert.equal(command.args.filter(arg => arg === flag).length, 1);
    assert.equal(command.args[command.args.indexOf(flag) + 1], value);
  }
  assert.equal((await call("find", query)).results[0].display_name.text, "A");
});

assert.deepEqual([...called].sort(), Object.keys(required).sort());
console.log(JSON.stringify({ status: "passed", tools: called.size, frames, directory }));
