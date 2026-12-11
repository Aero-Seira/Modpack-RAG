import { existsSync, mkdirSync, readFileSync, mkdtempSync, writeFileSync, openSync, closeSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Query, Options } from "./query";
import { canonical, hash, fileHash, QueryError } from "./common";
import { workspaceFile } from "./workspace";
const { DatabaseSync } = require("node:sqlite");

function runProvider(command: string[], request: unknown, timeout = 600000) {
  // A finite input file guarantees EOF even when the host retains an inherited pipe handle.
  const directory = mkdtempSync(path.join(os.tmpdir(), "modpack-rag-model-"));
  let input: number | undefined;
  try {
    const file = path.join(directory, "request.json");
    writeFileSync(file, JSON.stringify(request), { mode: 0o600 });
    input = openSync(file, "r");
    return spawnSync(command[0], command.slice(1), {
      stdio: [input, "pipe", "pipe"], encoding: "utf8", maxBuffer: 128 * 1024 * 1024,
      timeout, windowsHide: true,
    });
  } finally {
    if (input !== undefined) closeSync(input);
    rmSync(directory, { recursive: true, force: true });
  }
}

export interface SemanticConfig {
  format: string;
  command: string[];
  model_id: string;
  revision: string;
  dimensions: number;
  query_prefix: string;
  document_prefix: string;
  [name: string]: any;
}
export function providerIdentity(provider: any): string {
  return hash(canonical({ config: provider, worker_files: provider.command.slice(1).filter((p: string) => existsSync(p)).map((p: string) => ({ path: p, sha256: fileHash(p) })) }));
}
export function embeddingProvider(config: any): SemanticConfig {
  const { reranker, rerankers, default_reranker, api_validation, embedders, default_embedding, embedding_validation, ...embedding } = config;
  return embedding;
}
export function semanticConfig(options: Options): { config: SemanticConfig; file: string } | null {
  const workspace = workspaceFile(options.workspace);
  const explicit = options["semantic-config"] ?? process.env.MODPACK_RAG_SEMANTIC_CONFIG ?? process.env.MODPACK_DATA_SEMANTIC_CONFIG;
  const roots = [
    options.workspace ?? process.cwd(),
    ...(workspace ? [path.dirname(path.dirname(workspace))] : []),
    path.resolve(__dirname, "../../../.."),
  ];
  const candidates = roots.flatMap(root => [
    path.resolve(root, ".modpack-rag/semantic.json"),
    path.resolve(root, ".modpack-data/semantic.json"),
  ]);
  const candidate = explicit ?? candidates.find(file => existsSync(file));
  if (!candidate) return null;
  const file = path.resolve(candidate);
  if (!existsSync(file)) throw new QueryError("SEMANTIC_UNAVAILABLE", "Semantic configuration not found: " + file);
  let config: SemanticConfig;
  try { config = JSON.parse(readFileSync(file, "utf8")); } catch (e: any) {
    throw new QueryError("INVALID_ARGUMENT", "Invalid semantic configuration: " + e.message);
  }
  for (const name of ["embedding-backend", "rerank-backend"])
    if (options[name] && options[name] !== "api")
      throw new QueryError("INVALID_ARGUMENT", "Semantic inference uses API; configure tools/semantic/setup-api.mjs");
  // Read previously installed API profiles while discarding retired deployment settings.
  if (config.embedders?.api) config = { ...config.embedders.api, format: config.format,
    reranker: config.rerankers?.api ?? config.reranker };
  else if (config.rerankers?.api) config = { ...embeddingProvider(config), reranker: config.rerankers.api };
  if (config.backend !== "api" || config.reranker && config.reranker.backend !== "api")
    throw new QueryError("INVALID_ARGUMENT", "Configure API embedding and reranking with tools/semantic/setup-api.mjs");
  if (!["modpack-rag.semantic.v1", "modpack-data.semantic.v1"].includes(config.format) || !Array.isArray(config.command) || !config.command.length ||
      !config.command.every(s => typeof s === "string" && s.length) ||
      !config.model_id || !config.revision || !Number.isSafeInteger(config.dimensions) || config.dimensions < 1 || config.dimensions > 65536 ||
      typeof config.query_prefix !== "string" || typeof config.document_prefix !== "string")
    throw new QueryError("INVALID_ARGUMENT", "Semantic config requires command, model_id/revision, dimensions and query/document prefixes");
  if (config.reranker && (!Array.isArray(config.reranker.command) || !config.reranker.command.length ||
      !config.reranker.command.every((s: any) => typeof s === "string" && s.length) || !config.reranker.model_id || !config.reranker.revision))
    throw new QueryError("INVALID_ARGUMENT", "Reranker config requires command and model_id/revision");
  for (const provider of [config, config.reranker].filter(Boolean))
    if (provider.timeout_ms !== undefined && (!Number.isSafeInteger(provider.timeout_ms) || provider.timeout_ms < 100 || provider.timeout_ms > 3600000))
      throw new QueryError("INVALID_ARGUMENT", "Model timeout_ms must be an integer from 100 to 3600000");
  const reranker = config.reranker;
  if (config.backend === "api") {
    if (!["dashscope", "openai"].includes(config.protocol ?? "dashscope"))
      throw new QueryError("INVALID_ARGUMENT", "Unsupported embedding protocol");
    if (config.api_key || typeof config.endpoint !== "string" || !(config.api_key_env || config.api_key_file))
      throw new QueryError("INVALID_ARGUMENT", "API embedding requires endpoint and an environment/file key reference");
    const price = config.pricing;
    if (price && (typeof price.input_per_million !== "number" || !Number.isFinite(price.input_per_million) || price.input_per_million < 0 ||
      price.unit !== "total_tokens" || price.output_per_million !== 0 || !price.currency || !price.source || !price.checked_at))
      throw new QueryError("INVALID_ARGUMENT", "Embedding pricing requires a total_tokens input rate, zero output rate, currency, source and date");
  }
  if (reranker?.backend === "api") {
    if (reranker.api_key || typeof reranker.endpoint !== "string" || !(reranker.api_key_env || reranker.api_key_file))
      throw new QueryError("INVALID_ARGUMENT", "API reranker requires endpoint and an environment/file key reference");
    if ((reranker.identity_weight ?? 0) !== 0)
      throw new QueryError("INVALID_ARGUMENT", "API reranking uses one joint request; identity_weight must be zero");
    if (reranker.cache_ttl_ms !== undefined && (!Number.isSafeInteger(reranker.cache_ttl_ms) || reranker.cache_ttl_ms < 0 || reranker.cache_ttl_ms > 2592000000))
      throw new QueryError("INVALID_ARGUMENT", "API cache_ttl_ms must be from 0 to 2592000000");
    const price = reranker.pricing;
    if (price && (![price.input_per_million, price.output_per_million].every(n => typeof n === "number" && Number.isFinite(n) && n >= 0) ||
      !["input_tokens", "total_tokens"].includes(price.unit) || !price.currency || !price.source || !price.checked_at))
      throw new QueryError("INVALID_ARGUMENT", "Pricing requires currency, token unit, finite rates, source and checked_at");
  }
  return { config, file };
}

