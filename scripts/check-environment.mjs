import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The configured minimum is a stable semantic version.
export function requireMinimum(name, actual, minimum) {
  const match = /^(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(actual);
  const parts = minimum.split('.').map(Number);
  if (match) {
    const difference = parts.map((part, i) => Number(match[i + 1]) - part).find(n => n !== 0);
    if (difference > 0 || difference === undefined && !match[4]) return;
  }
  throw Error(`Expected ${name} >= ${minimum}, got ${actual}`);
}
export function checkEnvironment(output = path.join(root, '.local/validation/environment-report.json')) {
  const expected = JSON.parse(readFileSync(path.join(root, 'toolchain.json'), 'utf8'));
  const checks = [];
  function check(name, fn) {
    try { checks.push({ name, status: 'passed', ...fn() }); }
    catch (error) { checks.push({ name, status: 'failed', error: error.message }); }
  }
  function command(exe, args) {
    const r = spawnSync(exe, args, { encoding: 'utf8', timeout: 15000 });
    if (r.error || r.status !== 0) throw Error(r.error?.message ?? r.stderr);
    return (r.stdout + r.stderr).trim();
  }
  check('node', () => {
    requireMinimum('Node', process.versions.node, expected.nodeMin);
    return { version: process.versions.node, executable: process.execPath };
  });
  check('pnpm', () => {
    const version = command(process.env.PNPM_BIN || 'pnpm', ['--version']);
    requireMinimum('pnpm', version, expected.pnpmMin);
    return { version };
  });
  for (const name of ['java', 'javac']) check(name, () => {
    const executable = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', name) : name;
    const version = command(executable, ['-version']);
    if (!new RegExp(`(?:version "|javac )${expected.javaMajor}\\.`).test(version)) throw Error(`JDK ${expected.javaMajor} required: ${version}; set JAVA_HOME to a complete JDK`);
    return { version, executable };
  });
  check('sqlite-readonly-unicode', () => {
    mkdirSync(path.dirname(output), { recursive: true });
    const temp = mkdtempSync(path.join(path.dirname(output), 'probe-'));
    try {
      const file = path.join(temp, 'probe.sqlite');
      const db = new DatabaseSync(file);
      db.exec("CREATE TABLE probe(value TEXT); INSERT INTO probe VALUES ('铁锭_a%\\'); CREATE VIRTUAL TABLE search USING fts5(value, tokenize='trigram')");
      const version = db.prepare('SELECT sqlite_version() AS version').get().version;
      const extensions = db.prepare('PRAGMA compile_options').all().map(r => r.compile_options);
      db.close();
      const ro = new DatabaseSync(file, { readOnly: true });
      try {
        if (ro.prepare("SELECT count(*) AS n FROM probe WHERE instr(value, ?) > 0").get('铁锭').n !== 1) throw Error('Chinese substring probe failed');
        let refused = false;
        try { ro.exec("INSERT INTO probe VALUES ('write')"); } catch { refused = true; }
        if (!refused) throw Error('Read-only connection accepted a write');
      } finally { ro.close(); }
      return { version, extensions, readonlyWriteRejected: true, chineseSubstring: true, fts5Trigram: true };
    } finally { rmSync(temp, { recursive: true, force: true }); }
  });
  const report = { status: checks.every(c => c.status === 'passed') ? 'passed' : 'failed', expected, checks };
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const report = checkEnvironment(process.argv[2]);
    console.log(JSON.stringify(report));
    if (report.status !== 'passed') process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
