/**
 * Where the API's business documents live (2026-12-17). Every JSON store (store.js, the website,
 * bookings, enquiries, activity, visit counts, the upload catalogue, the outbox, settings) reads
 * and writes through these functions, so the same documents, ids and order come back from either:
 *
 *   files (default)    DATA_DIR/<collection>/<key>.json, written whole (dataDir.js), as before
 *   postgres           DOCUMENT_STORE=postgres: the app.* tables of db/002_documents.sql
 *
 * Switch only after `npm run db:documents -- --apply` has copied the files in (deploy/DOCUMENTS.md);
 * openDocumentStore() refuses to start either mode on the other's stale copy. Not documents, so in
 * DATA_DIR in both: uploads in progress (uploads-staging, upload-owners), guests' attachments, and
 * asset files (or R2). Accounts follow DATABASE_URL alone (usersStore.js), as before.
 *
 * The read-modify-write queues (writeQueue.js, reservations.js, stats.js) stay in the API process,
 * so run one API process; in postgres mode openDocumentStore() holds a lock that refuses a second.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DATA_DIR, writeFileWhole } from './dataDir.js';
import { assetsChanged } from './assetChanges.js';
import { withWriteLock } from './writeQueue.js';

export const DOCUMENT_STORE = (process.env.DOCUMENT_STORE || 'files').trim().toLowerCase();
if (!['files', 'postgres'].includes(DOCUMENT_STORE)) throw new Error('DOCUMENT_STORE must be "files" or "postgres".');
if (DOCUMENT_STORE === 'postgres' && !process.env.DATABASE_URL) throw new Error('DOCUMENT_STORE=postgres needs DATABASE_URL.');
const db = DOCUMENT_STORE === 'postgres' ? await import('./db.js') : null;

/** Each collection: its folder and file layout, and its table and key columns. `pretty`: the
 *  file store's formatting, kept so files and exports stay byte for byte as the API wrote them. */
export const COLLECTIONS = {
  properties: { dir: 'properties', pretty: true, table: 'app.properties', cols: ['id'] },
  scenes: { dir: 'scenes', pretty: true, table: 'app.scenes', cols: ['id'] },
  sceneVersions: { dir: 'scenes', pretty: true, table: 'app.scene_versions', cols: ['scene_id', 'version'], immutable: true },
  sites: { dir: 'sites', pretty: true, table: 'app.sites', cols: ['property_id'] },
  leads: { dir: 'leads', pretty: true, table: 'app.leads', cols: ['id'] },
  assetRecords: { dir: 'asset-records', pretty: false, table: 'app.asset_records', cols: ['asset_id'] },
  outbox: { dir: 'outbox', pretty: false, table: 'app.outbox', cols: ['id'] },
  stats: { dir: 'stats', pretty: false, table: 'app.stats', cols: ['property_id', 'month'] },
  settings: { dir: '', pretty: false, table: 'app.settings', cols: ['key'] }
};
const PART = /^[A-Za-z0-9_-]+$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function spec(name) {
  const c = COLLECTIONS[name];
  if (!c) throw new Error(`Unknown document collection: ${name}`);
  return c;
}
/** A key as its parts, checked so no key can become a path outside its folder. */
function partsOf(name, key) {
  const parts = Array.isArray(key) ? key : [key];
  const c = spec(name);
  const ok = parts.length === c.cols.length && parts.every((p, i) =>
    name === 'sceneVersions' && i === 1 ? Number.isInteger(p) && p > 0
      : name === 'stats' && i === 1 ? typeof p === 'string' && MONTH.test(p)
        : typeof p === 'string' && PART.test(p));
  if (!ok) throw Object.assign(new Error('Invalid document id.'), { status: 400 });
  return parts;
}
export const formatDoc = (name, doc) => (spec(name).pretty ? JSON.stringify(doc, null, 2) : JSON.stringify(doc));

/* ---------------------------------------------------------------- files */

