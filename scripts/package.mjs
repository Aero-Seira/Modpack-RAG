#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { root } from './check-environment.mjs';

const flags={};for(let i=2;i<process.argv.length;i+=2)flags[process.argv[i].slice(2)]=process.argv[i+1];
const version=readFileSync(path.join(root,'exporter/gradle.properties'),'utf8').match(/^mod_version=(.+)$/m)[1].trim();
const output=path.resolve(flags.output??path.join(root,'.local/releases',Date.now().toString()));
const directory=path.join(output,'modpack-rag-'+version);if(existsSync(directory))throw Error('Use a new package directory');mkdirSync(directory,{recursive:true});
const excluded=new Set(['.local','.vscode','.idea','.DS_Store','.modpack-rag','secrets','node_modules','__pycache__','.gradle','build','dist','run','out','logs']);
const filter=file=>!excluded.has(path.basename(file))&&!/\.(sqlite|db)(-|$)|\.log$/.test(file);
const skill='.agents/skills/modpack-rag-query';
for(const name of ['LICENSE','README.md','README.zh-CN.md','AGENTS.md','.gitignore','.node-version','toolchain.json','docs','exporter','tools','scripts',skill])cpSync(path.join(root,name),path.join(directory,name),{recursive:true,filter});
const jar='exporter/build/libs/modpack-rag-exporter-'+version+'.jar';
mkdirSync(path.dirname(path.join(directory,jar)),{recursive:true});cpSync(path.join(root,jar),path.join(directory,jar));
cpSync(path.join(root,'tools/packages/snapshot/dist'),path.join(directory,'tools/packages/snapshot/dist'),{recursive:true});
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const dependencies={format:'modpack-rag.delivery',version,snapshot:{format:'modpack-rag.snapshot',version:1},toolchain:JSON.parse(readFileSync(path.join(root,'toolchain.json'),'utf8')),runtime_dependencies:['Node built-ins for baseline JSON CLI and MCP server','Embedding and reranking via direct API; see tools/semantic/README.md','Minecraft 1.21.1 + JDK 21 + NeoForge for collector','SQLite JDBC 3.53.2.0 embedded in collector JAR'],entry:'tools/scripts/agent-query.mjs',mcp_entry:'tools/scripts/mcp-server.mjs',collector:jar,agent_skill:skill+'/SKILL.md',source_included:true};
writeFileSync(path.join(directory,'delivery.json'),JSON.stringify(dependencies,null,2)+'\n');
const walk=dir=>readdirSync(dir).sort().flatMap(name=>{const file=path.join(dir,name);return statSync(file).isDirectory()?walk(file):[file];});
const checksums=Object.fromEntries(walk(directory).map(file=>[path.relative(directory,file),sha(file)]));writeFileSync(path.join(directory,'checksums.json'),JSON.stringify(checksums,null,2)+'\n');
const archive=path.join(output,'modpack-rag-'+version+'.tar.gz');const packed=spawnSync('tar',['-czf',archive,'-C',output,path.basename(directory)],{encoding:'utf8'});if(packed.status!==0)throw Error(packed.stderr);
const clean=path.join(output,'clean install with spaces');mkdirSync(clean,{recursive:true});const extracted=spawnSync('tar',['-xzf',archive,'-C',clean],{encoding:'utf8'});if(extracted.status!==0)throw Error(extracted.stderr);
const install=path.join(clean,path.basename(directory));for(const [file,expected]of Object.entries(checksums))if(sha(path.join(install,file))!==expected)throw Error('Checksum mismatch: '+file);
const run=(args)=>{const response=spawnSync(process.execPath,args,{cwd:install,encoding:'utf8'});if(response.status!==0)throw Error(response.stderr+'\n'+response.stdout);return JSON.parse(response.stdout);};
const demo=run(['scripts/demo.mjs',path.join(clean,'synthetic demo')]);
const workflow=run(['scripts/validate-workflow.mjs',path.join(clean,'workflow')]);
const discovery=run(['scripts/validate-discovery.mjs',path.join(clean,'discovery')]);
const v13Commands=run(['scripts/validate-v13-commands.mjs',path.join(clean,'v13-commands')]);
const mcp=run(['scripts/validate-mcp.mjs',path.join(clean,'mcp')]);
const apiRerank=run(['scripts/validate-api-rerank.mjs',path.join(clean,'api-rerank')]);
const apiEmbedding=run(['scripts/validate-api-embedding.mjs',path.join(clean,'api-embedding')]);
const apiSetup=run(['scripts/validate-api-setup.mjs',path.join(clean,'api-setup')]);
const help=run(['tools/scripts/agent-query.mjs','--help']);
for(const command of ['references','audit','path','substitutes'])if(!help.results[0].commands.includes(command))throw Error('CLI help missing '+command);
const real=[];
if(flags['real-report']){
 const runtime=JSON.parse(readFileSync(flags['real-report'],'utf8'));
 for(const args of [['find','--kind','item','--id','minecraft:iron_ingot'],['show','--kind','recipe','--id','create:emptying/honey_bottle'],['references','--kind','item','--id','minecraft:iron_ingot','--level','interpreted'],['diff','--before',runtime.before,'--after',runtime.after,'--kind','recipe','--id','modpack_rag_validation:reversible']]){
  const response=run(['tools/scripts/agent-query.mjs','--snapshot',runtime.before,'--cache-dir',path.join(clean,'real-cache'),...args]);if(response.error||!response.results.length)throw Error('Real replay failed');if(args[0]==='diff'&&!response.results.some(r=>r.layer==='tag_dependency'&&r.before.evidence_levels.includes('interpreted')))throw Error('Real dependency evidence level missing');real.push({command:args,returned:response.pagination.returned,snapshot:response.snapshot.sha256});
 }
}
const report={status:'passed',id:'D01',directory,archive,archive_sha256:sha(archive),files:Object.keys(checksums).length,clean_directory:install,demo,workflow,discovery,v13Commands,mcp,apiRerank,apiEmbedding,apiSetup,real_queries:real};writeFileSync(path.join(output,'delivery-report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
