#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { checkEnvironment,root } from './check-environment.mjs';
import { checkSnapshotContract } from './check-snapshot-contract.mjs';

const flags={};for(let i=2;i<process.argv.length;i+=2){if(!process.argv[i].startsWith('--')||!process.argv[i+1])throw Error('Use --suite synthetic|game --output <new-directory> [--config <environment.json>]');flags[process.argv[i].slice(2)]=process.argv[i+1];}
const suite=flags.suite??'synthetic';const output=path.resolve(flags.output??path.join(root,'.local/validation',suite+'-'+Date.now()));mkdirSync(output,{recursive:true});
function sources(directory){return readdirSync(directory,{withFileTypes:true}).flatMap(d=>['node_modules','dist','build','.gradle','.git','.local','.pnpm-store','.modpack-data','.modpack-rag','secrets'].includes(d.name)?[]:d.isDirectory()?sources(path.join(directory,d.name)):[path.join(directory,d.name)]);}
const digest=createHash('sha256');for(const file of sources(root).sort()){digest.update(path.relative(root,file));digest.update(readFileSync(file));}
const source_sha256=digest.digest('hex');
const report={suite,status:'failed',source_sha256,tools:{node:process.versions.node,expected:JSON.parse(readFileSync(path.join(root,'toolchain.json'),'utf8'))},entries:[]};
async function step(name,fn){const begin=performance.now();try{const detail=await fn();if(detail?.status&&detail.status!=='passed')throw Error(JSON.stringify(detail));report.entries.push({name,input_sha256:source_sha256,tools:report.tools,status:'passed',duration_ms:performance.now()-begin,detail});process.stderr.write(name+': passed\n');return true;}catch(error){report.entries.push({name,input_sha256:source_sha256,tools:report.tools,status:'failed',duration_ms:performance.now()-begin,failure_location:path.join(output,name+'.log'),error:error.stack});process.stderr.write(name+': failed\n');return false;}}
function command(name,exe,args,cwd=root){return new Promise((resolve,reject)=>{const child=spawn(exe,args,{cwd,env:process.env,stdio:['ignore','pipe','pipe']});let log='';child.stdout.on('data',b=>log+=b);child.stderr.on('data',b=>log+=b);child.on('error',reject);child.on('exit',code=>{writeFileSync(path.join(output,name+'.log'),log);if(code===0)resolve({status:'passed',command:[exe,...args],log:name+'.log'});else reject(Error(`Exit ${code}: ${log.slice(-4000)}`));});});}
if(suite==='synthetic'){
  await step('environment',()=>checkEnvironment(path.join(output,'environment.json')));
  await step('snapshot-contract',()=>checkSnapshotContract());
  const ci = process.env.CI === 'true';
  const store = path.join(root, '.local/pnpm-store');
  const gradleOffline = !ci && (process.env.MODPACK_RAG_OFFLINE === '1' || existsSync(store)) ? ['--offline'] : [];
  const javaFile=path.join(output,'java-written.sqlite');
  await step('exporter-build-publication',()=>command('exporter-build-publication',process.execPath,['scripts/run-gradle.mjs','exporter','build','snapshotProbe','publisherProbe','capturedBatchProbe','-PprobeBatchDatabase='+path.join(output,'batch-probe.sqlite'),'-PprobeDatabase='+javaFile,'-PprobeDirectory='+path.join(output,'publication'),...gradleOffline,'--no-daemon']));
  const pnpm=process.env.PNPM_BIN||'pnpm';
  const offline = !ci && existsSync(store) ? ['--offline', '--store-dir', store] : [];
  await step('dependencies',()=>command('dependencies',pnpm,['install','--frozen-lockfile',...offline],path.join(root,'tools')));
  await step('tools-build',()=>command('tools-build',pnpm,['build'],path.join(root,'tools')));
  await step('typecheck',()=>command('typecheck',pnpm,['typecheck'],path.join(root,'tools')));
  await step('acceptance',async()=>{const {runAcceptance}=await import('./acceptance.mjs');return runAcceptance(path.join(output,'synthetic'));});
  await step('query-content',()=>command('query-content',process.execPath,['scripts/validate-query-content.mjs',path.join(output,'content')]));
  await step('task-workflow',()=>command('task-workflow',process.execPath,['scripts/validate-workflow.mjs',path.join(output,'workflow')]));
  await step('discovery',()=>command('discovery',process.execPath,['scripts/validate-discovery.mjs',path.join(output,'discovery')]));
  await step('v13-commands',()=>command('v13-commands',process.execPath,['scripts/validate-v13-commands.mjs',path.join(output,'v13-commands')]));
  await step('mcp',()=>command('mcp',process.execPath,['scripts/validate-mcp.mjs',path.join(output,'mcp')]));
  await step('api-rerank',()=>command('api-rerank',process.execPath,['scripts/validate-api-rerank.mjs',path.join(output,'api-rerank')]));
  await step('api-embedding',()=>command('api-embedding',process.execPath,['scripts/validate-api-embedding.mjs',path.join(output,'api-embedding')]));
  await step('api-setup',()=>command('api-setup',process.execPath,['scripts/validate-api-setup.mjs',path.join(output,'api-setup')]));
  await step('java-to-typescript',async()=>{const {createRequire}=await import('node:module');const require=createRequire(import.meta.url);const {Snapshot}=require('../tools/packages/snapshot/dist/index.js');const snapshot=new Snapshot(javaFile);try{if(snapshot.objects()[0]?.id!=='demo:java_written')throw Error('Java-written object missing');return {status:'passed',uuid:snapshot.identity.uuid};}finally{snapshot.close();}});
}else if(suite==='game'){
  await step('game',async()=>{if(!flags.config)throw Error('--config required');const {verifyGame}=await import('./verify-game.mjs');return verifyGame(JSON.parse(readFileSync(flags.config,'utf8')),output);});
}else await step('arguments',()=>{throw Error('Unknown suite '+suite);});
report.status=report.entries.every(e=>e.status==='passed')?'passed':'failed';writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:report.status,suite,output,passed:report.entries.filter(e=>e.status==='passed').length,failed:report.entries.filter(e=>e.status==='failed').length}));if(report.status!=='passed')process.exitCode=1;
