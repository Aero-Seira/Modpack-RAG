#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';

// These document-mode canaries accompany every request, including a probe before query encoding.
// They detect incompatible server-side embedding changes even when the model alias is unchanged.
const anchors = ['Minecraft item identity: minecraft:iron_ingot. Iron Ingot. 铁锭. Refined metal used in crafting.',
  'Minecraft item identity: minecraft:apple. Apple. 苹果. A fruit that can be eaten.'];
let secret = '', telemetry = { transport: 'direct', requests: 0, attempts: [], batches: [] };
let resultVectors = [], spaceVectors = null, identity = {};
const fail = (code, message) => Object.assign(new Error(message), { code });
const redact = value => String(value).replaceAll(secret || '\u0000', '[redacted]').slice(0, 1200);
const integer = (n, fallback, min, max, name) => {
  n ??= fallback;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw fail('INVALID_ARGUMENT', 'Invalid ' + name);
  return n;
};
const normalize = (v, dimensions) => {
  if (!Array.isArray(v) || v.length !== dimensions || !v.every(n => typeof n === 'number' && Number.isFinite(n)))
    throw fail('EMBEDDING_API_RESPONSE', 'Invalid embedding dimensions or values');
  const norm = Math.sqrt(v.reduce((sum, n) => sum + n * n, 0));
  if (!Number.isFinite(norm) || norm < 1e-12) throw fail('EMBEDDING_API_RESPONSE', 'Embedding has zero or invalid norm');
  return v.map(n => n / norm);
};
const dot = (a, b) => a.reduce((s, n, i) => s + n * b[i], 0);

function chunks(text, limit) {
  const rows = []; let part = '', size = 0;
  for (const char of text) {
    const bytes = Buffer.byteLength(char);
    if (size + bytes > limit) { rows.push({ text: part, weight: size }); part = ''; size = 0; }
    part += char; size += bytes;
  }
  rows.push({ text: part, weight: Math.max(size, 1) }); return rows;
}
function request(url, payload, timeout, agent) {
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', agent, headers: {
      Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Accept-Encoding': 'identity',
    } }, res => {
      const parts = []; let bytes = 0;
      res.on('data', part => { bytes += part.length; if (bytes > 32 * 1024 * 1024) req.destroy(fail('EMBEDDING_API_RESPONSE', 'Response exceeds 32 MiB')); else parts.push(part); });
      res.on('error', reject); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') }));
    });
    const timer = setTimeout(() => req.destroy(fail('EMBEDDING_API_TIMEOUT', 'Embedding API request timed out')), timeout);
    req.on('error', reject); req.on('close', () => clearTimeout(timer)); req.end(body);
  });
}

