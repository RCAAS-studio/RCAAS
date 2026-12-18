// The database and the data folder, while the API keeps running (deploy/DOCUMENTS.md). Called by
// Backup-Database.ps1 through with-env.mjs, which supplies DATABASE_URL and DATA_DIR from the API's
// env file; nothing here prints them. pg_dump reads one consistent snapshot; DATA_DIR's files are
// each written whole, so each is complete (a save made during tar may land in the next backup).
//
//   node backup-database.mjs <new empty folder> <DATA_DIR when the env file names none>
//
// Writes rcaas_db.dump (pg_dump custom format, checked with pg_restore --list), data.tar.gz
// (DATA_DIR without scans and unfinished uploads, checked by listing it) and manifest.json
// (SHA-256 of each, row counts per app table). PG_BIN: the folder with pg_dump.exe, psql.exe.
import { mkdir, readdir, writeFile, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { postgresEnv } from './postgres-env.mjs';
import { createSession } from '../server/src/db.js';

const [outArg, defaultData] = process.argv.slice(2);
const exe = (name) => (process.env.PG_BIN ? path.join(process.env.PG_BIN, process.platform === 'win32' ? `${name}.exe` : name) : name);
// Windows' own tar (bsdtar): Git's GNU tar on PATH reads "C:\..." as a remote host
const TAR = process.platform === 'win32' && existsSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'))
  ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
const within = (parent, child) => { const rel = path.relative(parent, child); return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

function run(executable, args, { env = process.env, cwd } = {}) {
  const r = spawnSync(executable, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  // tool errors can carry connection details: never echoed
  if (r.error || r.status !== 0) throw new Error(`${path.basename(executable)} failed (exit ${r.status ?? r.error?.code}); check PG_BIN, the database's reachability and permissions.`);
  return r.stdout;
}
const sha256 = async (file) => {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex');
};

try {
  if (!outArg) throw new Error('Usage: node backup-database.mjs <new empty folder> <default DATA_DIR>');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set in the env file.');
  const out = path.resolve(outArg);
  const dataDir = path.resolve(process.env.RCAAS_BACKUP_DATA_DIR || process.env.DATA_DIR || defaultData || '');
  if (!(await stat(dataDir).catch(() => null))?.isDirectory()) throw new Error(`DATA_DIR ${dataDir} is not a folder.`);
  if (within(dataDir, out)) throw new Error('The backup folder must be outside DATA_DIR.');
  await mkdir(out, { recursive: true });
  if ((await readdir(out)).length) throw new Error('The backup folder must be new or empty.');
  const pgEnv = postgresEnv(process.env.DATABASE_URL, process.env.DATABASE_CA_FILE);

  // Use the same database snapshot for the row counts and dump, even while writes continue.
  const session = createSession();
  let counts;
  try {
    await session.connect();
    await session.query('begin isolation level repeatable read read only');
    const { rows: [snapshot] } = await session.query('select pg_export_snapshot() as id');
    run(exe('pg_dump'), ['--no-password', '--format=custom', '--lock-wait-timeout=60s', `--snapshot=${snapshot.id}`, '--file=rcaas_db.dump'], { env: pgEnv, cwd: out });
    const { rows } = await session.query(`select table_name, (xpath('/row/c/text()', query_to_xml(
      format('select count(*) as c from app.%I', table_name), false, true, '')))[1]::text as count
      from information_schema.tables where table_schema = 'app' and table_type = 'BASE TABLE' order by 1`);
    counts = Object.fromEntries(rows.map((r) => [r.table_name, Number(r.count)]));
    await session.query('commit');
  } finally { await session.end(); }
  const toc = run(exe('pg_restore'), ['--list', 'rcaas_db.dump'], { cwd: out });
  if (!/TABLE DATA app users /.test(toc)) throw new Error('The dump has no app.users data: is DATABASE_URL the RCAAS database?');
  const version = run(exe('pg_dump'), ['--version']).trim();

  // 2. DATA_DIR: documents (in file mode), accounts' old files, guests' attachments; not scans or unfinished uploads
  const excluded = ['assets', 'uploads-staging', 'upload-owners'];
  run(TAR, ['-czf', 'data.tar.gz', ...excluded.flatMap((d) => ['--exclude', `./${d}`]), '--exclude', '*.tmp', '--exclude', '.health-*', '-C', dataDir, '.'], { cwd: out });
  const entries = run(TAR, ['-tzf', 'data.tar.gz'], { cwd: out }).split(/\r?\n/).filter(Boolean);
  if (entries.some((e) => excluded.some((d) => e.startsWith(`./${d}/`)))) throw new Error('tar did not leave out the asset or upload folders.');

  const manifest = {
    createdAt: new Date().toISOString(), database: pgEnv.PGDATABASE, pgDump: version, dataDir,
    documentStore: (process.env.DOCUMENT_STORE || 'files').trim().toLowerCase(), excluded, dataEntries: entries.length, rowCounts: counts, files: {}
  };
  for (const name of (await readdir(out)).sort()) manifest.files[name] = { bytes: (await stat(path.join(out, name))).size, sha256: await sha256(path.join(out, name)) };
  await writeFile(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  console.log(`Backed up ${pgEnv.PGDATABASE} (${Object.values(counts).reduce((a, b) => a + b, 0)} rows in ${Object.keys(counts).length} tables) and ${entries.length} DATA_DIR entries.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