function fileOf(name, parts) {
  const c = spec(name);
  if (name === 'sceneVersions') return path.join(DATA_DIR, c.dir, `${parts[0]}@${parts[1]}.json`);
  if (name === 'stats') return path.join(DATA_DIR, c.dir, parts[0], `${parts[1]}.json`);
  return path.join(DATA_DIR, c.dir, `${parts[0]}.json`);
}
const readdirOrNone = (dir) => fs.readdir(dir).catch((e) => (e.code === 'ENOENT' ? [] : Promise.reject(e)));
const readJson = async (file) => {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};
/** The keys a folder holds for a collection, as the file store names them. */
async function fileKeys(name, filter) {
  const c = spec(name);
  if (name === 'settings') throw new Error('Settings are read one by one.');
  if (name === 'stats') {
    const out = [];
    for (const pid of await readdirOrNone(path.join(DATA_DIR, c.dir))) {
      if (!PART.test(pid) || (filter !== undefined && pid !== filter)) continue;
      for (const f of await readdirOrNone(path.join(DATA_DIR, c.dir, pid))) if (f.endsWith('.json') && MONTH.test(f.slice(0, -5))) out.push([pid, f.slice(0, -5)]);
    }
    return out;
  }
  const names = (await readdirOrNone(path.join(DATA_DIR, c.dir))).filter((f) => f.endsWith('.json'));
  if (name === 'sceneVersions') {
    return names.map((f) => /^([A-Za-z0-9-]+)@(\d+)\.json$/.exec(f)).filter(Boolean)
      .map((m) => [m[1], Number(m[2])]).filter(([id, n]) => n > 0 && Number.isSafeInteger(n) && (filter === undefined || id === filter));
  }
  return names.filter((f) => !(name === 'scenes' && f.includes('@'))).map((f) => [f.slice(0, -5)]).filter(([k]) => PART.test(k));
}

/* ------------------------------------------------------------- postgres */

const tx = new AsyncLocalStorage();
const activeTransaction = () => {
  const scope = tx.getStore();
  return scope?.active ? scope.client : null;
};
const q = (sql, params) => (activeTransaction() ?? db.pool).query(sql, params);
const write = (sql, params) => transaction(() => activeTransaction().query(sql, params));
const where = (cols, from = 1) => cols.map((c, i) => `${c} = $${i + from}`).join(' and ');
const keyOut = (name, row) => spec(name).cols.map((c) => row[c]);
let apiSession;
let openingApi = false;
const unavailable = () => Object.assign(new Error('Document writes are temporarily unavailable.'), { status: 503 });

/* ------------------------------------------------------------ the store */

/** One document, or null. */
export async function get(name, key) {
  const parts = partsOf(name, key);
  if (!db) return readJson(fileOf(name, parts));
  const c = spec(name);
  const { rows } = await q(`select doc from ${c.table} where ${where(c.cols)}`, parts);
  return rows[0]?.doc ?? null;
}

/** Write a document whole (create or replace). */
export async function put(name, key, doc) {
  const parts = partsOf(name, key);
  const c = spec(name);
  if (c.immutable) throw new Error(`${name} are written once: use create().`);
  if (!db) {
    const file = fileOf(name, parts);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeFileWhole(file, formatDoc(name, doc));
    return;
  }
  const n = c.cols.length;
  await write(`insert into ${c.table} (${c.cols.join(', ')}, doc) values (${c.cols.map((_, i) => `$${i + 1}`).join(', ')}, $${n + 1}::json)
    on conflict (${c.cols.join(', ')}) do update set doc = excluded.doc, updated_at = now()`, [...parts, JSON.stringify(doc)]);
}

