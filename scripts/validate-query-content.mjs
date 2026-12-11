import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fixture } from './fixtures.mjs';
import { root } from './check-environment.mjs';

// Focused regression for the reporting and recall failures seen in content work.
const require=createRequire(import.meta.url);
const {runQuery}=require('../tools/packages/snapshot/dist/query.js');
const directory=path.resolve(process.argv[2]||path.join(root,'.local/validation/query-content-'+Date.now()));
mkdirSync(directory,{recursive:true});
const snapshot=fixture(path.join(directory,'fixture'));
const db=new DatabaseSync(snapshot);
db.prepare("UPDATE expressions SET body=? WHERE object_id='demo:unknown_0'").run(JSON.stringify({type:'demo:unknown',ingredient:{tag:'demo:missing_tag'},output:{item:'demo:missing_item'}}));
db.prepare("INSERT INTO expressions VALUES (?,?,?,?,?,?,?,?)").run('recipe','demo:unknown_0','resource_text','','fixture','ok',JSON.stringify({ingredient:{tag:'demo:resource_only_tag'}}),null);
db.prepare('INSERT INTO tags VALUES (?,?,?,?)').run('minecraft:block','demo:missing_tag','ok',1);
db.prepare('INSERT INTO mods VALUES (?,?,?)').run('kaleidoscope_cookery','1.6.0-neoforge+mc1.21.1','KC fixture');
db.prepare('INSERT INTO mods VALUES (?,?,?)').run('farmersdelight','1.3.5','FD fixture');
const cooking = {ingredients:[{item:'demo:a'}], result:{id:'demo:c'}, container:{id:'minecraft:bowl'}};
for(const [id,serializer,body] of [
  ['demo:unknown_3','farmersdelight:cooking',cooking],
  ['demo:unknown_6','farmersdelight:cooking',{...cooking, future_field:1}],
  ['demo:unknown_4','kaleidoscope_cookery:pot',{ingredients:[{type:'demo:predicate',hint:'demo:a'}],result:{id:'demo:c',count:3}}],
  ['demo:unknown_5','kaleidoscope_cookery:stockpot',{ingredients:[{item:'demo:a'}],result:{id:'demo:c',count:2}}],
]){
  db.prepare('UPDATE recipes SET serializer=?,runtime_type=? WHERE id=?').run(serializer,serializer,id);
  db.prepare('UPDATE expressions SET body=? WHERE object_id=?').run(JSON.stringify({type:serializer,...body}),id);
}
db.close();
const digest=body=>createHash('sha256').update(body).digest('hex');
const publication=path.join(path.dirname(snapshot),'publication.json');
const manifest=JSON.parse(readFileSync(publication));manifest.sha256=digest(readFileSync(snapshot));writeFileSync(publication,JSON.stringify(manifest));
const args=['--snapshot',snapshot,'--cache-dir',path.join(directory,'cache')];
const call=(...tail)=>runQuery([...args,...tail]);

const partial=call('find','--kind','item','--limit','1');
assert.equal(partial.summary.result_status,'truncated');
assert.equal(partial.summary.matched,13);assert.equal(partial.summary.returned,1);
assert.equal(partial.summary.semantic_status,'ok');assert.ok(partial.summary.next_action);
const lastPage=call('find','--kind','item','--limit','100','--cursor',partial.pagination.next_cursor);
assert.equal(lastPage.summary.result_status,'page');assert.equal(lastPage.summary.offset,1);assert.equal(lastPage.summary.returned,12);
const small=call('show','--kind','recipe','--id','demo:complex','--bytes','2048');
assert.equal(small.error,undefined);assert.equal(small.summary.result_status,'truncated');
assert.ok(Buffer.byteLength(JSON.stringify(small)+'\n')<=2048);
const exported=path.join(directory,'all-items.json');
const exp=call('find','--kind','item','--limit','1','--export',exported);
assert.equal(exp.summary.scope,'export');assert.equal(exp.summary.returned,13);assert.equal(exp.pagination.returned,1);
assert.equal(JSON.parse(readFileSync(exported)).summary.result_status,'complete');
const stopped=call('trace','--kind','item','--id','demo:a','--max-depth','0','--export',path.join(directory,'stopped.json'));
assert.equal(stopped.summary.result_status,'truncated'); // Export cannot finish a stopped traversal.

