#!/usr/bin/env node
// Offline v1 entry. This import chain has no provider/project database dependencies.
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
try {
  const {runLoggedQuery}=require('../packages/snapshot/dist/journal.js');
  const result=runLoggedQuery(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result)+'\n');
  if(result.error)process.exitCode=1;
} catch(error) {
  process.stdout.write(JSON.stringify({snapshot:null,summary:{scope:'response',result_status:'error',matched:null,returned:0,offset:0,semantic_status:'unavailable',current_game_state:null,next_action:null},results:[],pagination:{matched:null,returned:0,next_cursor:null},coverage:{status:'unavailable',domains:[],unexplained:0,gaps:[]},execution:{finished:true,truncated:false,limits:[],stops:[]},error:{code:'IO_ERROR',message:error.message}})+'\n');
  process.exitCode=1;
}
