/**
 * Projects, spaces, websites, bookings, enquiries and the rest: from DATA_DIR's files into
 * PostgreSQL, and back (deploy/DOCUMENTS.md). Never changes or deletes a file in DATA_DIR.
 *
 *   npm run db:documents                         dry run: what an import would do, changes nothing
 *   npm run db:documents -- --apply              import, in one transaction (all or nothing)
 *   npm run db:documents -- --export <empty folder> [--carry-disk] [--release]
 *
 * Import options: --skip-conflicts, --skip-invalid (import the rest, report those),
 * --sync-deletions (delete what was imported but whose file is gone, if PostgreSQL didn't change
 * it since; --force when DATA_DIR has no projects at all, or to write files in after the API has
 * run on PostgreSQL, when they are older than it), --import-missing-users (accounts only
 * in DATA_DIR/users; never on by default: an account deleted since may come back),
 * --check-storage (look for every referenced asset in ASSET_DIR or the bucket),
 * --report <file.json> (the whole report; it names accounts' emails, keep it off git).
 * Stop the API first: an import refuses to run beside a PostgreSQL-mode API, and fails without
 * writing if a file changes while it runs.
 */
import 'dotenv/config';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../src/dataDir.js';
import { runImport, runExport } from './documents-data.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const known = ['--apply', '--dry-run', '--skip-conflicts', '--skip-invalid', '--sync-deletions', '--force', '--import-missing-users', '--check-storage', '--report', '--export', '--release', '--carry-disk'];
const unknown = args.filter((a, i) => a.startsWith('--') ? !known.includes(a) : !['--report', '--export'].includes(args[i - 1]));
if (unknown.length) { console.error(`Unknown: ${unknown.join(' ')}. See the top of scripts/migrate-documents.js.`); process.exit(2); }
if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL (server/.env) first.'); process.exit(2); }
if ((flag('--release') || flag('--carry-disk')) && !value('--export')) { console.error('--release and --carry-disk require --export <folder>.'); process.exit(2); }

const { pool } = await import('../src/db.js');
const line = (s = '') => console.log(s);
try {
  if (value('--export')) {
    const out = await runExport(pool, path.resolve(value('--export')), {
      release: flag('--release'), carryFrom: flag('--carry-disk') ? DATA_DIR : undefined
    });
    line(`Exported ${out.documents} document(s) as ${out.files} file(s) into ${out.outDir}, and read them back: identical.`);
    for (const [c, n] of Object.entries(out.counts)) if (n) line(`  ${c.padEnd(14)} ${n}`);
    line(out.released
      ? 'Released: PostgreSQL no longer counts as holding the documents. Put these files in DATA_DIR and start the API with DOCUMENT_STORE=files.'
      : 'Not released (no --release): a PostgreSQL-mode API can still start on these tables.');
  } else {
    let storageIds;
    if (flag('--check-storage')) {
      const storage = await import('../src/storage.js');
      storageIds = new Set((await storage.inventory()).keys());
    }
    const r = await runImport(pool, DATA_DIR, {
      apply: flag('--apply'), skipConflicts: flag('--skip-conflicts'), skipInvalid: flag('--skip-invalid'), syncDeletions: flag('--sync-deletions'),
      force: flag('--force'), importMissingUsers: flag('--import-missing-users'), storageIds
    });
    line(`${r.mode === 'apply' ? 'Import' : 'Dry run'}: ${r.documents} document(s) in ${r.files} file(s) under ${r.dataDir}`);
    line(`Document store state in PostgreSQL: ${r.state ? `${r.state.store} (${r.state.at})` : 'none yet'}`);
    line();
    const actions = ['new', 'update', 'unchanged', 'kept', 'conflict', 'removed', 'postgres-only'];
    line(`  ${'collection'.padEnd(14)}${actions.map((a) => a.padStart(14)).join('')}`);
    for (const [c, s] of Object.entries(r.summary)) line(`  ${c.padEnd(14)}${actions.map((a) => String(s[a] ?? '').padStart(14)).join('')}`);
    const list = (title, rows, show) => { if (rows.length) { line(); line(`${title} (${rows.length}):`); for (const x of rows.slice(0, 25)) line(`  ${show(x)}`); if (rows.length > 25) line('  …'); } };
    list('Conflicts, never overwritten', r.conflicts, (x) => `${x.collection} ${x.key}: ${x.why}`);
    list('Kept as PostgreSQL has them', r.kept, (x) => `${x.collection} ${x.key}: ${x.why}`);
    list('Imported, file since removed', r.removed, (x) => `${x.collection} ${x.key}${flag('--sync-deletions') ? '' : ' (kept; --sync-deletions deletes)'}`);
    list('Only in PostgreSQL (made there, never in the files)', r.postgresOnly, (x) => `${x.collection} ${x.key}`);
    list('Invalid files, not imported', r.invalid, (x) => `${x.file}: ${x.reason}`);
    list('Warnings', r.warnings, (x) => `${x.file}: ${x.reason}`);
    list('Left on disk', r.ignored.filter((x) => x.path.endsWith('/')), (x) => `${x.path}: ${x.reason}`);
    const a = r.accounts;
    line();
    line(`Accounts: ${a.inBoth.length} in both (PostgreSQL's kept), ${a.onlyInPostgres.length} only in PostgreSQL, ${a.onlyInFiles.length} only in DATA_DIR/users, ${a.conflicts.length} conflicting, ${a.invalid.length} unreadable.`);
    list('Only in DATA_DIR/users (not imported unless --import-missing-users)', a.onlyInFiles, (x) => `${x.id} ${x.email} (${x.role})`);
    list('Conflicting accounts', a.conflicts, (x) => `${x.id} ${x.email}: ${x.why}`);
    if (a.imported) line(`  imported: ${a.imported.added}`);
    list('References to nothing (reported, not repaired)', r.references.dangling, (x) => `${x.where}: ${x.what}`);
    line();
    line(`Assets: ${r.references.assets.referenced} referenced, ${r.references.assets.missing.length} not found.`);
    list('Referenced assets not found', r.references.assets.missing, (x) => `${x.assetId} (${x.usedBy.join(', ')}): ${x.where}`);
    if (value('--report')) {
      await fs.writeFile(path.resolve(value('--report')), JSON.stringify(r, null, 2));
      line(); line(`Full report: ${path.resolve(value('--report'))}`);
    }
    line();
    if (r.refused.length) { for (const x of r.refused) line(`REFUSED: ${x}`); process.exitCode = 1; }
    else if (r.applied) line(`Imported and reconciled: ${r.written} written, ${r.deleted} deleted, ${r.reconciled.documents} checked (import ${r.importId}).`);
    else line('Dry run: nothing was written. Add --apply to import.');
  }
} catch (err) {
  // pg errors can carry connection details; print the message only
  console.error(`Failed, nothing was written: ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
