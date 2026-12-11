#!/usr/bin/env node
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

import { requireMinimum } from './check-environment.mjs';

try {
  const args=process.argv.slice(2);let destination,update=false;
  for(let i=0;i<args.length;i++){
    if(args[i]==='--dest'&&args[i+1]&&!args[i+1].startsWith('--'))destination=args[++i];
    else if(args[i]==='--update')update=true;
    else if(args[i]==='--help'){
      console.log('node scripts/install-agent-skill.mjs [--dest <skill-directory>] [--update]\nDefault: ~/.agents/skills/modpack-rag-query; preserves the tool location and Node executable.');
      process.exit(0);
    }else throw Error('Unknown or incomplete argument: '+args[i]);
  }
  const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const source=path.join(root,'.agents/skills/modpack-rag-query');
  const expected=JSON.parse(readFileSync(path.join(root,'toolchain.json'),'utf8'));
  requireMinimum('Node', process.versions.node, expected.nodeMin);
  await import('node:sqlite');
  if(!existsSync(path.join(root,'tools/packages/snapshot/dist/query.js')))throw Error('Build tools first, or install from a complete delivery package');
  const dest=path.resolve(destination||path.join(os.homedir(),'.agents/skills/modpack-rag-query'));
  let previous=false;
  const existing=lstatSync(dest,{throwIfNoEntry:false});
  if(existing){
    if(existing.isSymbolicLink())throw Error('Destination is a symlink; choose a separate --dest directory');
    if(realpathSync(dest)===realpathSync(source))throw Error('Destination is the source skill');
    if(!update)throw Error('Destination exists; use --update only for an installation created by this script');
    const marker=path.join(dest,'tool-location.json');
    if(!existsSync(marker)||JSON.parse(readFileSync(marker,'utf8')).format!=='modpack-rag.skill-installation')throw Error('Destination is not a managed Modpack-RAG skill installation');
    previous=true;
  }
  // Staging and the retained backup stay beside the discovery directory, not inside it.
  const skillsDirectory=path.dirname(dest),storage=path.join(path.dirname(skillsDirectory),'.modpack-rag-skill-installs');
  mkdirSync(storage,{recursive:true});mkdirSync(skillsDirectory,{recursive:true});
  const temporary=mkdtempSync(path.join(storage,'stage-'));let backup;
  try{
    cpSync(source,path.join(temporary,'skill'),{recursive:true});
    writeFileSync(path.join(temporary,'skill/tool-location.json'),JSON.stringify({format:'modpack-rag.skill-installation',version:1,tool_root:root,node_executable:process.execPath},null,2)+'\n');
    if(previous){backup=path.join(storage,'previous-'+randomUUID());renameSync(dest,backup);}
    try{renameSync(path.join(temporary,'skill'),dest);}catch(error){if(backup)renameSync(backup,dest);throw error;}
  }finally{rmSync(temporary,{recursive:true,force:true});}
  console.log(JSON.stringify({status:'installed',skill:dest,tool_root:root,node_executable:process.execPath,previous_backup:backup??null,next:'Available on the next turn; restart your agent if the skill does not appear'}));
}catch(error){console.error(error.message);process.exitCode=1;}