/** Write a document that must not exist yet: an EEXIST error if it does (as writeFile's 'wx'). */
export async function create(name, key, doc) {
  const parts = partsOf(name, key);
  const c = spec(name);
  if (!db) {
    const file = fileOf(name, parts);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeFileWhole(file, formatDoc(name, doc), { flag: 'wx' });
    return;
  }
  try {
    await write(`insert into ${c.table} (${c.cols.join(', ')}, doc) values (${c.cols.map((_, i) => `$${i + 1}`).join(', ')}, $${c.cols.length + 1}::json)`, [...parts, JSON.stringify(doc)]);
  } catch (err) {
    if (err.code === '23505' && err.constraint?.endsWith('_pkey')) throw Object.assign(new Error('That document already exists.'), { code: 'EEXIST' });
    throw err;
  }
}

/** Delete a document; nothing happens if there is none. */
export async function remove(name, key) {
  const parts = partsOf(name, key);
  if (!db) { await fs.rm(fileOf(name, parts), { force: true }); assetsChanged(); }
  else { const c = spec(name); await write(`delete from ${c.table} where ${where(c.cols)}`, parts); }
}

/** Every key of a collection; for sceneVersions and stats, `filter` keeps one space's or one project's. */
export async function keys(name, filter) {
  if (!db) return fileKeys(name, filter);
  const c = spec(name);
  const filtered = filter !== undefined && ['sceneVersions', 'stats'].includes(name);
  const { rows } = await q(`select ${c.cols.join(', ')} from ${c.table}${filtered ? ` where ${c.cols[0]} = $1` : ''}
    order by ${c.cols.map((col) => (col === 'version' ? col : `${col} collate "C"`)).join(', ')}`, filtered ? [filter] : []);
  return rows.map((r) => keyOut(name, r));
}

/** Every document of a collection, as { key, doc }. */
export async function list(name, filter) {
  if (!db) {
    const out = [];
    for (const key of await fileKeys(name, filter)) {
      const doc = await readJson(fileOf(name, key));
      if (doc !== null) out.push({ key, doc });
    }
    return out;
  }
  const c = spec(name);
  const filtered = filter !== undefined && ['sceneVersions', 'stats'].includes(name);
  const { rows } = await q(`select ${c.cols.join(', ')}, doc from ${c.table}${filtered ? ` where ${c.cols[0]} = $1` : ''}
    order by ${c.cols.map((col) => (col === 'version' ? col : `${col} collate "C"`)).join(', ')}`, filtered ? [filter] : []);
  return rows.map((r) => ({ key: keyOut(name, r), doc: r.doc }));
}

/**
 * Run `fn` as one change: in postgres every document call inside it commits together or not at
 * all (a publish's version and draft, a deleted space's versions and draft). In files it simply
 * runs `fn`, as before. Keep slow outside work (R2, email) out of it.
 */
export async function transaction(fn) {
  if (!db || activeTransaction()) return fn();
  const run = async (client) => {
    const scope = { client, active: true };
    try { return await tx.run(scope, fn); }
    finally { scope.active = false; }
  };
  try {
    if (openingApi) {
      // Every write uses the session that owns the lock. PostgreSQL rolls back any
      // in-flight transaction when that session dies, even before Node notices.
      return await withWriteLock('document-store-session', () => {
        if (!apiSession) throw unavailable();
        return db.inTransaction(apiSession, run);
      });
    }
    return await db.tx(async (client) => {
      // Standalone maintenance callers must also exclude a running API or migration.
      const { rows } = await client.query('select pg_try_advisory_xact_lock($1, $2) as ok', API_LOCK);
      if (!rows[0].ok) throw unavailable();
      return run(client);
    });
  } finally { assetsChanged(); }
}

/* ------------------------------------------------- bookings: one list per project */

const bookingsFile = (pid) => path.join(DATA_DIR, 'reservations', `${partsOf('sites', pid)[0]}.json`);

/** A project's bookings, in their order; [] if none. */
export async function getReservations(pid) {
  if (!db) {
    const list = await readJson(bookingsFile(pid));
    if (list === null) return [];
    if (!Array.isArray(list)) throw new Error('Invalid reservations file: expected an array.');
    return list;
  }
  partsOf('sites', pid);
  const { rows } = await q('select doc from app.reservations where property_id = $1 order by position', [pid]);
  return rows.map((r) => r.doc);
}

