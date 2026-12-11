#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const options = ['output', 'from', 'provider', 'base-url', 'key-file', 'key-env', 'embedding-model', 'dimensions',
  'rerank-model', 'rerank-base-url', 'rerank-endpoint', 'rerank-path', 'rerank-protocol', 'embedding-pricing', 'rerank-pricing'];
const help = `node tools/semantic/setup-api.mjs --output <semantic.json> [--provider openai|dashscope]
  [--from <existing.json>] [--base-url <https://host>] [--key-file <file>] [--key-env <name>]
  [--embedding-model <id>] [--dimensions <int>] [--embedding-pricing <JSON file>]
  [--no-rerank] [--rerank-model <id>] [--rerank-base-url <https://host>] [--rerank-path <path>]
  [--rerank-endpoint <https://host/path>] [--rerank-protocol rerank-v1|dashscope] [--rerank-pricing <JSON file>]`;
const flags = {};
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === '--help') { console.log(help); process.exit(0); }
  if (arg === '--no-rerank') { flags['no-rerank'] = true; continue; }
  if (!arg.startsWith('--') || !options.includes(arg.slice(2)) || !process.argv[i + 1] || process.argv[i + 1].startsWith('--')) throw Error(help);
  flags[arg.slice(2)] = process.argv[++i];
}
function httpsAddress(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw Error('Use an HTTPS service address without credentials or query parameters');
  return url;
}
if (!flags.output) throw Error(help);
const output = path.resolve(flags.output);
if (existsSync(output)) throw Error('Output exists; choose a new configuration path');
const old = flags.from ? JSON.parse(readFileSync(flags.from, 'utf8')) : null;
if (old && !['modpack-rag.semantic.v1', 'modpack-data.semantic.v1'].includes(old.format)) throw Error('Unsupported semantic configuration');
const existingEmbedding = old?.embedders?.api ?? (old?.backend === 'api' ? old : null);
const existingReranker = old?.rerankers?.api ?? (old?.reranker?.backend === 'api' ? old.reranker : null);
if (old && !existingEmbedding) throw Error('Source lacks an API embedding provider');
const protocol = flags.provider ?? existingEmbedding?.protocol ?? 'dashscope';
if (!['dashscope', 'openai'].includes(protocol)) throw Error('Unsupported embedding protocol');
if (existingEmbedding && flags.provider && protocol !== (existingEmbedding.protocol ?? 'dashscope'))
  throw Error('Choose a provider without --from to switch services');
const openai = protocol === 'openai';
const base = httpsAddress(flags['base-url'] ?? existingEmbedding?.endpoint ?? (openai ? 'https://api.openai.com' : 'https://dashscope.aliyuncs.com'));
const embeddingPath = openai ? '/v1/embeddings' : '/api/v1/services/embeddings/text-embedding/text-embedding';
const credentials = { api_key_env: flags['key-env'] ?? existingEmbedding?.api_key_env ?? existingReranker?.api_key_env ?? (openai ? 'OPENAI_API_KEY' : 'DASHSCOPE_API_KEY'),
  ...(flags['key-file'] ? { api_key_file: path.resolve(flags['key-file']) } : {}) };
const epoch = 'api-' + new Date().toISOString().slice(0, 10);
const embedding = existingEmbedding ? { ...existingEmbedding } : {
  format: 'modpack-rag.semantic.v1', backend: 'api',
  command: [process.execPath, fileURLToPath(new URL('./api-embedding-worker.mjs', import.meta.url))],
  protocol, model_id: openai ? 'text-embedding-3-small' : 'qwen3.7-text-embedding', revision: epoch, dimensions: openai ? 1536 : 1024, query_prefix: '', document_prefix: '',
  endpoint: new URL(embeddingPath, base).href,
  ...credentials, ...(openai ? {} : { instruction: 'Retrieve Minecraft item descriptions matching the query, focusing on the candidate item identity, material and function.' }),
  batch_size: 20, concurrency: 4, max_text_bytes: 64000, max_batch_bytes: 96000, anchor_min_cosine: .9999,
  request_timeout_ms: 120000, timeout_ms: 600000, max_retries: 2,
};
for (const key of ['reranker', 'rerankers', 'embedders', 'default_reranker', 'default_embedding', 'api_validation', 'embedding_validation']) delete embedding[key];
if (flags['embedding-model']) embedding.model_id = flags['embedding-model'];
if (flags.dimensions) {
  embedding.dimensions = Number(flags.dimensions);
  if (!Number.isSafeInteger(embedding.dimensions) || embedding.dimensions < 1 || embedding.dimensions > 65536)
    throw Error('Dimensions must be an integer from 1 to 65536');
}
const wantRerank = !flags['no-rerank'] && (existingReranker || !old && !openai ||
  flags['rerank-model'] || flags['rerank-base-url'] || flags['rerank-endpoint']);
