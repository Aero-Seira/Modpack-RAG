#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const require=createRequire(import.meta.url),{semanticConfig,providerIdentity,embeddingProvider}=require('../tools/packages/snapshot/dist/semantic.js'),{runQuery}=require('../tools/packages/snapshot/dist/query.js');
const directory=path.resolve(process.argv[2]);mkdirSync(directory,{recursive:true});
const setup=fileURLToPath(new URL('../tools/semantic/setup-api.mjs',import.meta.url));
const command=args=>spawnSync(process.execPath,[setup,...args],{encoding:'utf8'});
const file=path.join(directory,'.modpack-rag/semantic.json');
assert.equal(command(['--output',file,'--base-url','https://workspace.example.invalid','--key-file',path.join(directory,'key')]).status,0);
const config=JSON.parse(readFileSync(file,'utf8'));
assert.equal(config.backend,'api');assert.equal(config.reranker.backend,'api');assert.equal(config.model_id,'qwen3.7-text-embedding');assert.equal(config.reranker.model_id,'qwen3.7-text-rerank');assert.equal(config.dimensions,1024);
assert.equal(new URL(config.endpoint).hostname,'workspace.example.invalid');assert.equal(new URL(config.reranker.endpoint).hostname,'workspace.example.invalid');
assert.equal(command(['--output',file]).status,1);
assert.equal(semanticConfig({workspace:directory}).file,file);assert(!existsSync(path.join(directory,'.modpack-rag/context.json')));
const override=path.join(directory,'override.json');writeFileSync(override,JSON.stringify({...config,revision:'override'}));
const before=process.env.MODPACK_RAG_SEMANTIC_CONFIG;
try{process.env.MODPACK_RAG_SEMANTIC_CONFIG=override;assert.equal(semanticConfig({workspace:directory}).config.revision,'override');assert.equal(semanticConfig({workspace:directory,'semantic-config':file}).config.revision,config.revision);
process.env.MODPACK_RAG_SEMANTIC_CONFIG=path.join(directory,'missing');assert.equal(runQuery(['similar','--snapshot','missing','--text','apple']).error.code,'SNAPSHOT_NOT_FOUND');assert.throws(()=>semanticConfig({workspace:directory}),/not found/);
}finally{if(before===undefined)delete process.env.MODPACK_RAG_SEMANTIC_CONFIG;else process.env.MODPACK_RAG_SEMANTIC_CONFIG=before;}
const legacy={format:"modpack-data.semantic.v1",command:['retired-deployment'],model_id:'retired',embedders:{api:embeddingProvider(config)},rerankers:{api:config.reranker},default_embedding:'local',default_reranker:'local'};
const old=path.join(directory,'old.json');writeFileSync(old,JSON.stringify(legacy));const migrated=path.join(directory,'migrated.json');assert.equal(command(['--from',old,'--output',migrated]).status,0);
const actual=semanticConfig({'semantic-config':migrated}).config;assert.equal(providerIdentity(embeddingProvider(actual)),providerIdentity(embeddingProvider(config)));assert.equal(providerIdentity(actual.reranker),providerIdentity(config.reranker));assert(!actual.embedders&&!actual.rerankers&&!actual.default_embedding);
assert.equal(semanticConfig({'semantic-config':old}).config.backend,'api');
const legacyWorkspace=path.join(directory,'legacy-workspace');
const legacyDir=path.join(legacyWorkspace,'.modpack-data');
mkdirSync(legacyDir,{recursive:true});
const legacyFile=path.join(legacyDir,'semantic.json');
writeFileSync(legacyFile,JSON.stringify(legacy));
assert.equal(semanticConfig({workspace:legacyWorkspace}).file,legacyFile);
const overrides={...process.env,MODPACK_DATA_SEMANTIC_CONFIG:legacyFile};
delete overrides.MODPACK_RAG_SEMANTIC_CONFIG;
const inspectConfig="console.log(require('./tools/packages/snapshot/dist/semantic.js').semanticConfig({}).file)";
for(const expected of [legacyFile,file]){
  if(expected===file) overrides.MODPACK_RAG_SEMANTIC_CONFIG=file;
  const response=spawnSync(process.execPath,['-e',inspectConfig],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:overrides,encoding:'utf8'});
  assert.equal(response.status,0,response.stderr);
  assert.equal(response.stdout.trim(),expected);
}
const invalid=path.join(directory,'invalid.json');writeFileSync(invalid,JSON.stringify({...config,backend:'local'}));assert.throws(()=>semanticConfig({'semantic-config':invalid}),/API/);
function setupCase(name, args) {
  const target = path.join(directory, name + '.json');
  const run = command(['--output', target, ...args]);
  assert.equal(run.status, 0, run.stderr);
  return semanticConfig({'semantic-config':target}).config;
}
const openai = setupCase('openai', ['--provider','openai']);
assert.equal(openai.endpoint,'https://api.openai.com/v1/embeddings');
assert.equal(openai.model_id,'text-embedding-3-small');
assert.equal(openai.api_key_env,'OPENAI_API_KEY');
assert.equal(openai.dimensions,1536);
assert.equal(openai.protocol,'openai');
assert.equal(openai.reranker,null);
const gateway = setupCase('gateway',['--provider','openai','--embedding-model','custom','--dimensions','32',
  '--rerank-base-url','https://rerank.example','--rerank-model','rank','--rerank-protocol','rerank-v1']);
assert.equal(gateway.model_id,'custom');
assert.equal(gateway.dimensions,32);
assert.equal(gateway.reranker.endpoint,'https://rerank.example/v1/rerank');
assert.equal(gateway.reranker.protocol,'rerank-v1');
assert.equal(gateway.reranker.model_id,'rank');
assert.equal(gateway.reranker.api_key_env,'RERANK_API_KEY');
assert.equal(setupCase('embedding-only',['--no-rerank']).reranker,null);
const checks=['One command creates both API providers without model deployment','Workspace config is discovered before binding; explicit and environment overrides retain priority','Existing outputs are preserved and malformed settings fail explicitly','Migration preserves both API identities while dropping retired profiles'];
const report={status:'passed',checks};writeFileSync(path.join(directory,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