/** Write a project's whole list. In postgres only the rows that changed are written. */
export async function putReservations(pid, list) {
  if (!Array.isArray(list)) throw new Error('Bookings must be a list.');
  if (!db) {
    const file = bookingsFile(pid);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeFileWhole(file, JSON.stringify(list, null, 2));
    return;
  }
  partsOf('sites', pid);
  await transaction(async () => {
    await q(`insert into app.reservations (property_id, id, position, doc)
      select $1, x.id, x.position, x.doc::json from unnest($2::text[], $3::int[], $4::text[]) as x(id, position, doc)
      on conflict (property_id, id) do update set position = excluded.position, doc = excluded.doc, updated_at = now()
      where app.reservations.position <> excluded.position or app.reservations.doc::text <> excluded.doc::text`,
    [pid, list.map((r) => r?.id), list.map((_, i) => i), list.map((r) => JSON.stringify(r))]);
    await q('delete from app.reservations where property_id = $1 and not (id = any($2::text[]))', [pid, list.map((r) => r?.id)]);
  });
}

export async function removeReservations(pid) {
  if (!db) await fs.rm(bookingsFile(pid), { force: true });
  else { partsOf('sites', pid); await write('delete from app.reservations where property_id = $1', [pid]); }
}

/* ------------------------------------------------ activity: append-only per project */

const activityFile = (pid) => path.join(DATA_DIR, 'activity', `${pid}.jsonl`);
const LOG = /^[a-z0-9_-]+$/;

export async function appendActivity(pid, entry) {
  if (!LOG.test(pid)) throw Object.assign(new Error('Invalid project id.'), { status: 400 });
  if (!db) {
    await fs.mkdir(path.dirname(activityFile(pid)), { recursive: true });
    await fs.appendFile(activityFile(pid), `${JSON.stringify(entry)}\n`);
    return;
  }
  await write('insert into app.activity (property_id, entry) values ($1, $2::json)', [pid, JSON.stringify(entry)]);
}

/** Newest first. A torn line in a file (a crash mid-append) is skipped, as before. */
export async function recentActivity(pid, limit = 200) {
  if (!LOG.test(pid)) return [];
  if (db) return (await q('select entry from app.activity where property_id = $1 order by seq desc limit $2', [pid, limit])).rows.map((r) => r.entry);
  let text;
  try { text = await fs.readFile(activityFile(pid), 'utf8'); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  const out = [];
  for (const line of text.split('\n').reverse()) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* a torn last line */ }
    if (out.length >= limit) break;
  }
  return out;
}

export async function removeActivity(pid) {
  if (!LOG.test(pid)) return;
  if (!db) await fs.rm(activityFile(pid), { force: true });
  else await write('delete from app.activity where property_id = $1', [pid]);
}

/* --------------------------------------------------------------- whole-store helpers */

/** Postgres: a cheap fingerprint of the documents the asset graph reads (assetAccess.js), so its
 *  once-a-second refresh reloads only when something changed outside this process. Files: null. */
export async function changeStamp() {
  if (!db) return null;
  // ponytail: misses a hand edit that sets updated_at back; restart the API after manual SQL
  const { rows } = await q(`select concat_ws('/',
    (select count(*) || ':' || coalesce(max(updated_at)::text, '') from app.properties),
    (select count(*) || ':' || coalesce(max(updated_at)::text, '') from app.scenes),
    (select count(*) || ':' || coalesce(max(created_at)::text, '') from app.scene_versions),
    (select count(*) || ':' || coalesce(max(updated_at)::text, '') from app.sites)) as stamp`);
  return rows[0].stamp;
}

/** Every document's JSON text, for tools that look for asset ids anywhere (unused-assets.js). */
export async function allDocumentText() {
  if (!db) throw new Error('allDocumentText reads PostgreSQL only; the file tools read DATA_DIR themselves.');
  const parts = [];
  for (const c of Object.values(COLLECTIONS)) parts.push(...(await q(`select doc::text as t from ${c.table}`)).rows.map((r) => r.t));
  parts.push(...(await q('select doc::text as t from app.reservations')).rows.map((r) => r.t));
  return parts.join('\n');
}