for(const [kind,id,extra] of [['tag','demo:missing_tag',['--registry','minecraft:item']],['reference','demo:missing_item',[]],['tag','demo:resource_only_tag',['--registry','minecraft:item']]]){
  const result=call('references','--kind',kind,'--id',id,...extra,'--detail','full');
  assert.equal(result.error,undefined);assert.equal(result.results.length,1);
  const evidence=result.results[0];assert.equal(evidence.level,'raw_reference');assert.equal(evidence.target.kind,'reference');assert.equal(evidence.resolved,false);
  assert.equal(evidence.representation,id.includes('resource_only')?'resource_text':'runtime_codec');assert.ok(evidence.pointer);
  assert.equal(call('references','--kind',kind,'--id',id,...extra,'--level','interpreted').pagination.matched,0);
}

const patched=call('show','--kind','recipe','--id','demo:unknown_3').results[0].projection;
assert.equal(patched.adapter_version_status,'unverified_mod_version');
assert.deepEqual(patched.unverified_mod_versions,[{mod_id:'farmersdelight',installed:'1.3.5',verified:'1.3.4'}]);
assert.equal(patched.input_status,'ok');
assert.equal(patched.output_status,'ok');
assert.equal(patched.parameter_status,'ok');
assert.equal(patched.inputs.length,1);
assert.equal(patched.outputs.length,1);
for(const [role,id] of [['input','demo:a'],['output','demo:c']])
  assert.ok(patched.evidence.some(e=>e.level==='interpreted' && e.role===role && e.target.id===id));
const changed=call('show','--kind','recipe','--id','demo:unknown_6').results[0].projection;
assert.equal(changed.parameter_status,'partial');
assert.ok(changed.unknown.some(u=>u.reason==='Unsupported top-level field' && u.pointer==='/future_field'));
const opaque=call('show','--kind','recipe','--id','demo:unknown_4').results[0].projection;
assert.equal(opaque.input_status,'partial');assert.equal(opaque.output_status,'ok');assert.equal(opaque.parameters.time,200);
assert.equal(opaque.parameters.stir_fry_count,3);assert.equal(opaque.outputs[0].count,3);
const soup=call('show','--kind','recipe','--id','demo:unknown_5').results[0].projection;
assert.equal(soup.adapter_version_status,'verified');
assert.equal(soup.parameters.time,300);assert.equal(soup.parameters.soup_base,'minecraft:water');
assert.ok(soup.evidence.some(e=>e.level==='interpreted'&&e.role==='container'&&e.target.id==='minecraft:bowl'));
assert.ok(soup.evidence.some(e=>e.role==='output'&&e.conditions.some(c=>c.soup_base==='minecraft:water')));
assert.ok(!soup.evidence.some(e=>e.role==='input'&&e.target.id==='minecraft:bowl'));

const journal=path.join(directory,'journal');
const cli=spawnSync(process.execPath,[path.join(root,'tools/scripts/agent-query.mjs'),...args,'find','--kind','item','--limit','1','--bytes','2048','--journal',journal],{cwd:directory,encoding:'utf8'});
assert.equal(cli.status,0,cli.stdout+cli.stderr);
const response=JSON.parse(cli.stdout);assert.equal(response.summary.result_status,'truncated');assert.ok(Buffer.byteLength(cli.stdout)<=2048);
const entry=JSON.parse(readFileSync(response.journal.index_path,'utf8').trim());
assert.equal(entry.cwd,directory);assert.equal(entry.snapshot.sha256,manifest.sha256);
assert.equal(entry.summary.returned,response.pagination.returned);assert.equal(entry.response_sha256,digest(readFileSync(entry.response_path)));
assert.deepEqual(JSON.parse(readFileSync(entry.response_path)),response);
const report={status:'passed',checks:['response/export/traversal completeness','unresolved runtime and resource references','kitchen defaults, opaque predicates, soup conditions and container role','CLI journal with actual response and byte budget'],snapshot_sha256:manifest.sha256};
writeFileSync(path.join(directory,'report.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
