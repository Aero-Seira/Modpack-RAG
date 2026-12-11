import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { root } from './check-environment.mjs';

export function fixture(directory, variant = 'A', options = {}) {
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory,'snapshot.sqlite');
  const db = new DatabaseSync(file);
  const schema = JSON.parse(readFileSync(path.join(root,'exporter/validation/snapshot-schema.json'),'utf8'));
  const format = options.format ?? schema.format;
  for (const ddl of schema.ddl) db.exec(ddl);
  db.exec('PRAGMA foreign_keys=ON; BEGIN');
  const row = (table,...values) => db.prepare(`INSERT INTO ${table} VALUES (${values.map(()=>'?').join(',')})`).run(...values);
  const json = JSON.stringify;
  const uuid = variant==='B' ? '00000000-0000-0000-0000-000000000002' : '00000000-0000-0000-0000-000000000001';
  for (const [k,v] of Object.entries({format,format_version:'1',capture_uuid:uuid,session_uuid:'fixture',started_at:'2026-11-06T00:00:00Z',finished_at:'2026-11-06T00:00:01Z',minecraft_version:'1.21.1',neoforge_version:'21.1.233',exporter_version:'1.0.0',environment:'synthetic',resource_generation:'1',consistency_scope:'fixture',enabled_packs:'[]',resource_body_digest_status:'unavailable'})) row('manifest',k,v);
  for (const ddl of schema.ddl.filter(d=>d.startsWith('CREATE TABLE '))) { const table=ddl.split(' ')[2]; row('data_dictionary',table,'Synthetic v1 '+table); }
  row('mods','minecraft','1.21.1','Minecraft'); row('mods','demo','1.0.0','Synthetic');
  row('mods','create','6.0.10','Create');
  const object=(kind,id,attrs={},status='ok',translation=null)=>row('objects',kind,id,id.split(':')[0],translation,status,json(attrs));
  for(const id of ['a','b','c','d','needle','iron_ingot','steel_ingot','a_b','aXb','percent%','slash\\','zero','loop']) object('item','demo:'+id,{max_stack:64},'ok','item.demo.'+id);
  for(let i=0;i<(options.extraItems??0);i++)object('item','demo:extra_'+String(i).padStart(4,'0'),{max_stack:64});
  object('block','demo:unobtainable',{hardness:1}); object('fluid','demo:water',{}); object('entity','demo:mob',{});
  if(variant==='B') object('item','demo:added',{});
  const tag=(registry,id,members,status='ok')=>{ row('tags',registry,id,status,status==='ok'?1:0); for(const m of members) row('tag_members',registry,id,m); };
  tag('minecraft:item','demo:empty',[]);tag('minecraft:item','demo:failed',[],'failed');
  tag('minecraft:item','demo:metals',variant==='B'?['demo:steel_ingot']:['demo:iron_ingot']);
  tag('minecraft:item','demo:other',['demo:b']);tag('minecraft:block','demo:empty',[]);tag('minecraft:fluid','demo:water',['demo:water']);
  row('sources','nested','resource_text','data/demo/tags/item/metals.json','fixture',null,'unverified','{}');
  const recipe=(id,serializer,body,status='ok',dims=[null,null])=>{
    object('recipe',id,{},status);
    row('recipes',id,serializer==='minecraft:crafting_shaped'||serializer==='minecraft:crafting_shapeless'?'minecraft:crafting':serializer,serializer,status,...dims,null);
    row('expressions','recipe',id,'runtime_codec','','Recipe.CODEC.encodeStart',status,typeof body==='string'?body:body===null?null:json(body),null);
  };
  recipe('demo:needle_recipe','minecraft:crafting_shapeless',{type:'minecraft:crafting_shapeless',ingredients:[{item:'demo:needle'}],result:{id:'demo:c',count:1}});
  for(let i=0;i<7;i++) {
    const status=i===1?'failed':i===2?'partial':'ok';
    const body=i===1?null:i===3?'{broken':{type:'demo:unknown',ingredient:{type:'demo:predicate',hint:'demo:needle'},output:{id:'demo:d',count:0},unknown:'demo:needle'};
    if(i===6)body.tag='demo:metals';
    recipe('demo:unknown_'+i,'demo:unknown',body,status);
    if(i===0) row('observations','recipe','demo:unknown_'+i,'/display_inputs','Ingredient.getItems','ok',json([{slot:3,candidates:[{id:'demo:needle',count:0}]}]));
  }
  recipe('demo:grid','minecraft:crafting_shaped',{type:'minecraft:crafting_shaped',pattern:['A B',' C '],key:{A:[{item:'demo:a'},{tag:'demo:metals'}],B:{tag:'demo:other'},C:{item:'demo:b'}},result:{id:'demo:d',count:variant==='B'?2:1}},'ok',[3,2]);
  recipe('demo:production','minecraft:crafting_shapeless',{type:'minecraft:crafting_shapeless',ingredients:[{item:'demo:a'},{item:'demo:b'}],result:{id:'demo:c',count:1}});
  recipe('demo:cycle','minecraft:stonecutting',{type:'minecraft:stonecutting',ingredient:{item:'demo:c'},result:{id:'demo:a',count:1}});
  recipe('demo:smelt','minecraft:smelting',{type:'minecraft:smelting',ingredient:{tag:'demo:metals'},result:{id:'demo:zero',count:0},experience:0,cookingtime:200});
  recipe('demo:complex','create:mixing',{type:'create:mixing',ingredients:[{type:'neoforge:intersection',children:[{tag:'demo:metals'},{type:'neoforge:difference',base:{item:'demo:iron_ingot'},subtracted:{item:'demo:steel_ingot'}}]},{type:'neoforge:components',items:'demo:a',components:{'minecraft:damage':1},strict:true},{type:'neoforge:single',fluid:'demo:water',amount:250}],results:[{id:'demo:d',count:-2,chance:0.5},{id:'demo:water',amount:125}],heat_requirement:'heated'});
  const loot=(id,body,status='ok')=>{object('loot_table',id,{},status);row('expressions','loot_table',id,'runtime_codec','','LootTable.DIRECT_CODEC.encodeStart',status,json(body),null);};
  loot('demo:empty',{});
  loot('demo:loot',{pools:[{rolls:1,entries:[{type:'minecraft:item',name:'demo:iron_ingot',conditions:[{condition:'minecraft:random_chance',chance:0.5}],functions:[{function:'minecraft:set_count',count:2}]},{type:'minecraft:loot_table',value:'demo:loop'},{type:'demo:unknown',name:'demo:needle'}]}]});
  loot('demo:loop',{pools:[{entries:[{type:'minecraft:loot_table',value:'demo:loot'}]}]});
  row('bindings','block','demo:unobtainable','loot_table','demo:loot',1,'{"api":"Block.getLootTable"}');
  row('bindings','entity','demo:mob','loot_table','demo:missing',0,'{"api":"EntityType.getDefaultLootTable"}');
  row('diagnostics',1,'recipe','demo:unknown_1','encoding','failed','','ENCODE_FAILED','Artificial encoder failure');
  for(const kind of ['item','block','fluid','entity','recipe','loot_table']) {
    const counts=db.prepare('SELECT count(*) AS n,sum(status="failed") AS failed,sum(status="partial") AS partial FROM objects WHERE kind=?'.replaceAll('"',"'")).get(kind);
    row('capabilities',kind,counts.failed||counts.partial?'partial':'ok',1,counts.n,counts.n,counts.failed||0,counts.partial||0,'{"scope":"synthetic"}');
  }
  for(const kind of ['global_loot_modifiers','data_maps','fuel','compost','worldgen','client_language','client_icons']) row('capabilities',kind,'unavailable',0,0,0,0,0,'{"reason":"not collected"}');
  db.exec('COMMIT'); db.close();
  const sha256=createHash('sha256').update(readFileSync(file)).digest('hex');
  writeFileSync(path.join(directory,'publication.json'),json({format,version:1,uuid,sha256,database:'snapshot.sqlite'})+'\n');
  return file;
}