/**
 * Called once at API start, after db.migrate(). Postgres mode: takes the one-API lock, and refuses
 * to start on tables that never received the files (or were handed back to files since). Files
 * mode with a database: refuses once a postgres-mode API has written there, so a rollback can't
 * quietly bring back the files from before. `app.settings` 'document-store' says which holds the
 * documents: 'imported' (copied in, files still in use), 'postgres', or 'files' (exported back).
 */
export async function openDocumentStore({ onLockLost } = {}) {
  if (!process.env.DATABASE_URL) return;
  const pg = db ?? await import('./db.js');
  openingApi = true;
  const client = await holdApiLock(pg, onLockLost);
  const state = (await client.query("select doc from app.settings where key = 'document-store'")).rows[0]?.doc ?? null;
  if (!db) {
    if (state?.store === 'postgres') {
      throw new Error(`Documents are kept in PostgreSQL (since ${state.at}). Start with DOCUMENT_STORE=postgres, or export them back first: npm run db:documents -- --export <empty folder> --release (deploy/DOCUMENTS.md).`);
    }
    if (state?.store === 'files' && state.exportedTo) {
      const exported = path.resolve(state.exportedTo);
      const same = process.platform === 'win32' ? exported.toLowerCase() === DATA_DIR.toLowerCase() : exported === DATA_DIR;
      if (!same) throw new Error('PostgreSQL released documents to a different DATA_DIR. Start on the verified export directory (deploy/DOCUMENTS.md).');
    }
    return;
  }
  if (state?.store === 'files') {
    throw new Error(`The documents were exported back to files on ${state.at}, so these tables are out of date. Import the files again (npm run db:documents -- --apply) before DOCUMENT_STORE=postgres.`);
  }
  if (!state) {
    const directories = new Set([...Object.values(COLLECTIONS).map(({ dir }) => dir).filter(Boolean), 'reservations', 'activity']);
    const entries = await Promise.all([...directories].map(async (dir) => [dir, await readdirOrNone(path.join(DATA_DIR, dir))]));
    const seedFiles = entries.some(([dir, files]) => dir === 'stats' ? files.some((file) => PART.test(file)) : files.some((file) => /\.jsonl?$/.test(file)));
    if (seedFiles || await readJson(fileOf('settings', ['ai-usage'])) !== null) {
      throw new Error('DOCUMENT_STORE=postgres, but nothing was imported yet and DATA_DIR still holds document files. Run npm run db:documents -- --apply first (deploy/DOCUMENTS.md), or start with DOCUMENT_STORE=files.');
    }
  }
  if (state?.store !== 'postgres') {
    await client.query(`insert into app.settings (key, doc) values ('document-store', $1::json)
      on conflict (key) do update set doc = excluded.doc, updated_at = now()`, [JSON.stringify({ store: 'postgres', at: new Date().toISOString() })]);
  }
}

/** The advisory lock a database-backed API holds for its whole life, and the migration tool tries:
 *  a second API process, or an import/export while the API runs, is refused. */
export const API_LOCK = [785355, 3]; // (785355, 1): migrations (db.js); (785355, 2): admin changes (usersStore-pg.js)
async function holdApiLock(pg, onLockLost) {
  const client = pg.createSession();
  const lost = () => {
    if (apiSession !== client) return;
    apiSession = null;
    onLockLost?.();
  };
  client.on('error', lost);
  client.on('end', lost);
  try {
    await client.connect();
    const { rows } = await client.query('select pg_try_advisory_lock($1, $2) as ok', API_LOCK);
    if (!rows[0].ok) throw new Error('Another API process (or the documents migration tool) is using this database. Run one API process.');
    apiSession = client;
    return client;
  } catch (err) {
    await client.end().catch(() => {});
    throw err;
  }
}
