#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fixture } from './fixtures.mjs';
const require=createRequire(import.meta.url);
const {runQuery}=require('../tools/packages/snapshot/dist/index.js');
const output=path.resolve(process.argv[2]??'.local/demo');mkdirSync(output,{recursive:true});
const a=fixture(path.join(output,'A')),b=fixture(path.join(output,'B'),'B');
const queries=[['--snapshot',a,'overview'],['--snapshot',a,'find','--kind','item','--id','demo:iron_ingot'],['--snapshot',a,'references','--kind','item','--id','demo:needle'],['diff','--before',a,'--after',b]];
for(const [i,args]of queries.entries()){const response=runQuery(args);if(response.error)throw Error(JSON.stringify(response.error));writeFileSync(path.join(output,`query-${i+1}.json`),JSON.stringify(response,null,2));}
console.log(JSON.stringify({status:'passed',before:a,after:b,queries:queries.length}));
