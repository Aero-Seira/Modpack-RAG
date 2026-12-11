import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, existsSync, renameSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { root } from './check-environment.mjs';
const require=createRequire(import.meta.url);
const {Snapshot,Query,runQuery,canonical}=require('../tools/packages/snapshot/dist/index.js');
const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
function launch(config,output,scenario){return new Promise((resolve,reject)=>{
  for(const name of scenario==='full'?['runtime-validation.json','runtime-validation-error.json']:['stop-before.json']){
    const file=path.join(config.gameDirectory,name);
    if(existsSync(file))renameSync(file,file+'.previous-'+Date.now());
  }
  const args=['scripts/run-gradle.mjs','exporter',config.mode==='gametest'?'runGameTestServer':'runValidationServer','-PgameValidation='+config.gameDirectory,'-PgameScenario='+scenario,'--offline','--no-daemon'];
  const child=spawn(process.execPath,args,{cwd:root,env:process.env,stdio:['ignore','pipe','pipe']});let log='';
  child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>log+=b);child.on('error',reject);child.on('exit',code=>{writeFileSync(path.join(output,'game-'+scenario+'.log'),log);if(code===0&&(!log.includes('required tests failed')))resolve();else reject(Error('Game '+scenario+' exit '+code+': '+log.slice(-2000)));});
});}
export async function verifyGame(config,output){
  mkdirSync(output,{recursive:true});assert.ok(path.isAbsolute(config.gameDirectory),'gameDirectory must be absolute');
  if(config.launch){await launch(config,output,'full');await launch(config,output,'stop');}
  const runtime=JSON.parse(readFileSync(path.join(config.gameDirectory,'runtime-validation.json'),'utf8'));
  const report={status:'failed',mode:runtime.tick_mode,entries:[],environment:config,inputs:{runtime_report_sha256:digest(path.join(config.gameDirectory,'runtime-validation.json'))}};
  const check=(id,fn)=>{const begin=performance.now();try{const detail=fn();report.entries.push({id,status:'passed',duration_ms:performance.now()-begin,detail});}catch(error){report.entries.push({id,status:'failed',duration_ms:performance.now()-begin,error:error.stack});}};
  const cache=path.join(output,'cache');
  const call=(file,...args)=>{const response=runQuery(['--snapshot',file,'--cache-dir',cache,...args]);assert.equal(response.error,undefined,JSON.stringify(response.error));return response;};
  check('G01',()=>{
    assert.equal(runtime.status,'passed');const s=new Snapshot(runtime.before);
    try{
      assert.equal(s.manifest.minecraft_version,config.minecraft);assert.equal(s.manifest.neoforge_version,config.neoforge);assert.equal(digest(path.join(config.gameDirectory,'mods/collector-under-test.jar')),runtime.collector_jar_sha256);
      for(const [kind,count]of Object.entries(runtime.runtime_enumeration)){assert.equal(s.db.prepare('SELECT count(*) AS n FROM objects WHERE kind=?').get(kind).n,count);}
      return {counts:runtime.runtime_enumeration,mods:s.rows('mods'),collector_jar_sha256:runtime.collector_jar_sha256};
    }finally{s.close();}
  });
  check('G02',()=>{
    assert.ok(runtime.game_checks.length>=4);
    const a=call(runtime.before,'show','--kind','recipe','--id','modpack_rag_validation:reversible').results[0];
    const b=call(runtime.after,'show','--kind','recipe','--id','modpack_rag_validation:reversible').results[0];
    assert.equal(a.projection.outputs[0].id,'minecraft:iron_ingot');assert.equal(a.projection.outputs[0].count,1);assert.equal(b.projection.outputs[0].id,'minecraft:diamond');assert.equal(b.projection.outputs[0].count,2);
    assert.deepEqual(call(runtime.before,'show','--kind','tag','--registry','minecraft:item','--id','modpack_rag_validation:input').results[0].members,['minecraft:iron_ingot']);
    assert.deepEqual(call(runtime.after,'show','--kind','tag','--registry','minecraft:item','--id','modpack_rag_validation:input').results[0].members,['minecraft:gold_ingot']);
    const differences=runQuery(['diff','--before',runtime.before,'--after',runtime.after,'--cache-dir',cache,'--kind','recipe','--id','modpack_rag_validation:reversible']);assert.equal(differences.error,undefined);assert.ok(differences.results.some(d=>d.layer==='tag_dependency'));assert.ok(differences.results.some(d=>d.layer==='expressions'));
    writeFileSync(path.join(output,'real-diff.json'),JSON.stringify(differences,null,2));
    assert.equal(call(runtime.restored,'show','--kind','recipe','--id','modpack_rag_validation:reversible').results[0].exists,false);
    const fluid=call(runtime.before,'show','--kind','recipe','--id','create:emptying/honey_bottle').results[0];
    assert.ok(fluid.projection.outputs.some(o=>o.kind==='fluid'&&o.id==='create:honey'&&o.count===250));
    const catalyst=call(runtime.before,'show','--kind','recipe','--id','create:deploying/chiseled_copper_from_deoxidising').results[0];assert.ok(catalyst.projection.evidence.some(e=>e.role==='catalyst'));
    for(const file of runtime.same_fact_snapshots.slice(1)){const compared=runQuery(['diff','--before',runtime.before,'--after',file,'--cache-dir',cache,'--limit','10000']);assert.equal(compared.error,undefined);assert.equal(compared.pagination.matched,0,'Repeated capture changed business facts');}
    return {game_checks:runtime.game_checks,query_checks:['recipe and tag A/B','Create fluid output and catalyst','unchanged facts across four captures','restored recipe absent'],coverage:b.projection.adapter};
  });
  check('G03',()=>{
    const previous=JSON.parse(readFileSync(path.join(config.gameDirectory,'stop-before.json'),'utf8')).latest;assert.equal(readFileSync(path.join(config.gameDirectory,'modpack-rag/latest.json'),'utf8'),previous);
    assert.ok(!readdirSync(path.join(config.gameDirectory,'modpack-rag')).some(n=>n.startsWith('.capture-')));
    const response=call(runtime.before,'find','--kind','item','--id','minecraft:iron_ingot');assert.equal(response.results[0].id,'minecraft:iron_ingot');assert.equal(response.snapshot.current_game_state,'not_checked');
    return {stop_preserved_pointer:true,reload_preserved_pointer:runtime.game_checks.includes('reload cancelled capture and preserved pointer'),old_snapshot_queryable:true};
  });
  check('G04',()=>{
    assert.equal(runtime.tick_mode,'dedicated-server-20tps','Performance requires the normal dedicated-server scheduler');
    assert.ok(runtime.observed_tps>=18&&runtime.observed_tps<=21,'Observed tick rate differs from normal 20 TPS');
    const rounds=runtime.rounds.map(round=>{const s=new Snapshot(round.snapshot);try{

      const timingFile=path.join(path.dirname(round.snapshot),'timings.json');
      const timing=JSON.parse(readFileSync(timingFile,'utf8'));
      const batch=timing.timings.server_tick_ms;
      assert.equal(timing.snapshot_sha256,s.identity.sha256);assert.equal(timing.capture_uuid,s.identity.uuid);
      assert.ok(timing.timings.prepared_statements<=13);assert.ok(timing.timings.execute_batches<timing.timings.rows/10);
      assert.ok(timing.timings.queue_high_water<=timing.timings.queue_capacity);
      return {...round,stages:timing.timings,file_bytes:statSync(round.snapshot).size,batch_max_ms:Math.max(...batch),inventory_thread_ms:Number(s.manifest.inventory_thread_ms),batch_count:batch.length};
    }finally{s.close();}});
    assert.ok(rounds.length>=4);
    const calibration=rounds[0];const budgets=config.budgets??{export_ms:Math.max(10000,calibration.elapsed_ms*2),batch_ms:Math.max(50,calibration.batch_max_ms*2),inventory_ms:Math.max(100,calibration.inventory_thread_ms*2),file_bytes:Math.ceil(calibration.file_bytes*1.2),heap_bytes:3*1024**3,average_tick_ms:50,cold_query_ms:10000,hot_query_ms:2000};
    writeFileSync(path.join(output,'performance-budgets.json'),JSON.stringify({calibration_snapshot:calibration.snapshot,budgets},null,2));
    for(const round of rounds.slice(1)){assert.ok(round.elapsed_ms<=budgets.export_ms);assert.ok(round.batch_max_ms<=budgets.batch_ms);assert.ok(round.inventory_thread_ms<=budgets.inventory_ms);assert.ok(round.file_bytes<=budgets.file_bytes);assert.ok(round.average_tick_ns/1e6<=budgets.average_tick_ms);}
    assert.ok(runtime.peak_sampled_heap_bytes<=budgets.heap_bytes);
    const querySamples=[];const commands=[['find','--kind','item','--id','minecraft:iron_ingot'],['references','--kind','item','--id','minecraft:iron_ingot','--level','interpreted'],['show','--kind','recipe','--id','create:filling/blaze_cake']];
    const latency=[];
    for(let i=0;i<3;i++){
      const file=runtime.same_fact_snapshots[i];const directory=path.join(output,'bench-'+i);const start=performance.now();const s=new Snapshot(file);const query=new Query(s,directory);const cold=performance.now()-start;assert.ok(cold<=budgets.cold_query_ms);
      const hot=[];for(let j=0;j<3;j++){const begin=performance.now();const response=runQuery(['--snapshot',file,'--cache-dir',directory,...commands[j]]);assert.equal(response.error,undefined);hot.push(performance.now()-begin);}s.close();latency.push(...hot);assert.ok(Math.max(...hot)<=budgets.hot_query_ms);querySamples.push({snapshot:file,cold_ms:cold,hot_ms:hot});
    }
    latency.sort((a,b)=>a-b);const detail={rounds,budgets,querySamples,hot_p50_ms:latency[Math.floor(latency.length*.5)],hot_p95_ms:latency[Math.min(latency.length-1,Math.floor(latency.length*.95))],peak_sampled_game_heap_bytes:runtime.peak_sampled_heap_bytes,node_peak_rss_kib:process.resourceUsage().maxRSS,tick_pacing_ns:runtime.tick_pacing_ns,observed_tps:runtime.observed_tps,tick_intervals_ms:runtime.tick_intervals_ms,note:'Normal dedicated-server scheduler; stage CPU/IO timings overlap in the bounded producer/consumer pipeline; no integrated client or full-modpack performance claim'};
    writeFileSync(path.join(output,'performance.json'),JSON.stringify(detail,null,2));return detail;
  });
  if(config.baselineReport)check('G05',()=>{
    const baseline=JSON.parse(readFileSync(config.baselineReport,'utf8'));
    assert.equal(baseline.tick_mode,'dedicated-server-20tps');assert.ok(baseline.observed_tps>=18&&baseline.observed_tps<=21);
    const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
    const before=median(baseline.rounds.slice(1).map(r=>r.elapsed_ms)),after=median(runtime.rounds.slice(1).map(r=>r.elapsed_ms));
    assert.ok(after<before*.75,`Warm export regression: ${before} -> ${after}`);
    const response=runQuery(['diff','--before',baseline.before,'--after',runtime.before,'--cache-dir',cache,'--limit','10000','--bytes','16777216']);assert.equal(response.error,undefined);
    const knownSetOrder=value=>{
      if(Array.isArray(value))return value.map(knownSetOrder);
      if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==='neoforge:cures'&&Array.isArray(v)?[...v].sort():knownSetOrder(v)]));
      return value;
    };
    for(const change of response.results){
      assert.equal(change.layer,'observations','Optimization changed a non-observation fact');
      assert.equal(change.before.pointer,'/default_components');assert.equal(change.after.pointer,'/default_components');
      assert.deepEqual(knownSetOrder(change.before),knownSetOrder(change.after),'Default component facts changed beyond known set iteration order');
    }
    writeFileSync(path.join(output,'baseline-diff.json'),JSON.stringify(response,null,2));
    const result={baseline_warm_median_ms:before,optimized_warm_median_ms:after,speedup:before/after,baseline_observed_tps:baseline.observed_tps,optimized_observed_tps:runtime.observed_tps,codec_set_order_changes:response.results.map(r=>r.ref),note:'Only verification interprets neoforge:cures as the Set declared by the pinned codec; snapshots and raw diff retain the original array order'};
    writeFileSync(path.join(output,'comparison.json'),JSON.stringify(result,null,2));return result;
  });
  report.status=report.entries.every(e=>e.status==='passed')?'passed':'failed';writeFileSync(path.join(output,'game-report.json'),JSON.stringify(report,null,2)+'\n');return report;
}
