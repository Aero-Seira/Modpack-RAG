#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture } from './fixtures.mjs';
import { embeddingFixture } from './semantic-fixtures.mjs';

// Serve in another thread: the query engine intentionally runs providers synchronously.
if (!isMainThread) {
  const counts = new Map();
  const server = http.createServer(async (req, res) => {
    const buffers = []; for await (const buffer of req) buffers.push(buffer);
    const data = JSON.parse(Buffer.concat(buffers));
    const mode = req.url.slice(1), count = (counts.get(mode) ?? 0) + 1; counts.set(mode, count);
    res.setHeader('Content-Type', 'application/json'); res.setHeader('x-siliconcloud-trace-id', 'fixture-trace');
    if (mode === 'timeout') return;
    if (mode === 'redirect') { res.writeHead(302, { location: '/ok' }); return res.end('{}'); }
    if (mode === 'auth') { res.statusCode = 401; return res.end(JSON.stringify({ message: 'bad ' + req.headers.authorization })); }
    if (mode === 'fail' || mode === 'retry' && count === 1) {
      res.statusCode = mode === 'retry' ? 429 : 503; res.setHeader('Retry-After', '0'); return res.end('{}');
    }
    if (mode === 'json') return res.end('not json');
    const documents = data.documents ?? data.input.documents;
    const results = documents.map((document, index) => ({ index,
      relevance_score: document.includes('TAIL_TARGET') ? 100 : index + documents.length / 100 }));
    if (mode === 'missing') results.pop();
    if (mode === 'duplicate') results[1].index = 0;
    if (mode === 'nan') results[0].relevance_score = null;
    const body = { id: 'fixture-' + count, model: mode === 'model' ? 'wrong-model' : data.model,
      results: results.reverse(), meta: { billed_units: { input_tokens: 1000, output_tokens: 0 } } };
    if (mode === 'dashscope') { body.output = { results: body.results }; delete body.results; delete body.meta; body.usage = { total_tokens: 1000 }; }
    if (mode === 'unknown') delete body.meta;
    res.end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
} else {
  const require = createRequire(import.meta.url);
  const { SemanticIndex, semanticConfig, apiCandidateCount, providerIdentity } = require('../tools/packages/snapshot/dist/semantic.js');
  const { fileHash } = require('../tools/packages/snapshot/dist/common.js');
  const { runQuery } = require('../tools/packages/snapshot/dist/query.js');
  const directory = path.resolve(process.argv[2]); mkdirSync(directory, { recursive: true });
  const checks = [];
  const check = (name, fn) => { fn(); checks.push(name); };
  const closers = [], queryStub = { snapshot: { onClose: fn => closers.push(fn) } };
  const server = new Worker(new URL(import.meta.url));
  const [port] = await once(server, 'message');
  try {
    const key = 'synthetic-secret-never-log', keyFile = path.join(directory, 'fixture.key');
    writeFileSync(keyFile, key, { mode: 0o600 });
    const worker = fileURLToPath(new URL('../tools/semantic/api-rerank-worker.mjs', import.meta.url));
    const api = { backend: 'api', command: [process.execPath, worker], model_id: 'fixture-reranker', revision: 'epoch-1',
      endpoint: `http://127.0.0.1:${port}/ok`, api_key_file: keyFile, max_retries: 1, retry_delay_ms: 0,
      request_timeout_ms: 500, identity_weight: 0,
      pricing: { currency: 'TEST', unit: 'input_tokens', input_per_million: 2, output_per_million: 0, source: 'synthetic fixture', checked_at: '2026-11-16' } };
    const invoke = (mode, documents = ['a', 'b'], extra = {}) => {
      const c = { ...api, endpoint: `http://127.0.0.1:${port}/${mode}`, ...extra };
      const response = spawnSync(process.execPath, [worker], { encoding: 'utf8', input: JSON.stringify({ config: c, query: 'test', documents }),
        env: { ...process.env, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1', NODE_USE_ENV_PROXY: '1' } });
      assert.ok(!response.stdout.includes(key), 'secret leaked'); assert.ok(!response.stderr.includes(key), 'secret leaked');
      return JSON.parse(response.stdout);
    };
    check('direct transport, index alignment, duplicate texts and billed usage', () => {
      const r = invoke('ok', ['a', 'a', 'b']); assert.deepEqual(r.scores, [0.03, 1.03, 2.03]);
      assert.equal(r.telemetry.transport, 'direct'); assert.equal(r.telemetry.usage.input_tokens, 1000);
      assert.equal(r.telemetry.estimated_cost.amount, 0.002); assert.equal(r.telemetry.estimated_cost.complete, true);
    });
    check('UTF-8 document tails survive splitting in one comparable cohort', () => {
      const r = invoke('ok', ['test:item. ' + '中文🙂'.repeat(1200) + 'TAIL_TARGET'], { max_document_bytes: 1024 });
      assert.deepEqual(r.scores, [100]); assert.ok(r.telemetry.passages > 10); assert.equal(r.telemetry.requests, 1);
    });
    check('retryable rate limit, retry exhaustion and unknown charge', () => {
      const r = invoke('retry'); assert.equal(r.telemetry.requests, 2); assert.equal(r.error, undefined);
      const bad = invoke('fail'); assert.equal(bad.error.code, 'RERANK_API_HTTP'); assert.equal(bad.telemetry.requests, 2); assert.ok(bad.telemetry.cost_unknown);
    });
    check('response coverage, scores, JSON, model identity and redirects', () => {
      for (const mode of ['missing', 'duplicate', 'nan', 'json', 'model']) assert.equal(invoke(mode).error.code, 'RERANK_API_RESPONSE', mode);
      assert.equal(invoke('redirect').error.code, 'RERANK_API_HTTP');
      assert.equal(invoke('timeout', ['a'], { max_retries: 0, request_timeout_ms: 100 }).error.code, 'RERANK_API_TIMEOUT');
    });
    check('credential errors are explicit, redacted and not retried', () => {
      const r = invoke('auth'); assert.equal(r.error.code, 'RERANK_API_AUTH'); assert.equal(r.telemetry.requests, 1);
      const missing = invoke('ok', ['a'], { api_key_file: path.join(directory, 'missing.key') });
      assert.equal(missing.error.code, 'RERANK_API_AUTH'); assert.equal(missing.telemetry.requests, 0);
      assert.equal(invoke('ok', ['a'], { api_key: key }).error.code, 'INVALID_ARGUMENT');
    });
    check('unknown usage or price is not presented as free', () => {
      assert.equal(invoke('unknown').telemetry.estimated_cost.amount, null);
      assert.equal(invoke('ok', ['a'], { pricing: undefined }).telemetry.estimated_cost.complete, false);
      const dash = invoke('dashscope', ['a', 'b'], { protocol: 'dashscope', pricing: { ...api.pricing, unit: 'total_tokens' } });
      assert.deepEqual(dash.scores, [0.02, 1.02]); assert.equal(dash.telemetry.estimated_cost.amount, 0.002);
    });
    check('service limits fail before sending and never truncate candidates', () => {
      const r = invoke('ok', ['a', 'b'], { max_documents: 1 }); assert.equal(r.error.code, 'RERANK_API_LIMIT'); assert.equal(r.telemetry.requests, 0);
      const docs = ['identity ' + '中文🙂'.repeat(300), 'short', 'last'];
      const fragments = invoke('ok', [docs[0]], { max_document_bytes: 1024 }).telemetry.passages;
      assert.equal(apiCandidateCount(docs, { max_document_bytes: 1024, max_documents: fragments + 1 }), 2);
    });
    const config = { ...embeddingFixture(directory), reranker: api };
    const cache = path.join(directory, 'cache'), options = { 'cache-dir': cache };
    const index = new SemanticIndex(queryStub, config, options);
    const configFile = path.join(directory, 'semantic.json');
    writeFileSync(configFile, JSON.stringify(config));
    check('API defaults preserve provider identities and empty requests are free', () => {
      const c = semanticConfig({ 'semantic-config': configFile }).config;
      const next = new SemanticIndex(queryStub, c, options);
      assert.equal(next.identity, index.identity); assert.equal(next.rerankerIdentity, index.rerankerIdentity);
      assert.deepEqual(index.rerank('empty', []), []); assert.equal(index.rerankRun.api_requests, 0);
      assert.throws(() => semanticConfig({ 'semantic-config': configFile, 'rerank-backend': 'local' }));
    });
    check('whole-cohort cache, changed cohort, expiry, corruption and accounting ledger', () => {
      assert.deepEqual(index.rerank('q', ['a', 'b']), [0.02, 1.02]); assert.equal(index.rerankRun.api_requests, 1);
      assert.deepEqual(index.rerank('q', ['a', 'b']), [0.02, 1.02]); assert.equal(index.rerankRun.api_requests, 0); assert.equal(index.rerankRun.api_cost.amount, 0);
      assert.deepEqual(index.rerank('q', ['a', 'b', 'c']), [0.03, 1.03, 2.03]); assert.equal(index.rerankRun.api_requests, 1);
      const db = new DatabaseSync(path.join(cache, 'vectors.sqlite'));
      db.exec('UPDATE rerank_batches SET created_at=0'); index.rerank('q', ['a', 'b']); assert.equal(index.rerankRun.api_requests, 1);
      db.exec("UPDATE rerank_batches SET body='damaged'"); index.rerank('q', ['a', 'b']); assert.equal(index.rerankRun.api_requests, 1);
      assert.equal(db.prepare('SELECT count(*) n FROM inference_calls').get().n, 4); db.close();
    });
    const snapshot = fixture(path.join(directory, 'snapshot'));
    const call = (args) => runQuery([...args, '--snapshot', snapshot, '--semantic-config', configFile, '--cache-dir', cache, '--bytes', '1000000']);
    check('CLI selection, request cache and cursor identity survive telemetry changes', () => {
      const args = ['similar', '--text', 'iron', '--retrieval', 'hybrid', '--rerank-backend', 'api', '--limit', '1'];
      const a = call(args), b = call(args); assert.equal(a.error, undefined, JSON.stringify(a.error));
      assert.equal(a.discovery.reranker.backend, 'api'); assert.equal(a.results[0].score_kind, 'api_relevance');
      assert.equal(a.result_identity, b.result_identity); assert.equal(b.inference.rerank.api_requests, 0);
      assert.ok(a.pagination.next_cursor); const next = call([...args, '--cursor', a.pagination.next_cursor]);
      assert.equal(next.error, undefined); assert.notEqual(a.results[0].ref.id, next.results[0].ref.id);
    });
    check('batch defaults to API and failures preserve accounting', () => {
      const input = path.join(directory, 'batch.json');
      writeFileSync(input, JSON.stringify([{ command: 'similar', options: { text: 'iron' } }, { command: 'similar', options: { text: 'iron', 'rerank-backend': 'api' } }]));
      const r = call(['batch', '--input', input, '--rerank-backend', 'api']); assert.equal(r.error, undefined, JSON.stringify(r.error));
      assert.deepEqual(r.results.map(v => v.discovery.reranker.backend), ['api', 'api']); assert.ok(r.results.every(v => v.timing.elapsed_ms >= 0));
      config.reranker.endpoint = `http://127.0.0.1:${port}/auth`; writeFileSync(configFile, JSON.stringify(config));
      const error = call(['batch', '--input', input, '--rerank-backend', 'api']); assert.equal(error.error.code, 'RERANK_API_AUTH'); assert.equal(error.inference.rerank.api_requests, 1);
      assert.equal(call(['similar', '--text', 'iron']).error.code, 'RERANK_API_AUTH');
    });
    check('service-bounded candidate selection is visible and preserves exact names', () => {
      config.reranker.endpoint = `http://127.0.0.1:${port}/ok`; config.reranker.max_documents = 1;
      writeFileSync(configFile, JSON.stringify(config));
      const r = call(['similar', '--text', 'demo:iron_ingot', '--rerank-backend', 'api']);
      assert.equal(r.error, undefined, JSON.stringify(r.error)); assert.equal(r.results[0].ref.id, 'demo:iron_ingot');
      assert.equal(r.discovery.reranker.selected_candidates, 1); assert.ok(r.discovery.reranker.omitted_candidates > 0);
      assert.ok(r.execution.limits.includes('api_passage_limit'));
      assert.ok(!r.execution.limits.includes('candidate_limit'));
    });
    const report = { status: 'passed', type: 'synthetic_protocol_tests', checks, actual_provider_quality_measured: false };
    writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
  } finally { for (const close of closers) close(); await server.terminate(); }
}
