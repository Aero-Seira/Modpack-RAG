#!/usr/bin/env node
// Direct HTTP transport. No model weights or third-party Node packages are required.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';

let secret = '';
const attempts = [];
const fail = (code, message) => Object.assign(new Error(message), { code });
const redact = value => String(value).replaceAll(secret || '\u0000', '[redacted]').slice(0, 1200);
const integer = (value, fallback, min, max, label) => {
  value ??= fallback;
  if (!Number.isSafeInteger(value) || value < min || value > max) throw fail('INVALID_ARGUMENT', `Invalid ${label}`);
  return value;
};
const numeric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const firstNumber = (...values) => values.map(numeric).find(v => v !== null) ?? null;

function fragments(text, limit) {
  if (Buffer.byteLength(text) <= limit) return [text];
  const chars = [...text], anchor = chars.slice(0, 160).join('');
  const capacity = limit - Buffer.byteLength(anchor) - 1;
  const parts = [];
  let current = '', bytes = 0;
  for (const char of chars.slice(160)) {
    const size = Buffer.byteLength(char);
    if (bytes + size > capacity) { parts.push(anchor + '\n' + current); current = ''; bytes = 0; }
    current += char; bytes += size;
  }
  if (current) parts.push(anchor + '\n' + current);
  return parts;
}

function request(url, body, timeout, agent) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(url, { method: 'POST', agent, headers: {
      Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body), 'Accept-Encoding': 'identity',
    } }, response => {
      const chunks = []; let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) req.destroy(fail('RERANK_API_RESPONSE', 'API response exceeds 16 MiB'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'), elapsed_ms: performance.now() - started }));
    });
    const timer = setTimeout(() => req.destroy(fail('RERANK_API_TIMEOUT', 'API request timed out')), timeout);
    req.on('error', reject);
    req.on('close', () => clearTimeout(timer));
    req.end(body);
  });
}

function usage(response) {
  const billed = response.meta?.billed_units ?? {}, tokens = response.meta?.tokens ?? {}, u = response.usage ?? {};
  const input = firstNumber(billed.input_tokens, tokens.input_tokens, u.input_tokens, u.prompt_tokens);
  const output = firstNumber(billed.output_tokens, tokens.output_tokens, u.output_tokens, u.completion_tokens);
  return { input_tokens: input, output_tokens: output,
    total_tokens: firstNumber(u.total_tokens, input !== null && output !== null ? input + output : null),
    search_units: firstNumber(billed.search_units),
    source: Object.keys(billed).length ? 'meta.billed_units' : Object.keys(tokens).length ? 'meta.tokens' : Object.keys(u).length ? 'usage' : 'unreported' };
}

function cost(config, units) {
  const price = config.pricing;
  if (!price) return { amount: null, currency: null, complete: false, basis: 'price_unconfigured' };
  const input = price.unit === 'total_tokens' ? units.total_tokens : units.input_tokens;
  const amount = input !== null && (price.output_per_million === 0 || units.output_tokens !== null)
    ? (input * price.input_per_million + (units.output_tokens ?? 0) * price.output_per_million) / 1e6 : null;
  return { amount, currency: price.currency, complete: amount !== null && attempts.every(a => a.status === 200 || a.status === 429),
    basis: 'reported_usage_times_configured_price', price_source: price.source, price_checked_at: price.checked_at };
}