export function validateVector(value: unknown, dimensions: number): number[] {
  if (!Array.isArray(value) || value.length !== dimensions || !value.every(v => typeof v === "number" && Number.isFinite(v)))
    throw new QueryError("SEMANTIC_INVALID_VECTOR", "Embedding has invalid dimensions or non-finite values");
  const length = Math.sqrt(value.reduce((n, v) => n + v * v, 0));
  if (!Number.isFinite(length) || length < 1e-12)
    throw new QueryError("SEMANTIC_INVALID_VECTOR", "Embedding must have a finite non-zero norm");
  return Math.abs(length - 1) < 1e-12 ? value : value.map(v => v / length);
}

// Match the worker's UTF-8 splitting budget without discarding any selected document text.
export function apiCandidateCount(documents: string[], config: any): number {
  const limit = config.max_document_bytes ?? 24000, maximum = config.max_documents ?? 2000;
  if (!Number.isSafeInteger(limit) || limit < 1024 || limit > 1000000 || !Number.isSafeInteger(maximum) || maximum < 1 || maximum > 100000)
    throw new QueryError("INVALID_ARGUMENT", "Invalid API document budget");
  let used = 0, selected = 0;
  for (const document of documents) {
    let count = 1;
    if (Buffer.byteLength(document) > limit) {
      const chars = [...document], capacity = limit - Buffer.byteLength(chars.slice(0, 160).join("")) - 1;
      let bytes = 0;
      for (const char of chars.slice(160)) {
        const size = Buffer.byteLength(char);
        if (bytes + size > capacity) { count++; bytes = 0; }
        bytes += size;
      }
    }
    if (used + count > maximum) break;
    used += count; selected++;
  }
  if (!selected && documents.length) throw new QueryError("RERANK_API_LIMIT", "The first candidate alone exceeds the service passage limit");
  return selected;
}