const rerankProtocol = flags['rerank-protocol'] ?? existingReranker?.protocol ?? (openai ? 'rerank-v1' : 'dashscope');
if (!['dashscope', 'rerank-v1'].includes(rerankProtocol)) throw Error('Unsupported rerank protocol');
const rerankPath = flags['rerank-path'] ?? (rerankProtocol === 'dashscope' ? '/api/v1/services/rerank/text-rerank/text-rerank' : '/v1/rerank');
const reranker = !wantRerank ? null : existingReranker ? { ...existingReranker } : {
  backend: 'api', command: [process.execPath, fileURLToPath(new URL('./api-rerank-worker.mjs', import.meta.url))],
  endpoint: new URL(rerankPath, base).href,
  protocol: rerankProtocol, model_id: flags['rerank-model'] ?? (openai ? undefined : 'qwen3.7-text-rerank'), revision: epoch, ...credentials,
  instruction: 'Find the Minecraft item that matches the query. The candidate is identified at the start; recipe ingredients and products describe its context, not its identity. Prefer matching function and material over sharing a word.',
  identity_weight: 0, cache_ttl_ms: 86400000, max_document_bytes: 24000, max_query_bytes: 4000, max_documents: 500,
  request_timeout_ms: 120000, timeout_ms: 420000, max_retries: 2,
};
for (const [provider, pricingFlag, apiPath] of [[embedding, 'embedding-pricing', embeddingPath], [reranker, 'rerank-pricing', rerankPath]]) {
  if (!provider) continue;
  if (provider.api_key) throw Error('Use a key file or environment variable reference');
  if (flags['key-file']) provider.api_key_file = credentials.api_key_file;
  if (flags['key-env']) provider.api_key_env = credentials.api_key_env;
  if (flags['base-url']) provider.endpoint = new URL(apiPath, base).href;
  if (flags[pricingFlag]) provider.pricing = JSON.parse(readFileSync(flags[pricingFlag], 'utf8'));
}
if (reranker) {
  reranker.protocol = rerankProtocol;
  reranker.model_id = flags['rerank-model'] ?? reranker.model_id;
  if (!reranker.model_id) throw Error('Specify --rerank-model for the rerank service');
  if (flags['rerank-base-url'] || flags['rerank-path'])
    reranker.endpoint = new URL(rerankPath, flags['rerank-base-url'] ?? reranker.endpoint).href;
  reranker.endpoint = httpsAddress(flags['rerank-endpoint'] ?? reranker.endpoint).href;
  if (new URL(reranker.endpoint).origin !== new URL(embedding.endpoint).origin && !existingReranker) {
    reranker.api_key_env = 'RERANK_API_KEY';
    delete reranker.api_key_file;
  }
}
const config = { ...embedding, format: 'modpack-rag.semantic.v1', reranker };
mkdirSync(path.dirname(output), { recursive: true });
if (path.basename(path.dirname(output)) === '.modpack-rag') writeFileSync(path.join(path.dirname(output), '.gitignore'), '*\n');
writeFileSync(output, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify({ config: output, embedding: embedding.model_id, dimensions: embedding.dimensions, reranker: reranker?.model_id ?? null, backend: 'api' }));
