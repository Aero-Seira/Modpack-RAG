#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture } from './fixtures.mjs';
import { rerankerFixture } from './semantic-fixtures.mjs';

if (!isMainThread) {
  const counts = new Map();
  const server = http.createServer(async (req, res) => {
    const buffers = []; for await (const b of req) buffers.push(b);
    const input = JSON.parse(Buffer.concat(buffers)), state = JSON.parse(readFileSync(workerData.state)), mode = state.mode;
    const count = (counts.get(state.case) ?? 0) + 1; counts.set(state.case, count);
    res.setHeader('Content-Type', 'application/json');
    if (mode === 'timeout') return;
    if (mode === 'auth') { res.statusCode = 401; return res.end(JSON.stringify({ message: req.headers.authorization })); }
    if (mode === 'redirect') { res.writeHead(302, { location: '/ok' }); return res.end('{}'); }
    if (mode === 'retry' && count === 1 || mode === 'partial' && count > 1) {
      res.statusCode = mode === 'retry' ? 429 : 503; res.setHeader('Retry-After', '0'); return res.end('{}');
    }
    if (mode === 'json') return res.end('broken');
    const openai = Array.isArray(input.input);
    if (openai) {
      assert.deepEqual(Object.keys(input).sort(), mode === 'omit' ? ['input','model'] : ['dimensions','input','model']);
      assert.equal(req.headers.authorization, 'Bearer synthetic.embedding.key');
    }
    const rows = (openai ? input.input : input.input.texts).map((text, index) => {
      const seed = [...text].reduce((n, c) => n + c.codePointAt(0), 0) % 47;
      const v = [1, seed + 1, input.parameters?.text_type === 'query' ? 10 : 2];
      if (mode === 'drift' || mode === 'batch-drift' && count > 1) { v[0] = 100; v[1] = 1; }
      return { text_index: index, embedding: Array.from({ length: openai ? input.dimensions ?? 3 : input.parameters.dimension }, (_, i) => v[i % 3]) };
    });
    if (mode === 'missing') rows.pop();
    if (mode === 'duplicate') rows[1].text_index = 0;
    if (mode === 'dimensions') rows[0].embedding.pop();
    if (mode === 'zero') rows[0].embedding.fill(0);
    if (mode === 'nan') rows[0].embedding[0] = null;
    const result = { request_id: 'fixture-' + state.case + '-' + count, model: mode === 'model' ? 'wrong' : input.model,
      output: { embeddings: rows.reverse() }, usage: { total_tokens: 1000 } };
    if (openai) {
      result.data = result.output.embeddings.map(row => ({index:row.text_index, embedding:row.embedding}));
      delete result.output;
      result.usage = {prompt_tokens:1000};
    }
    if (mode === 'unknown') delete result.usage;
    res.end(JSON.stringify(result));
  });
  server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
} else {
  const require = createRequire(import.meta.url), { SemanticIndex, semanticConfig, providerIdentity, embeddingProvider } = require('../tools/packages/snapshot/dist/semantic.js');
  const { runQuery } = require('../tools/packages/snapshot/dist/query.js');
  const { fileHash } = require('../tools/packages/snapshot/dist/common.js');
  const directory = path.resolve(process.argv[2]); mkdirSync(directory, { recursive: true });
  const state = path.join(directory, 'state.json'), checks = [], closers = [];
  let caseNumber = 0;
  const change = mode => writeFileSync(state, JSON.stringify({ mode, case: caseNumber++ })); change('ok');
  const server = new Worker(new URL(import.meta.url), { workerData: { state } }); const [port] = await once(server, 'message');
  const stub = { snapshot: { onClose: fn => closers.push(fn) } };
  const check = (name, fn) => { fn(); checks.push(name); };
  try {
    const keyFile = path.join(directory, 'fixture.key'), key = 'synthetic.embedding.key'; writeFileSync(keyFile, key, { mode: 0o600 });
    const worker = fileURLToPath(new URL('../tools/semantic/api-embedding-worker.mjs', import.meta.url));
    const api = { format: 'modpack-rag.semantic.v1', backend: 'api', command: [process.execPath, worker],
      model_id: 'embedding-fixture', revision: 'epoch-1', dimensions: 3, query_prefix: '', document_prefix: '',
      endpoint: `http://127.0.0.1:${port}/embedding`, api_key_file: keyFile, batch_size: 4, concurrency: 1, max_retries: 0, retry_delay_ms: 0, request_timeout_ms: 500,
      pricing: { unit: 'total_tokens', currency: 'TEST', input_per_million: 2, output_per_million: 0, source: 'fixture', checked_at: '2026-11-16' } };
    const invoke = (mode, texts = ['alpha', 'beta'], options = {}, textType = 'document') => {
      change(mode);
      const r = spawnSync(process.execPath, [worker], { encoding: 'utf8', input: JSON.stringify({ config: { ...api, ...options }, texts, mode: textType }),
        env: { ...process.env, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1', NODE_USE_ENV_PROXY: '1' } });
      assert.ok(!r.stdout.includes(key) && !r.stderr.includes(key)); return JSON.parse(r.stdout);
    };
    check('direct transport, complete index mapping, mode, normalization and usage', () => {
      const r = invoke('ok'); assert.equal(r.error, undefined); assert.equal(r.vectors.length, 2); assert.equal(r.space_vectors.length, 2);
      assert.ok(Math.abs(r.vectors[0].reduce((n, v) => n + v * v, 0) - 1) < 1e-12);
      assert.equal(r.telemetry.requests, 1); assert.equal(r.telemetry.estimated_cost.amount, .002);
      const q = invoke('ok', ['alpha'], {}, 'query'); assert.equal(q.telemetry.requests, 2); assert.notDeepEqual(r.vectors[0], q.vectors[0]);
    });
    check('row and byte budgets, Unicode tails and deterministic chunk pooling', () => {
      const r = invoke('ok', ['中文🙂'.repeat(500) + 'TAIL', 'short'], { batch_size: 3, max_text_bytes: 1024, max_batch_bytes: 4096, concurrency: 2 });
      assert.equal(r.vectors.length, 2); assert.ok(r.telemetry.fragments > 4); assert.equal(r.telemetry.requests, r.telemetry.fragments);
      assert.ok(r.telemetry.batches.every(b => b.texts <= 3));
    });
    check('invalid indices, missing rows, dimensions, zero, finite values and model rejected', () => {
      for (const mode of ['missing', 'duplicate', 'dimensions', 'zero', 'nan', 'model', 'json']) assert.equal(invoke(mode).error.code, 'EMBEDDING_API_RESPONSE', mode);
    });
    check('rate limits retry, timeout and auth redaction, missing key, no redirects', () => {
      assert.equal(invoke('retry', ['a'], { max_retries: 1 }).telemetry.requests, 2);
      assert.equal(invoke('timeout', ['a'], { request_timeout_ms: 100 }).error.code, 'EMBEDDING_API_TIMEOUT');
      const r = invoke('auth'); assert.equal(r.error.code, 'EMBEDDING_API_AUTH'); assert.equal(r.telemetry.requests, 1);
      assert.equal(invoke('ok', ['a'], { api_key_file: path.join(directory, 'missing') }).telemetry.requests, 0);
      assert.equal(invoke('redirect').error.code, 'EMBEDDING_API_HTTP');
      assert.equal(invoke('ok', ['a'], { api_key: key }).error.code, 'INVALID_ARGUMENT');
    });
    check('unknown usage is not free and failed requests preserve partial output', () => {
      assert.equal(invoke('unknown').telemetry.estimated_cost.complete, false);
      const r = invoke('partial', ['first', 'second'], { batch_size: 3 });
      assert.ok(r.error); assert.ok(r.vectors[0]); assert.equal(r.vectors[1], null); assert.equal(r.telemetry.completed_texts, 1);
      assert.equal(r.telemetry.estimated_cost.complete, false);
    });
    check('OpenAI wire format, canaries, ordering, cost, retries and invalid responses', () => {
      const options = {protocol:'openai', batch_size:3};
      const encoded = invoke('ok', ['alpha','beta'], options);
      assert.equal(encoded.telemetry.requests,2);
      assert.equal(encoded.telemetry.estimated_cost.amount,.004);
      assert.deepEqual(encoded.vectors,invoke('ok').vectors);
      const q = invoke('omit',['alpha'],{...options,send_dimensions:false},'query');
      assert.deepEqual(q.space_vectors,encoded.space_vectors);
      assert.equal(q.telemetry.requests,2);
      assert.equal(invoke('batch-drift',['a','b'],options).error.code,'EMBEDDING_SPACE_CHANGED');
      assert.equal(invoke('retry',['alpha'],{...options,max_retries:1}).telemetry.requests,2);
      for (const mode of ['missing','duplicate','dimensions','zero','model','json'])
        assert.equal(invoke(mode,['alpha'],options).error.code,'EMBEDDING_API_RESPONSE');
      assert.equal(invoke('auth',['alpha'],options).error.code,'EMBEDDING_API_AUTH');
      assert.deepEqual(invoke('partial',['alpha','beta'],options).vectors,[encoded.vectors[0],null]);
    });
    const cache = path.join(directory, 'cache'), index = new SemanticIndex(stub, { ...api, batch_size: 3 }, { 'cache-dir': cache });
    check('partial success is persisted and only missing vectors are retried', () => {
      change('partial'); assert.throws(() => index.embed(['first', 'second'], 'document'), /503/);
      change('ok'); const result = index.embed(['first', 'second'], 'document'); assert.equal(result.length, 2);
      const op = index.embeddingRun.operations.at(-1); assert.equal(op.reused, 1); assert.equal(op.generated, 1); assert.equal(op.api_requests, 1);
    });
    check('query/document caches are isolated, warm queries make no requests', () => {
      const document = index.embed(['same literal'], 'document'), query = index.embed(['same literal'], 'query'); assert.notDeepEqual(document, query);
      assert.deepEqual(index.embed(['same literal'], 'query'), query); assert.equal(index.embeddingRun.operations.at(-1).api_requests, 0);
    });
    check('space drift fails before mixing new query vectors with the index', () => {
      change('drift'); let error;
      try { index.embed(['new query'], 'query'); } catch (e) { error = e; }
      assert.equal(error.code, 'EMBEDDING_SPACE_CHANGED'); assert.equal(error.inference.embedding.operations.at(-1).api_requests, 2);
      change('ok'); assert.ok(index.embed(['new query'], 'query')[0]);
    });
    check('corrupt vectors recompute; a corrupt space invalidates its entire vector cache', () => {
      const db = new DatabaseSync(path.join(cache, 'vectors.sqlite'));
      db.exec("UPDATE api_vectors SET body='damaged'"); index.embed(['first'], 'document'); assert.equal(index.embeddingRun.operations.at(-1).generated, 1);
      db.exec("UPDATE embedding_spaces SET body='damaged'"); index.embed(['first'], 'document'); assert.equal(db.prepare('SELECT count(*) n FROM api_vectors').get().n, 1);
      assert.ok(db.prepare('SELECT count(*) n FROM embedding_calls').get().n >= 6); db.close();
    });
    const settings = { ...api, reranker: rerankerFixture(directory) }, configFile = path.join(directory, 'semantic.json');
    writeFileSync(configFile, JSON.stringify(settings));
    check('API is selected by default and deployment backend selection is rejected', () => {
      const resolved = semanticConfig({ 'semantic-config': configFile }).config;
      assert.equal(providerIdentity(embeddingProvider(resolved)), providerIdentity(api));
      assert.equal(resolved.reranker.backend, 'api');
      assert.throws(() => semanticConfig({ 'semantic-config': configFile, 'embedding-backend': 'local' }));
    });
    const snapshot = fixture(path.join(directory, 'snapshot')), input = path.join(directory, 'batch.json');
    writeFileSync(input, JSON.stringify([{ command: 'similar', options: { text: 'iron' } }, { command: 'similar', options: { text: 'iron', 'embedding-backend': 'api' } }]));
    check('CLI and batch override, metadata and hot cursor stability', () => {
      const args = ['batch', '--snapshot', snapshot, '--semantic-config', configFile, '--embedding-backend', 'api', '--cache-dir', path.join(directory, 'query-cache'), '--input', input, '--bytes', '1000000'];
      const a = runQuery(args), b = runQuery(args); assert.equal(a.error, undefined, JSON.stringify(a.error));
      assert.deepEqual(a.results.map(r => r.discovery.model.backend), ['api', 'api']);
      assert.equal(a.results[0].result_identity, b.results[0].result_identity); assert.equal(b.results[0].inference.embedding.api_requests, 0);
    });
    check('a later reranking failure retains completed embedding accounting', () => {
      const broken = path.join(directory, 'broken-rerank.mjs'); writeFileSync(broken, 'process.exit(1);');
      settings.reranker = { ...rerankerFixture(directory), command: [process.execPath, broken] }; writeFileSync(configFile, JSON.stringify(settings));
      const r = runQuery(['similar', '--text', 'a fresh query', '--snapshot', snapshot, '--semantic-config', configFile,
        '--embedding-backend', 'api', '--cache-dir', path.join(directory, 'query-cache')]);
      assert.equal(r.error.code, 'SEMANTIC_UNAVAILABLE'); assert.equal(r.inference.embedding.api_requests, 2);
    });
    const report = { status: 'passed', type: 'synthetic_embedding_protocol', checks, actual_provider_quality_measured: false };
    writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
  } finally { for (const close of closers) close(); await server.terminate(); }
}