export class SemanticIndex {
  readonly identity: string;
  readonly rerankerIdentity: string | null;
  readonly rerankerBackend = "api";
  rerankRun: any = null;
  readonly embeddingBackend = "api";
  private embeddingOperations: any[] = [];
  get embeddingRun(): any {
    const operations = this.embeddingOperations;
    return { backend: this.embeddingBackend, model_identity: this.identity, operations,
      elapsed_ms: operations.reduce((n, op) => n + op.elapsed_ms, 0),
      api_requests: operations.every(op => op.api_requests !== null) ? operations.reduce((n, op) => n + op.api_requests, 0) : null,
      api_cost: { amount: operations.every(op => op.api_cost.amount !== null) ? operations.reduce((n, op) => n + op.api_cost.amount, 0) : null,
        currency: this.config.pricing?.currency ?? null, complete: operations.every(op => op.api_cost.complete) } };
  }
  private db: any;
  generated = 0;
  reused = 0;
  constructor(query: Query, public config: SemanticConfig, options: Options) {
    const { reranker } = config, embedding = embeddingProvider(config);
    this.identity = providerIdentity(embedding);
    this.rerankerIdentity = reranker ? providerIdentity(reranker) : null;
    const directory = options["cache-dir"] ?? path.join(os.tmpdir(), "modpack-rag-cache");
    mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(path.join(directory, "vectors.sqlite"));
    this.db.exec("PRAGMA busy_timeout=10000");
    this.db.exec("CREATE TABLE IF NOT EXISTS rerank_batches (id TEXT PRIMARY KEY, body TEXT NOT NULL, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL)");
    this.db.exec("CREATE TABLE IF NOT EXISTS inference_calls (id TEXT PRIMARY KEY, model_identity TEXT NOT NULL, query_sha256 TEXT NOT NULL, created_at INTEGER NOT NULL, body TEXT NOT NULL)");
    this.db.exec("CREATE TABLE IF NOT EXISTS api_vectors (id TEXT PRIMARY KEY, model_identity TEXT NOT NULL, body TEXT NOT NULL, sha256 TEXT NOT NULL); CREATE INDEX IF NOT EXISTS api_vectors_model ON api_vectors(model_identity)");
    this.db.exec("CREATE TABLE IF NOT EXISTS embedding_spaces (model_identity TEXT PRIMARY KEY,body TEXT NOT NULL,sha256 TEXT NOT NULL)");
    this.db.exec("CREATE TABLE IF NOT EXISTS embedding_calls (id TEXT PRIMARY KEY,model_identity TEXT NOT NULL,input_sha256 TEXT NOT NULL,created_at INTEGER NOT NULL,body TEXT NOT NULL)");
    query.snapshot.onClose(() => this.db.close());
  }
  embed(texts: string[], mode: "query" | "document"): number[][] {
    const started = performance.now(), beforeGenerated = this.generated, beforeReused = this.reused;
    const op: any = { mode, texts: texts.length, generated: 0, reused: 0, elapsed_ms: 0, api_requests: 0,
      usage: { total_tokens: 0 }, api_cost: { amount: 0, currency: this.config.pricing?.currency ?? null, complete: true }, call_ids: [] };
    this.embeddingOperations.push(op);
    const finish = () => { op.generated = this.generated - beforeGenerated; op.reused = this.reused - beforeReused; op.elapsed_ms = performance.now() - started; };
    try {
    const prefix = mode === "query" ? this.config.query_prefix : this.config.document_prefix;
    const ids = texts.map(text => hash(canonical({ model: this.identity, text: prefix + text, mode })));
    if (!this.readSpace()) {
      this.db.prepare("DELETE FROM api_vectors WHERE model_identity=?").run(this.identity);
      this.db.prepare("DELETE FROM embedding_spaces WHERE model_identity=?").run(this.identity);
    }
    const vectors = new Map<string, number[]>();
    const pending = new Map<string, string>();
    const select = this.db.prepare("SELECT body,sha256 FROM api_vectors WHERE id=?");
    for (let i = 0; i < ids.length; i++) {
      if (vectors.has(ids[i]) || pending.has(ids[i])) continue;
      const row = select.get(ids[i]);
      if (row && hash(row.body) === row.sha256) {
        try { vectors.set(ids[i], validateVector(JSON.parse(row.body), this.config.dimensions)); this.reused++; continue; } catch { /* Recompute corrupted entry. */ }
      }
      pending.set(ids[i], prefix + texts[i]);
    }
    // Bound IPC size; each provider process may batch internally without changing ordering.
    const entries = [...pending.entries()];
    for (let begin = 0; begin < entries.length; begin += 512) {
      const batch = entries.slice(begin, begin + 512);
      const child = runProvider(this.config.command, { config: embeddingProvider(this.config), texts: batch.map(([, text]) => text), mode }, this.config.timeout_ms);
      {
        let response: any; try { response = JSON.parse(child.stdout || "{}"); } catch { response = {}; }
        const callId = randomUUID(), metrics = { ...response.telemetry, call_id: callId, mode };
        this.db.prepare("INSERT INTO embedding_calls VALUES (?,?,?,?,?)").run(callId, this.identity, hash(canonical({ mode, batch })), Date.now(), JSON.stringify(metrics));
        op.call_ids.push(callId);
        op.api_requests = metrics.requests === undefined || op.api_requests === null ? null : op.api_requests + metrics.requests;
        const cost = metrics.estimated_cost;
        op.api_cost.amount = cost?.amount === undefined || cost.amount === null || op.api_cost.amount === null ? null : op.api_cost.amount + cost.amount;
        op.api_cost.complete = op.api_cost.complete && cost?.complete === true;
        op.usage.total_tokens = metrics.usage?.total_tokens === undefined || metrics.usage.total_tokens === null || op.usage.total_tokens === null ? null : op.usage.total_tokens + metrics.usage.total_tokens;
        if (response.model_id === this.config.model_id && response.revision === this.config.revision && Array.isArray(response.vectors) && response.vectors.length === batch.length) {
          const values = response.vectors.map((v: any) => v === null && response.error ? null : validateVector(v, this.config.dimensions));
          if (values.some(Boolean)) {
            if (!Array.isArray(response.space_vectors) || response.space_vectors.length !== 2) throw new QueryError("SEMANTIC_INVALID_VECTOR", "API embeddings require document-space anchors");
            const space = response.space_vectors.map((v: any) => validateVector(v, this.config.dimensions));
            this.db.exec("BEGIN IMMEDIATE");
            try {
              const previous = this.readSpace();
              if (previous && space.some((v: number[], i: number) => cosine(v, previous[i]) < (this.config.anchor_min_cosine ?? .9999)))
                throw new QueryError("EMBEDDING_SPACE_CHANGED", "Cloud embedding space changed; select a new cache revision and rebuild semantic-index");
              const body = JSON.stringify(previous ?? space);
              this.db.prepare("INSERT OR REPLACE INTO embedding_spaces VALUES (?,?,?)").run(this.identity, body, hash(body));
              const insert = this.db.prepare("INSERT OR REPLACE INTO api_vectors VALUES (?,?,?,?)");
              for (let i = 0; i < values.length; i++) if (values[i]) {
                const body = JSON.stringify(values[i]); insert.run(batch[i][0], this.identity, body, hash(body)); vectors.set(batch[i][0], values[i]); this.generated++;
              }
              this.db.exec("COMMIT");
            } catch (error) { this.db.exec("ROLLBACK"); throw error; }
          }
        } else if (!response.error) throw new QueryError("SEMANTIC_INVALID_VECTOR", "API embedding model identity or response count mismatch");
        if (response.error) throw new QueryError(response.error.code ?? "SEMANTIC_UNAVAILABLE", response.error.message ?? "Embedding API failed");
        if (child.error || child.status !== 0) throw new QueryError("SEMANTIC_UNAVAILABLE", "Embedding API worker failed: " + (child.error?.message ?? child.stderr.slice(-1000)));
        continue;
      }
    }
    return ids.map(id => vectors.get(id)!);
    } catch (error: any) {
      finish();
      if (error instanceof QueryError) { error.inference = { ...error.inference, embedding: this.embeddingRun }; throw error; }
      throw error;
    } finally { finish(); }
  }
  private readSpace(): number[][] | null {
    const row = this.db.prepare("SELECT body,sha256 FROM embedding_spaces WHERE model_identity=?").get(this.identity);
    if (!row || hash(row.body) !== row.sha256) return null;
    try { const values = JSON.parse(row.body); return Array.isArray(values) && values.length === 2 ? values.map(v => validateVector(v, this.config.dimensions)) : null; }
    catch { return null; }
  }
  rerank(text: string, documents: string[]): number[] {
    try { return this.rerankApi(text, documents); }
    catch (error: any) {
      if (error instanceof QueryError) error.inference = { ...error.inference, embedding: this.embeddingRun };
      throw error;
    }
  }
  private rerankApi(text: string, documents: string[]): number[] {
    const config = this.config.reranker, started = performance.now();
    if (!config) throw new QueryError("SEMANTIC_UNAVAILABLE", "API reranker is not configured");
    if (!documents.length) {
      this.rerankRun = { backend: "api", cache_hit: false, cache_scope: "request", documents: 0, api_requests: 0,
        elapsed_ms: performance.now() - started, api_cost: { amount: 0, currency: config.pricing?.currency ?? null, complete: true } };
      return [];
    }
    // API scores may depend on the request cohort. Never mix per-document cache entries.
    const id = hash(canonical({ model: this.rerankerIdentity, query: text, documents }));
    const row = this.db.prepare("SELECT body,sha256,created_at FROM rerank_batches WHERE id=?").get(id);
    const valid = (value: any) => value?.model_id === config.model_id && value.revision === config.revision &&
      Array.isArray(value.scores) && value.scores.length === documents.length && value.scores.every((n: any) => typeof n === "number" && Number.isFinite(n));
    if (row && hash(row.body) === row.sha256 && Date.now() >= row.created_at && Date.now() - row.created_at < (config.cache_ttl_ms ?? 86400000)) {
      try {
        const cached = JSON.parse(row.body);
        if (valid(cached)) {
          this.rerankRun = { backend: "api", cache_hit: true, cache_scope: "request", documents: documents.length,
            api_requests: 0, elapsed_ms: performance.now() - started, cached_at: new Date(row.created_at).toISOString(),
            original_request_id: cached.telemetry?.request_id ?? null,
            api_cost: { amount: 0, currency: config.pricing?.currency ?? null, complete: true } };
          return cached.scores;
        }
      } catch { /* Recompute the entire damaged cohort. */ }
    }
    const callId = randomUUID();
    const child = runProvider(config.command, { config, query: text, documents }, config.timeout_ms);
    let response: any;
    try { response = JSON.parse(child.stdout || "{}"); } catch { response = {}; }
    this.rerankRun = { backend: "api", cache_hit: false, cache_scope: "request", call_id: callId,
      documents: documents.length, elapsed_ms: performance.now() - started,
      api_requests: response.telemetry?.requests ?? null, api_cost: response.telemetry?.estimated_cost ?? { amount: null, currency: config.pricing?.currency ?? null, complete: false },
      ...response.telemetry };
    this.db.prepare("INSERT INTO inference_calls VALUES (?,?,?,?,?)").run(callId, this.rerankerIdentity, hash(text), Date.now(), JSON.stringify(this.rerankRun));
    if (response.error) throw new QueryError(response.error.code ?? "SEMANTIC_UNAVAILABLE", response.error.message ?? "API reranking failed", { rerank: this.rerankRun });
    if (child.error || child.status !== 0)
      throw new QueryError("SEMANTIC_UNAVAILABLE", "API worker failed: " + (child.error?.message ?? child.stderr.slice(-1000)), { rerank: this.rerankRun });
    if (!valid(response)) throw new QueryError("SEMANTIC_INVALID_SCORE", "API reranker model identity, count or scores are invalid", { rerank: this.rerankRun });
    const body = JSON.stringify(response);
    this.db.prepare("INSERT OR REPLACE INTO rerank_batches VALUES (?,?,?,?)").run(id, body, hash(body), Date.now());
    return response.scores;
  }
}

export function cosine(a: number[], b: number[]): number {
  return a.reduce((sum, value, i) => sum + value * b[i], 0);
}