async function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const c = input.config;
  if (!c || c.backend !== 'api' || c.api_key || !c.model_id || !c.revision) throw fail('INVALID_ARGUMENT', 'API config requires model_id, cache revision, and an environment/file key reference');
  const url = new URL(c.endpoint);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) || url.username || url.password || url.hash)
    throw fail('INVALID_ARGUMENT', 'API endpoint requires HTTPS (loopback HTTP is supported for tests)');
  if (c.api_key_env) secret = process.env[c.api_key_env]?.trim() ?? '';
  if (!secret && c.api_key_file) {
    try { secret = readFileSync(c.api_key_file, 'utf8').trim(); }
    catch { throw fail('RERANK_API_AUTH', 'Cannot read configured API key file'); }
  }
  if (!secret) throw fail('RERANK_API_AUTH', 'Set the configured API key environment variable or key file');
  if (typeof input.query !== 'string' || !Array.isArray(input.documents) || !input.documents.every(d => typeof d === 'string'))
    throw fail('INVALID_ARGUMENT', 'Reranking requires query and document strings');
  const maxBytes = integer(c.max_document_bytes, 24000, 1024, 1000000, 'max_document_bytes');
  const maxQuery = integer(c.max_query_bytes, 4000, 128, 1000000, 'max_query_bytes');
  if (Buffer.byteLength(input.query + (c.instruction ?? '')) > maxQuery) throw fail('RERANK_API_LIMIT', 'Query and instruction exceed max_query_bytes');
  const docs = [], spans = [];
  for (const document of input.documents) {
    const start = docs.length; docs.push(...fragments(document, maxBytes)); spans.push([start, docs.length]);
  }
  if (!docs.length) return { model_id: c.model_id, revision: c.revision, scores: [], telemetry: { requests: 0, attempts: [], documents: 0 } };
  if (docs.length > integer(c.max_documents, 2000, 1, 100000, 'max_documents'))
    throw fail('RERANK_API_LIMIT', 'Candidate passages exceed max_documents; narrow the search or raise the service-compatible limit');
  const timeout = integer(c.request_timeout_ms, 120000, 100, 600000, 'request_timeout_ms');
  const retries = integer(c.max_retries, 2, 0, 5, 'max_retries');
  const retryBase = integer(c.retry_delay_ms, 500, 0, 10000, 'retry_delay_ms');
  const protocol = c.protocol ?? 'rerank-v1';
  if (!['rerank-v1', 'dashscope'].includes(protocol)) throw fail('INVALID_ARGUMENT', 'Unsupported rerank API protocol');
  const payload = protocol === 'dashscope'
    ? { model: c.model_id, input: { query: input.query, documents: docs }, parameters: { top_n: docs.length, return_documents: false, ...(c.instruction ? { instruct: c.instruction } : {}) } }
    : { model: c.model_id, query: input.query, documents: docs, top_n: docs.length, return_documents: false, ...(c.instruction ? { instruction: c.instruction } : {}) };
  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body) > 32 * 1024 * 1024) throw fail('RERANK_API_LIMIT', 'API request exceeds 32 MiB');
  const agent = url.protocol === 'https:' ? new https.Agent({ keepAlive: true }) : new http.Agent({ keepAlive: true });
  let result;
  try {
    for (let attempt = 0; attempt <= retries; attempt++) {
      const start = performance.now();
      let response;
      try { response = await request(url, body, timeout, agent); }
      catch (error) {
        attempts.push({ status: null, elapsed_ms: performance.now() - start, error: error.code ?? 'NETWORK_ERROR' });
        if (attempt === retries) throw fail(error.code === 'RERANK_API_TIMEOUT' ? error.code : 'RERANK_API_NETWORK', redact(error.message));
        await delay(retryBase * 2 ** attempt); continue;
      }
      attempts.push({ status: response.status, elapsed_ms: response.elapsed_ms,
        request_id: response.headers['x-siliconcloud-trace-id'] ?? response.headers['x-request-id'] ?? null });
      if ([429, 500, 502, 503, 504].includes(response.status) && attempt < retries) {
        const header = response.headers['retry-after'];
        const seconds = Number(header);
        const requested = header ? Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now() : 0;
        await delay(Math.min(30000, Math.max(retryBase * 2 ** attempt, requested || 0))); continue;
      }
      if (response.status !== 200) {
        let message = '';
        try { const error = JSON.parse(response.body); message = error.message ?? error.error?.message ?? ''; } catch { /* HTML bodies are not useful diagnostics. */ }
        throw fail([401, 403].includes(response.status) ? 'RERANK_API_AUTH' : response.status === 429 ? 'RERANK_API_RATE_LIMIT' : 'RERANK_API_HTTP', `API HTTP ${response.status}: ${redact(message)}`);
      }
      try { result = JSON.parse(response.body); } catch { throw fail('RERANK_API_RESPONSE', 'API returned invalid JSON'); }
      break;
    }
  } finally { agent.destroy(); }
  if (result.model && result.model !== c.model_id) throw fail('RERANK_API_RESPONSE', 'API reported an unexpected model');
  const rows = protocol === 'dashscope' ? result.output?.results : result.results;
  if (!Array.isArray(rows) || rows.length !== docs.length) throw fail('RERANK_API_RESPONSE', 'API must return a score for every candidate passage');
  const values = new Array(docs.length), seen = new Set();
  for (const row of rows) {
    if (!Number.isInteger(row.index) || row.index < 0 || row.index >= docs.length || seen.has(row.index) || typeof row.relevance_score !== 'number' || !Number.isFinite(row.relevance_score))
      throw fail('RERANK_API_RESPONSE', 'API returned invalid or duplicate indices/scores');
    seen.add(row.index); values[row.index] = row.relevance_score;
  }
  const units = usage(result);
  return { model_id: c.model_id, revision: c.revision, scores: spans.map(([a, b]) => Math.max(...values.slice(a, b))),
    telemetry: { requests: attempts.length, attempts, documents: input.documents.length, passages: docs.length,
      request_id: result.id ?? result.request_id ?? null, reported_model: result.model ?? null,
      remote_model_version: result.model_version ?? null, transport: 'direct', usage: units, estimated_cost: cost(c, units) } };
}

try { process.stdout.write(JSON.stringify(await main()) + '\n'); }
catch (error) {
  process.stdout.write(JSON.stringify({ error: { code: error.code?.startsWith('RERANK_') || error.code === 'INVALID_ARGUMENT' ? error.code : 'RERANK_API_ERROR',
    message: redact(error.message) }, telemetry: { requests: attempts.length, attempts, cost_unknown: attempts.some(a => a.status !== 429) } }) + '\n');
  process.exitCode = 1;
}
