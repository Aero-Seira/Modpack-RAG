import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { root } from './check-environment.mjs';
import { fileURLToPath } from 'node:url';

export function checkSnapshotContract(directory = path.join(root, '.local/validation')) {
  mkdirSync(directory, {recursive:true});
  const temp = mkdtempSync(path.join(directory, 'contract-'));
  const java = name => process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', name) : name;
  const run = (exe,args) => {
    const result = spawnSync(exe,args,{cwd:root,encoding:'utf8'});
    if (result.error || result.status !== 0) throw Error(result.error?.message || result.stderr);
    return result.stdout.trim();
  };
  try {
    const base = 'exporter/src/main/java/io/github/aeroseira/modpack_rag/db/';
    run(java('javac'), ['--release','21','-d',temp,...['SnapshotSchema','SnapshotDatabase','SnapshotPublisher'].map(n=>base+n+'.java'),'exporter/validation/SnapshotSchemaProbe.java']);
    const [version,...encoded] = run(java('java'),['-cp',temp,'SnapshotSchemaProbe']).split(/\r?\n/);
    const fixed = JSON.parse(readFileSync(path.join(root,'exporter/validation/snapshot-schema.json'),'utf8'));
    assert.equal(Number(version),fixed.version);
    assert.deepEqual(encoded.map(e=>Buffer.from(e,'base64').toString('utf8')),fixed.ddl);
    const db = new DatabaseSync(path.join(temp,'contract.sqlite'));
    try {
      db.exec('PRAGMA foreign_keys=ON');
      for (const sql of fixed.ddl) db.exec(sql);
      db.exec("INSERT INTO tags VALUES ('minecraft:item','demo:empty','ok',1),('minecraft:block','demo:empty','ok',1),('minecraft:item','demo:failed','failed',0)");
      assert.equal(db.prepare('SELECT count(*) AS n FROM tags').get().n,3);
      assert.throws(()=>db.exec("INSERT INTO tag_members VALUES ('minecraft:item','demo:missing','demo:x')"));
      assert.throws(()=>db.exec("INSERT INTO objects VALUES ('item','demo:x','demo',NULL,'invented','{}')"));
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    } finally { db.close(); }
    return {status:'passed',version:Number(version),ddl:fixed.ddl.length};
  } finally { rmSync(temp,{recursive:true,force:true}); }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(checkSnapshotContract(process.argv[2]))); }
  catch(error) { console.error(error); process.exitCode=1; }
}
