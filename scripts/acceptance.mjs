import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fixture } from './fixtures.mjs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { root } from './check-environment.mjs';
const require=createRequire(import.meta.url);
const {runQuery,Snapshot,canonical}=require('../tools/packages/snapshot/dist/index.js');
const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex');

export function runAcceptance(directory) {
  mkdirSync(directory,{recursive:true});
  const a=fixture(path.join(directory,'A'));
  const b=fixture(path.join(directory,'B'),'B');
  const cache=path.join(directory,'cache');
  const call=(command,...args)=>runQuery(['--snapshot',a,'--cache-dir',cache,command,...args]);
  const entries=[];
  function test(id,name,fn){const start=performance.now();try{fn();entries.push({id,name,status:'passed',duration_ms:performance.now()-start});}catch(error){entries.push({id,name,status:'failed',duration_ms:performance.now()-start,error:error.stack});}}
  test('C01','v1 reader, schema 3 rejection',()=>{
    const s=new Snapshot(a);assert.equal(s.identity.version,1);s.close();
    const old=path.join(directory,'schema3.sqlite');const db=new DatabaseSync(old);db.exec('CREATE TABLE schema_version (version INTEGER PRIMARY KEY); INSERT INTO schema_version VALUES (3)');db.close();
    assert.equal(runQuery(['--snapshot',old,'overview']).error.code,'UNSUPPORTED_FORMAT');
  });
  test('C02','one interpreted match and seven unsupported recipe projections',()=>{
    const response=call('references','--kind','item','--id','demo:needle','--level','interpreted');
    assert.equal(response.pagination.matched,1);assert.equal(response.results[0].source.id,'demo:needle_recipe');assert.equal(response.execution.finished,true);assert.equal(response.coverage.status,'partial');
    const response2=call('show','--kind','recipe','--id',Array.from({length:7},(_,i)=>'demo:unknown_'+i).join(','));
    assert.equal(response2.results.filter(r=>r.projection.unknown.length).length,7);
  });
  test('C03','empty, missing, failed and registry-specific tags',()=>{
    assert.deepEqual(call('show','--kind','tag','--registry','minecraft:item','--id','demo:empty').results[0].members,[]);
    assert.equal(call('show','--kind','tag','--registry','minecraft:item','--id','demo:absent').results[0].exists,false);
    assert.equal(call('show','--kind','tag','--registry','minecraft:item','--id','demo:failed').results[0].members_known,false);
    assert.deepEqual(call('show','--kind','tag','--registry','minecraft:fluid','--id','demo:water').results[0].members,['demo:water']);
  });
  test('C04','six original grid slots, alternatives, tags and blanks',()=>{
    const p=call('show','--kind','recipe','--id','demo:grid').results[0].projection;
    assert.equal(p.inputs.length,6);assert.deepEqual(p.inputs.map(i=>i.slot),[0,1,2,3,4,5]);assert.equal(p.inputs[1].expression.kind,'empty');
    assert.equal(p.inputs[0].expression.children.length,2);assert.equal(p.parameters.width,3);assert.equal(p.parameters.height,2);
  });
  test('C06','zero, negative, probability and fluid amounts preserved',()=>{
    const zero=call('show','--kind','recipe','--id','demo:smelt').results[0].projection;assert.equal(zero.outputs[0].count,0);
    assert.ok(call('show','--kind','recipe','--id','demo:smelt').results[0].projection_diagnostics.some(d=>d.code==='ANOMALOUS_QUANTITY'&&d.value===0));
    const complex=call('show','--kind','recipe','--id','demo:complex').results[0].projection;
    assert.equal(complex.outputs[0].count,-2);assert.equal(complex.outputs[0].chance,0.5);assert.equal(complex.outputs[1].count,125);
    assert.ok(complex.evidence.some(e=>e.target.kind==='fluid'&&e.count===250&&e.unit==='mB'));
  });
  test('C05','intersection, difference, components and opaque predicates retain rules',()=>{
    const p=call('show','--kind','recipe','--id','demo:complex').results[0].projection;
    assert.equal(p.inputs[0].expression.kind,'intersection');assert.equal(p.inputs[0].expression.children[1].kind,'difference');assert.equal(p.inputs[1].expression.kind,'components');
    assert.ok(p.evidence.some(e=>e.target.id==='demo:iron_ingot'&&e.role==='input'&&e.conditions.length&&e.via.some(t=>t.id==='demo:metals')));
    assert.ok(!p.evidence.some(e=>e.target.id==='demo:steel_ingot'&&e.level==='interpreted'&&e.role==='input'));
    const opaque=call('show','--kind','recipe','--id','demo:unknown_0').results[0];assert.ok(opaque.expressions[0].body.includes('demo:predicate'));assert.ok(opaque.projection.unknown.length);
  });
  test('C07','partial encodings, empty loot, functions and nested cycles',()=>{
    assert.equal(call('show','--kind','recipe','--id','demo:unknown_2').results[0].recipe.encoding_status,'partial');
    assert.equal(call('show','--kind','loot_table','--id','demo:empty').results[0].projection.unknown.length,0);
    const loot=call('show','--kind','loot_table','--id','demo:loot').results[0].projection;
    assert.ok(loot.unknown.some(u=>u.reason==='LOOT_CYCLE'));assert.ok(loot.unknown.some(u=>u.reason==='Unknown loot entry'));
    assert.ok(loot.evidence.some(e=>e.target.id==='demo:iron_ingot'&&e.conditions.length===1&&e.functions[0].function==='minecraft:set_count'));
    const nested=call('show','--kind','loot_table','--id','demo:loop').results[0].projection;assert.ok(nested.evidence.some(e=>e.target.id==='demo:iron_ingot'&&e.via.length&&e.path.length));
  });
  test('C08','literal special characters, exact ID, misspelling and two-character names',()=>{
    assert.deepEqual(call('find','--kind','item','--text','a_b').results.map(r=>r.id),['demo:a_b']);
    assert.deepEqual(call('find','--kind','item','--text','%').results.map(r=>r.id),['demo:percent%']);
    assert.deepEqual(call('find','--kind','item','--text','\\').results.map(r=>r.id),['demo:slash\\']);
    assert.equal(call('find','--kind','item','--id','demo:a').lookup.exists,true);
    assert.equal(call('find','--kind','item','--id','demo:a','--mod','absent').lookup.exists,true);assert.equal(call('find','--kind','item','--property','missing=null').pagination.matched,0);
    const wrong=call('find','--kind','item','--id','demo:iron_ingto');assert.equal(wrong.lookup.input,'demo:iron_ingto');assert.equal(wrong.results.length,0);assert.ok(wrong.lookup.candidates.some(c=>c.id==='demo:iron_ingot'));
  });
  test('C09','facets exclude own dimension, sets, stable paging and candidate limits',()=>{
    const result=call('facets','--kind','item','--facet','mod','--mod','absent');assert.deepEqual(result.results,[{value:'demo',count:13}]);
    const items=call('find','--kind','item','--tag','demo:metals');const tags=call('facets','--kind','item','--tag','demo:metals','--facet','tag');assert.equal(items.pagination.matched,1);assert.ok(tags.results.some(t=>t.value==='demo:other'));
    assert.deepEqual(call('set','--operation','difference','--left','{"kind":"item","tag":"demo:metals"}','--right','{"kind":"item","id":"demo:a"}').results.map(r=>r.id),['demo:iron_ingot']);
    const all=call('find','--kind','item').results.map(r=>r.id);let cursor;const pages=[];do{const page=call('find','--kind','item','--limit','3',...(cursor?['--cursor',cursor]:[]));pages.push(...page.results.map(r=>r.id));cursor=page.pagination.next_cursor;}while(cursor);assert.deepEqual(pages,all);
    const many=fixture(path.join(directory,'many'),'A',{extraItems:1010});const response=runQuery(['--snapshot',many,'find','--kind','item','--id','demo:extra_9999']);assert.equal(response.lookup.pool_truncated,true);assert.equal(response.lookup.list_truncated,true);
  });
  test('C10','production direction, cycle, depth/node/fanout/time stops and evidence levels',()=>{
    const response=call('trace','--kind','item','--id','demo:a','--max-depth','6');assert.ok(response.results.some(n=>n.ref.id==='demo:c'));assert.ok(!response.results.some(n=>n.ref.id==='demo:b'));assert.equal(new Set(response.results.map(r=>canonical(r.ref))).size,response.results.length);
    for(const [flag,value,reason] of [['max-depth','0','depth'],['max-nodes','1','nodes'],['max-fanout','1','fanout'],['time-ms','0','time']]){const response=call('trace','--kind','item','--id','demo:a','--'+flag,value);assert.ok(response.execution.limits.includes(reason));assert.ok(response.execution.stops.length);assert.equal(response.execution.finished,true);assert.equal(response.execution.truncated,true);}
    const levels=call('references','--kind','item','--id','demo:needle','--detail','full').results.map(e=>e.level);assert.ok(levels.includes('interpreted'));assert.ok(levels.includes('raw_reference'));assert.ok(levels.includes('display_candidate'));
    assert.ok(call('trace','--kind','tag','--registry','minecraft:item','--id','demo:metals','--max-depth','1').results.some(r=>r.ref.id==='demo:complex'));
    const cached=readdirSync(path.join(cache,'traces')).map(n=>path.join(cache,'traces',n)).find(f=>JSON.parse(readFileSync(f)).result.results.length>2);writeFileSync(cached,'broken');assert.equal(call('trace','--kind','item','--id','demo:a','--max-depth','6').error,undefined);
  });
  test('C11','readonly hashes, corruption, cursor binding and JSON CLI',()=>{
    const initial=digest(a);const page=call('find','--kind','item','--limit','2');assert.ok(page.pagination.next_cursor);
    const next=call('find','--kind','item','--limit','2','--cursor',page.pagination.next_cursor);assert.equal(next.error,undefined);assert.notEqual(page.results[0].id,next.results[0].id);
    assert.equal(call('find','--kind','block','--cursor',page.pagination.next_cursor).error.code,'CURSOR_MISMATCH');
    assert.equal(runQuery(['--snapshot',b,'find','--kind','item','--cursor',page.pagination.next_cursor]).error.code,'CURSOR_MISMATCH');
    assert.equal(call('find','--cursor','garbage').error.code,'INVALID_CURSOR');assert.equal(digest(a),initial);
    const corrupt=path.join(directory,'corrupt');mkdirSync(corrupt,{recursive:true});copyFileSync(a,path.join(corrupt,'snapshot.sqlite'));copyFileSync(path.join(path.dirname(a),'publication.json'),path.join(corrupt,'publication.json'));writeFileSync(path.join(corrupt,'snapshot.sqlite'),'broken');
    assert.equal(runQuery(['--snapshot',corrupt,'overview']).error.code,'HASH_MISMATCH');
    const out=spawnSync(process.execPath,['tools/scripts/agent-query.mjs','--snapshot',a,'find','--kind','item','--id','demo:a'],{cwd:root,encoding:'utf8'});assert.equal(out.status,0);assert.equal(JSON.parse(out.stdout).results[0].id,'demo:a');
    const limited=call('show','--kind','recipe','--id','demo:complex','--bytes','2048');assert.equal(limited.error,undefined);assert.ok(limited.pagination.next_cursor);assert.ok(limited.execution.next_action);assert.ok(Buffer.byteLength(JSON.stringify(limited)+'\n')<=2048);
    const blocked=path.join(directory,'blocked-cache');writeFileSync(blocked,'file, not a directory');
    const raw=runQuery(['--snapshot',a,'--cache-dir',blocked,'show','--kind','recipe','--id','demo:complex']);assert.equal(raw.error,undefined);assert.equal(raw.results[0].projection.adapter,'create-processing@2');assert.equal(raw.coverage.gaps.some(g=>g.includes('cache unavailable')),false);
    assert.equal(runQuery(['--snapshot',a,'--cache-dir',blocked,'references','--kind','item','--id','demo:a']).error.code,'CACHE_FAILED');
    const exported=path.join(directory,'full.json');const response=call('show','--kind','recipe','--id','demo:complex','--export',exported);assert.equal(response.error,undefined);assert.equal(JSON.parse(readFileSync(exported)).results[0].projection.source.id,'demo:complex');
  });
  test('C16','record cache round-trip, corruption isolation and identity binding',()=>{
    const sectionCache=path.join(directory,'record-cache');
    const query=()=>runQuery(['--snapshot',a,'--cache-dir',sectionCache,'references','--kind','item','--id','demo:a','--detail','full']);
    const initial=digest(a),cold=query();assert.equal(cold.error,undefined);assert.ok(cold.results.length);
    const warm=query();assert.deepEqual(warm.results,cold.results);assert.deepEqual(warm.coverage,cold.coverage);
    const file=path.join(sectionCache,readdirSync(sectionCache).find(n=>n.endsWith('.sqlite')));
    const corruptions=[
      db=>db.exec("UPDATE records SET body='{}' WHERE section='evidence' AND target_id='demo:a'"),
      db=>db.exec("DELETE FROM records WHERE section='projections' AND ordinal=0"),
      db=>db.exec("UPDATE metadata SET value='different snapshot' WHERE key='identity'"),
    ];
    for(const [i,damage] of corruptions.entries()){
      const db=new DatabaseSync(file);try{damage(db);}finally{db.close();}
      const repaired=query();assert.equal(repaired.error,undefined);assert.deepEqual(repaired.results,cold.results);
      assert.equal(readdirSync(sectionCache).filter(n=>n.includes('.invalid-')).length,i+1);
    }
    assert.equal(digest(a),initial);assert.ok(!readdirSync(sectionCache).some(n=>n.includes('.tmp-')));
  });
  test('C14','supplement identity, final language and offline state',()=>{
    const supplement=path.join(directory,'supplement.json');writeFileSync(supplement,JSON.stringify({format:'modpack-rag.supplement',version:1,snapshot_sha256:digest(a),context:{side:'client',language:'zh_cn',captured_at:'fixture',resource_body_sha256:null},translations:{zh_cn:{'item.demo.iron_ingot':'铁锭'},en_us:{'item.demo.a':'Letter A'}},icons:{}}));
    const response=runQuery(['--snapshot',a,'--supplement',supplement,'find','--text','铁锭']);assert.equal(response.results[0].id,'demo:iron_ingot');assert.equal(response.results[0].display_name.language,'zh_cn');assert.equal(response.snapshot.current_game_state,'not_checked');
    assert.equal(runQuery(['--snapshot',b,'--supplement',supplement,'find']).error.code,'INVALID_SUPPLEMENT');
  });
  test('C12','canonical expression and projection diffs, metadata, tags and adapters',()=>{
    const compare=(before,after,...args)=>runQuery(['diff','--before',before,'--after',after,'--cache-dir',cache,...args]);
    const changes=compare(a,b);assert.equal(changes.error,undefined);assert.ok(changes.results.some(r=>r.layer==='object'&&r.ref.id==='demo:added'));assert.ok(changes.results.some(r=>r.layer==='tag_dependency'&&r.ref.id==='demo:smelt'&&r.before.evidence_levels.includes('interpreted')));assert.ok(changes.results.some(r=>r.layer==='expressions'&&r.ref.id==='demo:grid'));assert.ok(changes.comparison.metadata_changes.some(m=>m.key==='capture_uuid'));
    assert.deepEqual(changes.results.find(r=>r.layer==='tag_dependency'&&r.ref.id==='demo:unknown_6').before.evidence_levels,['raw_reference']);
    const saveHash=file=>{const side=path.join(path.dirname(file),'publication.json');const p=JSON.parse(readFileSync(side));p.sha256=digest(file);writeFileSync(side,JSON.stringify(p));};
    const reordered=fixture(path.join(directory,'reordered'));
    {const db=new DatabaseSync(reordered);const body=JSON.parse(db.prepare("SELECT body FROM expressions WHERE object_id='demo:needle_recipe'").get().body);db.prepare("UPDATE expressions SET body=? WHERE object_id='demo:needle_recipe'").run(JSON.stringify({result:body.result,ingredients:body.ingredients,type:body.type}));db.close();}saveHash(reordered);assert.equal(compare(a,reordered).pagination.matched,0);
    const tagOnly=fixture(path.join(directory,'tag-only'));{const db=new DatabaseSync(tagOnly);db.exec("UPDATE tag_members SET member_id='demo:steel_ingot' WHERE tag_id='demo:metals'");db.close();}saveHash(tagOnly);const tags=compare(a,tagOnly);assert.ok(tags.results.some(r=>r.layer==='tag_dependency'));assert.ok(!tags.results.some(r=>r.layer==='expressions'));
    const upgrade=fixture(path.join(directory,'upgrade'));{const db=new DatabaseSync(upgrade);db.exec("UPDATE mods SET version='6.0.11' WHERE modid='create'");db.close();}saveHash(upgrade);const upgraded=compare(a,upgrade);assert.ok(upgraded.results.some(r=>r.layer==='projection' && r.ref.id==='demo:complex'));assert.ok(!upgraded.results.some(r=>r.layer==='coverage' || r.layer==='adapter'));
    const repeat=fixture(path.join(directory,'repeat'));{const db=new DatabaseSync(repeat);db.exec("UPDATE manifest SET value='later' WHERE key='finished_at'");db.close();}saveHash(repeat);assert.equal(compare(a,repeat).pagination.matched,0);assert.equal(compare(a,repeat).comparison.metadata_changes.length,1);
    assert.notEqual(canonical([1,2]),canonical([2,1]));
  });
  const report={status:entries.every(e=>e.status==='passed')?'passed':'failed',inputs:{a:digest(a),b:digest(b)},entries};
  writeFileSync(path.join(directory,'acceptance.json'),JSON.stringify(report,null,2)+'\n');return report;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){const result=runAcceptance(process.argv[2]??path.join(root,'.local/validation/acceptance-'+Date.now()));console.log(JSON.stringify(result));if(result.status!=='passed')process.exitCode=1;}