async function main() {
  const { config: c, texts, mode } = JSON.parse(readFileSync(0, 'utf8'));
  identity = { model_id: c?.model_id, revision: c?.revision };
  if (c?.backend !== 'api' || c.api_key || !c.model_id || !c.revision || !Array.isArray(texts) || !texts.every(t => typeof t === 'string' && t.length) || !['document', 'query'].includes(mode))
    throw fail('INVALID_ARGUMENT', 'Embedding requires API config, non-empty strings, and query/document mode');
  const protocol = c.protocol ?? 'dashscope';
  if (!['openai', 'dashscope'].includes(protocol)) throw fail('INVALID_ARGUMENT', 'Unsupported embedding protocol');
  const url = new URL(c.endpoint);
  if (url.username || url.password || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))))
    throw fail('INVALID_ARGUMENT', 'Embedding endpoint requires HTTPS (loopback HTTP supports tests)');
  if (c.api_key_env) secret = process.env[c.api_key_env]?.trim() ?? '';
  if (!secret && c.api_key_file) try { secret = readFileSync(c.api_key_file, 'utf8').trim(); } catch { throw fail('EMBEDDING_API_AUTH', 'Cannot read configured key file'); }
  if (!secret) throw fail('EMBEDDING_API_AUTH', 'Set the configured API key environment variable or file');
  const dimensions = integer(c.dimensions, 1024, 1, 65536, 'dimensions');
  const limit = integer(c.max_text_bytes, 64000, 1024, 1000000, 'max_text_bytes');
  const batchBytes = integer(c.max_batch_bytes, 96000, limit + 1024, 4000000, 'max_batch_bytes');
  const batchSize = integer(c.batch_size, 20, 3, 100, 'batch_size');
  const concurrency = integer(c.concurrency, 4, 1, 16, 'concurrency');
  const retries = integer(c.max_retries, 2, 0, 5, 'max_retries');
  const timeout = integer(c.request_timeout_ms, 120000, 100, 600000, 'request_timeout_ms');
  const retryBase = integer(c.retry_delay_ms, 500, 0, 10000, 'retry_delay_ms');
  const tolerance = c.anchor_min_cosine ?? .9999;
  if (typeof tolerance !== 'number' || tolerance < .99 || tolerance > 1) throw fail('INVALID_ARGUMENT', 'Invalid anchor_min_cosine');
  if (typeof (c.instruction ?? '') !== 'string' || Buffer.byteLength(c.instruction ?? '') > 2000) throw fail('INVALID_ARGUMENT', 'Embedding instruction exceeds 2000 bytes');
  const agent = url.protocol === 'https:' ? new https.Agent({ keepAlive: true, maxSockets: concurrency }) : new http.Agent({ keepAlive: true, maxSockets: concurrency });
  const fragments = [], spans = [];
  for (const text of texts) { const start = fragments.length; fragments.push(...chunks(text, limit)); spans.push([start, fragments.length]); }
  const encoded = new Array(fragments.length), batches = []; let batch = [], bytes = 0;
  const overhead = anchors.reduce((n, t) => n + Buffer.byteLength(t), 0);
  for (let i = 0; i < fragments.length; i++) {
    const size = Buffer.byteLength(fragments[i].text) + (mode === 'query' ? Buffer.byteLength(c.instruction ?? '') : 0);
    if (batch.length && (batch.length >= batchSize - (mode === 'document' ? anchors.length : 0) || bytes + size + overhead > batchBytes)) { batches.push(batch); batch = []; bytes = 0; }
    batch.push(i); bytes += size;
  }
  if (batch.length) batches.push(batch);
  const call = async (input, textType, number) => {
    const payload = protocol === 'openai'
      ? { model: c.model_id, input, ...(c.send_dimensions !== false && c.dimensions ? { dimensions } : {}) }
      : { model: c.model_id, input: { texts: input }, parameters: { dimension: dimensions, output_type: 'dense', text_type: textType,
      ...(textType === 'query' && c.instruction ? { instruct: c.instruction } : {}) } };
    let response;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const start = performance.now(); telemetry.requests++;
      let r;
      try { r = await request(url, payload, timeout, agent); }
      catch (error) {
        telemetry.attempts.push({ batch: number, status: null, elapsed_ms: performance.now() - start, error: error.code ?? 'NETWORK_ERROR' });
        if (attempt === retries) throw fail(error.code === 'EMBEDDING_API_TIMEOUT' ? error.code : 'EMBEDDING_API_NETWORK', redact(error.message));
        await delay(retryBase * 2 ** attempt); continue;
      }
      const attemptRecord = { batch: number, status: r.status, elapsed_ms: performance.now() - start, request_id: r.headers['x-request-id'] ?? null };
      telemetry.attempts.push(attemptRecord);
      if ((r.status === 429 || r.status >= 500 && r.status < 600) && attempt < retries) {
        const header = r.headers['retry-after'], seconds = Number(header);
        const requested = header ? Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now() : 0;
        await delay(Math.min(30000, Math.max(retryBase * 2 ** attempt, requested || 0))); continue;
      }
      if (r.status !== 200) {
        let message = ''; try { const parsed = JSON.parse(r.text); message = parsed.message ?? parsed.error?.message ?? ''; } catch { /* Ignore non-JSON error bodies. */ }
        throw fail([401, 403].includes(r.status) ? 'EMBEDDING_API_AUTH' : r.status === 429 ? 'EMBEDDING_API_RATE_LIMIT' : 'EMBEDDING_API_HTTP', 'API HTTP ' + r.status + ': ' + redact(message));
      }
      try { response = JSON.parse(r.text); } catch { throw fail('EMBEDDING_API_RESPONSE', 'API returned invalid JSON'); }
      const tokens = response.usage?.total_tokens ?? (protocol === 'openai' ? response.usage?.prompt_tokens : null);
      telemetry.batches.push({ batch: number, mode: textType, texts: input.length, request_id: response.request_id ?? response.id ?? null,
        total_tokens: typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 ? tokens : null });
      if (response.model && response.model !== c.model_id) throw fail('EMBEDDING_API_RESPONSE', 'API reported an unexpected model');
      break;
    }
    const rows = protocol === 'openai' ? response.data : response.output?.embeddings;
    if (!Array.isArray(rows) || rows.length !== input.length) throw fail('EMBEDDING_API_RESPONSE', 'API must return every input embedding');
    const values = new Array(input.length), seen = new Set();
    for (const row of rows) {
      const index = protocol === 'openai' ? row?.index : row?.index ?? row?.text_index;
      if (!Number.isInteger(index) || index < 0 || index >= input.length || seen.has(index)) throw fail('EMBEDDING_API_RESPONSE', 'Invalid or duplicate embedding index');
      seen.add(index); values[index] = normalize(row.embedding, dimensions);
    }
    return values;
  };
  const checkSpace = values => {
    if (spaceVectors && values.some((v, i) => dot(v, spaceVectors[i]) < tolerance)) throw fail('EMBEDDING_SPACE_CHANGED', 'Cloud embedding space changed during encoding; use a new revision and rebuild the index');
    spaceVectors ??= values;
  };
  let failure = null;
  try {
    if (texts.length && mode === 'query') checkSpace(await call(anchors, 'document', 'space-probe'));
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, async () => {
      while (!failure && cursor < batches.length) {
        const number = cursor++, indices = batches[number];
        try {
          const values = await call([...(mode === 'document' ? anchors : []), ...indices.map(i => fragments[i].text)], mode, number);
          if (mode === 'document') checkSpace(values.splice(0, anchors.length));
          for (let j = 0; j < indices.length; j++) encoded[indices[j]] = values[j];
        } catch (error) { failure ??= error; }
      }
    }));
  } catch (error) { failure ??= error; }
  finally { agent.destroy(); }
  resultVectors = spans.map(([a, b]) => {
    if (encoded.slice(a, b).filter(Boolean).length !== b - a) return null;
    const sum = new Array(dimensions).fill(0);
    for (let i = a; i < b; i++) for (let j = 0; j < dimensions; j++) sum[j] += encoded[i][j] * fragments[i].weight;
    return normalize(sum, dimensions);
  });
  const allUsage = telemetry.batches.every(b => b.total_tokens !== null);
  const units = allUsage ? telemetry.batches.reduce((n, b) => n + b.total_tokens, 0) : null;
  const pricing = c.pricing;
  const amount = pricing && units !== null ? units * pricing.input_per_million / 1e6 : null;
  const complete = amount !== null && telemetry.attempts.every(a => a.status === 200 || a.status === 429) &&
    telemetry.batches.length === telemetry.attempts.filter(a => a.status === 200).length;
  telemetry = { ...telemetry, mode, texts: texts.length, fragments: fragments.length, completed_texts: resultVectors.filter(Boolean).length,
    usage: { total_tokens: units }, estimated_cost: { amount, currency: pricing?.currency ?? null, complete,
      basis: pricing ? 'reported_usage_times_configured_price' : 'price_unconfigured', price_source: pricing?.source ?? null, price_checked_at: pricing?.checked_at ?? null } };
  if (failure) throw failure;
  return { model_id: c.model_id, revision: c.revision, vectors: resultVectors, space_vectors: spaceVectors, telemetry };
}
try { process.stdout.write(JSON.stringify(await main()) + '\n'); }
catch (error) {
  process.stdout.write(JSON.stringify({ ...identity, error: { code: error.code?.startsWith('EMBEDDING_') || error.code === 'INVALID_ARGUMENT' ? error.code : 'EMBEDDING_API_ERROR', message: redact(error.message) },
    vectors: error.code === 'EMBEDDING_SPACE_CHANGED' ? [] : resultVectors, space_vectors: spaceVectors, telemetry }) + '\n');
  process.exitCode = 1;
}
