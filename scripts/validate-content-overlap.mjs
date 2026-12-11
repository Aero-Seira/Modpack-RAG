#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { runLoggedQuery } = require('../tools/packages/snapshot/dist/journal.js');
const flags = {};
for (let i=2;i<process.argv.length;i+=2) { if (!['--snapshot','--output','--cache-dir','--semantic-config'].includes(process.argv[i]) || !process.argv[i+1]) throw Error('Use --snapshot <path> --output <new-directory> [--cache-dir <path>] [--semantic-config <path>]');flags[process.argv[i].slice(2)]=process.argv[i+1]; }
if (!flags.snapshot || !flags.output) throw Error('--snapshot and --output are required');
const output=path.resolve(flags.output);if(existsSync(output))throw Error('Use a new output directory');mkdirSync(output,{recursive:true});
const test=JSON.parse(readFileSync(fileURLToPath(new URL('./content-overlap-cases.json',import.meta.url)),'utf8'));
writeFileSync(path.join(output,'case.json'),JSON.stringify(test,null,2)+'\n');
const base=['--snapshot',path.resolve(flags.snapshot),'--cache-dir',path.resolve(flags['cache-dir']??path.join(output,'cache')),'--journal',path.join(output,'queries'),...(flags['semantic-config']?['--semantic-config',path.resolve(flags['semantic-config'])]:[])];
const report={status:'running',case:test.id,query_metrics:[],checks:[]};
const save=()=>writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2)+'\n');
function call(command,options,label){const start=performance.now();const args=[command,...base,...Object.entries(options).flatMap(([k,v])=>['--'+k,String(v)]),'--export',path.join(output,label+'.json')];const receipt=runLoggedQuery(args);assert.equal(receipt.error,undefined,JSON.stringify(receipt.error));return {response:JSON.parse(readFileSync(path.join(output,label+'.json'),'utf8')),elapsed_ms:performance.now()-start};}
try{
  const ids=[...test.targets,...test.related.map(r=>r.id)];
  const detail=call('show',{kind:'item',id:ids.join(','),projection:'none'},'items');report.snapshot=detail.response.snapshot;
  const items=new Map(detail.response.results.map(r=>[r.id,r]));for(const id of ids)assert(items.get(id)?.exists,id);
  const [block,jar]=test.same_name_pair.map(id=>items.get(id));assert.notEqual(block.id,jar.id);assert.equal(block.display_name.text,jar.display_name.text);assert.equal(block.translation_key,jar.translation_key);
  const components=r=>JSON.parse(r.observations.find(o=>o.pointer==='/default_components').value_json);
  assert.equal(block.attributes.implementation_class,'net.minecraft.world.item.BlockItem');assert(!components(block)['minecraft:food']);assert(components(jar)['minecraft:food']);
  report.checks.push('Both identically named jar IDs retain distinct forms and components');save();
  const rules=call('show',{kind:'recipe',id:test.conversion_recipes.join(',')},'conversion-recipes');
  const expressions=rules.response.results.map(r=>JSON.parse(r.expressions.find(e=>e.representation==='runtime_codec').body));
  const pack=expressions.find(e=>e.result.id===jar.id),unpack=expressions.find(e=>e.result.id==='vintagedelight:apple_sauce_bottle');
  assert.equal(pack.result.count,1);assert.equal(unpack.result.count,3);assert.equal(pack.pattern.join('').split('#').length-1,3);assert.equal(unpack.pattern.join('').split('#').length-1,3);
  assert.equal(pack.key['#'].item,'vintagedelight:apple_sauce_bottle');assert.equal(pack.key.X.item,'vintagedelight:mason_jar');assert.equal(unpack.key.X.item,jar.id);assert.equal(unpack.key['#'].item,'minecraft:glass_bottle');
  report.checks.push('Recipes confirm one mason jar / three bottles with the required containers');save();
  for(const [i,text]of test.queries.entries()){
    const options={text,profile:test.profile,'candidate-limit':200};
    const cold=call('similar',options,'recall-'+i),warm=call('similar',options,'warm-'+i);
    const a=cold.response,b=warm.response,ids=a.results.slice(0,20).map(r=>r.ref.id),missing=test.targets.filter(id=>!ids.includes(id));
    assert.equal(a.discovery.model.backend,'api');assert.equal(a.discovery.reranker.backend,'api');assert.equal(a.discovery.pool_size,10410);
    assert.equal(a.result_identity,b.result_identity);assert.equal(b.inference.embedding.api_requests,0);assert.equal(b.inference.rerank.api_requests,0);
    report.query_metrics.push({text,ids,missing,recall_at_20:1-missing.length/test.targets.length,cold_elapsed_ms:cold.elapsed_ms,warm_elapsed_ms:warm.elapsed_ms,
      inference:a.inference,warm_inference:b.inference,model:a.discovery.model,reranker:a.discovery.reranker,execution:a.execution});save();
    assert.deepEqual(missing,[],text+' missing targets');
  }
  report.checks.push('Default API recall includes all four forms in top 20 for both prompts; warm replay is identical and makes zero requests');
  report.status='passed';
}catch(error){report.status='failed';report.error=error.stack;process.exitCode=1;}finally{save();console.log(JSON.stringify({status:report.status,output,checks:report.checks,queries:report.query_metrics.map(r=>({text:r.text,recall_at_20:r.recall_at_20,missing:r.missing,cold_elapsed_ms:r.cold_elapsed_ms}))}));}
