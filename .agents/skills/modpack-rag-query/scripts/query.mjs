#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const skillDirectory=path.dirname(path.dirname(realpathSync(fileURLToPath(import.meta.url))));
try {
  const args=process.argv.slice(2);
  let explicitRoot;
  const index=args.indexOf('--tool-root');
  if(index>=0){
    if(!args[index+1]||args[index+1].startsWith('--'))throw Error('--tool-root requires a directory');
    explicitRoot=args[index+1];args.splice(index,2);
  }
  const configuration=path.join(skillDirectory,'tool-location.json');
  const installed=existsSync(configuration)?JSON.parse(readFileSync(configuration,'utf8')):{};
  let root=explicitRoot||process.env.MODPACK_RAG_HOME||process.env.MODPACK_DATA_HOME||installed.tool_root;
  if(!root){
    for(let directory=skillDirectory;;directory=path.dirname(directory)){
      if(existsSync(path.join(directory,'tools/scripts/agent-query.mjs'))){root=directory;break;}
      if(path.dirname(directory)===directory)break;
    }
  }
  if(!root)throw Error('Tool location missing; run Modpack-RAG scripts/install-agent-skill.mjs or set MODPACK_RAG_HOME');
  root=path.resolve(root);
  const entry=path.join(root,'tools/scripts/agent-query.mjs');
  if(!existsSync(entry)||!existsSync(path.join(root,'toolchain.json')))throw Error('Invalid Modpack-RAG directory: '+root);
  const executable=installed.node_executable||process.execPath;
  if(args.length===1&&args[0]==='--print-tool-root'){
    console.log(JSON.stringify({tool_root:root,entry,node_executable:executable}));
  }else{
    const child=spawnSync(executable,[entry,...args],{stdio:'inherit'});
    if(child.error)throw child.error;
    process.exitCode=child.status??1;
  }
}catch(error){
  console.log(JSON.stringify({snapshot:null,summary:{scope:'response',result_status:'error',matched:null,returned:0,offset:0,semantic_status:'unavailable',current_game_state:null,next_action:null},results:[],pagination:{matched:null,returned:0,next_cursor:null},coverage:{status:'unavailable',domains:[],unexplained:0,gaps:['Tool configuration failed']},execution:{finished:true,truncated:false,limits:[],stops:[]},error:{code:'IO_ERROR',message:error.message}}));
  process.exitCode=1;
}
