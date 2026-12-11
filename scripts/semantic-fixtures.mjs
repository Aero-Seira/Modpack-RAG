// Deterministic API-protocol fixtures; these do not measure provider relevance.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
export function embeddingFixture(directory) {
  const command = path.join(directory, 'embedding-fixture.mjs');
  writeFileSync(command, `import fs from 'node:fs';const r=JSON.parse(fs.readFileSync(0,'utf8'));console.log(JSON.stringify({model_id:r.config.model_id,revision:r.config.revision,vectors:r.texts.map(t=>[t.length+1,[...t].reduce((n,c)=>n+c.codePointAt(0),0)%101+1,1]),space_vectors:[[1,0,0],[0,1,0]],telemetry:{requests:1,usage:{total_tokens:1},estimated_cost:{amount:0,currency:'TEST',complete:true}}}));`);
  return { format: 'modpack-rag.semantic.v1', backend: 'api', command: [process.execPath, command], model_id: 'synthetic-embedding', revision: 'fixture-1', dimensions: 3, query_prefix: '', document_prefix: '', endpoint: 'https://fixture.invalid/embedding', api_key_env: 'SYNTHETIC_API_KEY' };
}
export function rerankerFixture(directory) {
  const command = path.join(directory, 'reranker-fixture.mjs');
  writeFileSync(command, `import fs from 'node:fs';const r=JSON.parse(fs.readFileSync(0,'utf8'));console.log(JSON.stringify({model_id:r.config.model_id,revision:r.config.revision,scores:r.documents.map((t,i)=>t.startsWith('Candidate item identity: test:flour_alt.')?10:-i),telemetry:{requests:1,usage:{total_tokens:1},estimated_cost:{amount:0,currency:'TEST',complete:true}}}));`);
  return { backend: 'api', command: [process.execPath, command], model_id: 'synthetic-reranker', revision: 'fixture-1', endpoint: 'https://fixture.invalid/rerank', api_key_env: 'SYNTHETIC_API_KEY', identity_weight: 0 };
}
