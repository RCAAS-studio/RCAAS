/**
 * The documents migration (deploy/DOCUMENTS.md), used by scripts/migrate-documents.js and its
 * tests: read DATA_DIR's document files, compare them with PostgreSQL (db/002_documents.sql), and
 * import, export or report. It never writes to DATA_DIR.
 *
 * Every run compares three texts per document: the file's (source), PostgreSQL's (destination)
 * and what the last import wrote there (app.document_import_items):
 *   new          not in PostgreSQL, never imported                 -> inserted
 *   unchanged    same text in both                                 -> nothing
 *   update       the file changed, PostgreSQL untouched since      -> PostgreSQL takes the file's
 *   kept         PostgreSQL changed since (the API, after cutover), the file didn't -> kept
 *   conflict     both changed, or never imported and different    -> never written
 *   removed      the file is gone, PostgreSQL untouched since      -> deleted only with syncDeletions
 * A document is compared as JSON.stringify(JSON.parse(file)): the API's whitespace isn't data.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { assetReferences } from '../src/assetReferences.js';
import { validateAccounts, importAccountsInto } from './import-users-data.js';

export const API_LOCK = [785355, 3]; // docStore.js holds it while a postgres-mode API runs
const sha = (text) => createHash('sha256').update(text).digest('hex');
const PART = /^[A-Za-z0-9_-]+$/;
const PID = /^[a-z0-9-]+$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Per collection: its table, key columns, and whether the API writes its files indented. */
export const TABLES = {
  properties: { table: 'app.properties', cols: ['id'], pretty: true },
  scenes: { table: 'app.scenes', cols: ['id'], pretty: true },
  sceneVersions: { table: 'app.scene_versions', cols: ['scene_id', 'version'], pretty: true },
  sites: { table: 'app.sites', cols: ['property_id'], pretty: true },
  leads: { table: 'app.leads', cols: ['id'], pretty: true },
  assetRecords: { table: 'app.asset_records', cols: ['asset_id'], pretty: false },
  outbox: { table: 'app.outbox', cols: ['id'], pretty: false },
  stats: { table: 'app.stats', cols: ['property_id', 'month'], pretty: false },
  settings: { table: 'app.settings', cols: ['key'], pretty: false },
  reservations: { table: 'app.reservations', cols: ['property_id'], pretty: true, list: true },
  activity: { table: 'app.activity', cols: ['property_id'], lines: true }
};
const ORDER = Object.keys(TABLES);

/** What stays on disk in both modes, and why (reported, never imported). */
export const KEPT_ON_DISK = {
  assets: 'scan, photo and logo files (ASSET_DIR, or R2 with ASSET_DRIVER=s3)',
  'uploads-staging': 'uploads in progress (temporary)',
  'upload-owners': 'uploads in progress (temporary)',
  attachments: "guests' event plans (binary files)",
  users: 'accounts: in PostgreSQL since DATABASE_URL was set (reported below, not imported)'
};

const readdirOrNone = (dir) => fs.readdir(dir, { withFileTypes: true }).catch((e) => (e.code === 'ENOENT' ? [] : Promise.reject(e)));

/**
 * Every document file under `dataDir`, checked as the API would read it. Returns
 * { items, invalid, warnings, ignored, users, manifest }. `items`: { collection, parts, key, file,
 * canon, sha, rows? (bookings), entries? (activity lines) }. `manifest`: file -> sha of its bytes.
 */
export async function readSource(dataDir) {
  const items = [], invalid = [], warnings = [], ignored = [], manifest = new Map();
  const bad = (file, reason) => invalid.push({ file, reason });
  const read = async (rel) => {
    const buf = await fs.readFile(path.join(dataDir, rel));
    manifest.set(rel, sha(buf));
    return buf.toString('utf8');
  };
  const parse = (rel, text) => {
    try { return JSON.parse(text); } catch { bad(rel, 'not valid JSON (a half-written or hand-edited file?)'); return undefined; }
  };
  const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const add = (collection, parts, rel, doc, extra = {}) => {
    const canon = JSON.stringify(doc);
    items.push({ collection, parts, key: parts.join('/'), file: rel, canon, sha: sha(canon), ...extra });
  };
  const oneDoc = async (collection, rel, parts, check) => {
    const doc = parse(rel, await read(rel));
    if (doc === undefined) return;
    if (!isObject(doc)) return bad(rel, 'not a JSON object');
    const problem = check?.(doc);
    if (problem) return bad(rel, problem);
    add(collection, parts, rel, doc);
  };

  for (const top of await readdirOrNone(dataDir)) {
    const name = top.name;
    if (top.isFile()) {
      if (name === 'ai-usage.json') await oneDoc('settings', name, ['ai-usage']);
      else if (name.endsWith('.tmp')) ignored.push({ path: name, reason: 'an interrupted write (never read by the API)' });
      else if (name.startsWith('.health-')) ignored.push({ path: name, reason: 'a health-check probe' });
      else warnings.push({ file: name, reason: 'not a document the API reads; left where it is' });
      continue;
    }
    if (!top.isDirectory()) continue;
    if (KEPT_ON_DISK[name] && name !== 'users') { ignored.push({ path: `${name}/`, reason: KEPT_ON_DISK[name] }); continue; }
    const dir = path.join(dataDir, name);
    const entries = (await readdirOrNone(dir)).sort((a, b) => (a.name < b.name ? -1 : 1));
    const files = [];
    for (const e of entries) {
      const rel = `${name}/${e.name}`;
      if (e.isFile() && e.name.endsWith('.tmp')) ignored.push({ path: rel, reason: 'an interrupted write (never read by the API)' });
      else if (name === 'stats' && e.isDirectory()) files.push(e);
      else if (e.isFile()) files.push(e);
      else warnings.push({ file: rel, reason: 'unexpected folder; left where it is' });
    }
    const json = (e) => e.isFile() && e.name.endsWith('.json');
    const stem = (e) => e.name.slice(0, -5);
    switch (name) {
      case 'properties':
        for (const e of files.filter(json)) {
          const id = stem(e), rel = `${name}/${e.name}`;
          if (!PID.test(id)) { bad(rel, 'a project id must be lowercase letters, digits and dashes'); continue; }
          await oneDoc('properties', rel, [id], (d) => (d.id !== id ? `its "id" (${d.id}) is not its file name` : typeof d.title !== 'string' ? 'no title' : null));
        }
        break;
      case 'scenes':
        for (const e of files.filter(json)) {
          const rel = `${name}/${e.name}`;
          const v = /^([A-Za-z0-9-]+)@(\d+)$/.exec(stem(e));
          if (v) {
            const n = Number(v[2]);
            if (!(n > 0 && n <= 2147483647)) { bad(rel, 'a published version number must be 1 or more'); continue; }
            await oneDoc('sceneVersions', rel, [v[1], n]);
          } else if (/^[A-Za-z0-9-]+$/.test(stem(e))) {
            await oneDoc('scenes', rel, [stem(e)], (d) => {
              if (d.id !== undefined && d.id !== stem(e)) warnings.push({ file: rel, reason: `its "id" (${d.id}) is not its file name; the API files it under ${stem(e)}` });
              return null;
            });
          } else bad(rel, 'a space id must be letters, digits and dashes');
        }
        break;
      case 'sites':
        for (const e of files.filter(json)) {
          const rel = `${name}/${e.name}`;
          if (!PID.test(stem(e))) { bad(rel, 'a project id must be lowercase letters, digits and dashes'); continue; }
          await oneDoc('sites', rel, [stem(e)]);
        }
        break;
      case 'leads':
        for (const e of files.filter(json)) {
          const rel = `${name}/${e.name}`;
          if (!PART.test(stem(e))) { bad(rel, 'unexpected file name'); continue; }
          await oneDoc('leads', rel, [stem(e)], (d) => (d.id !== stem(e) ? `its "id" (${d.id}) is not its file name` : null));
        }
        break;
      case 'asset-records':
        for (const e of files.filter(json)) {
          const rel = `${name}/${e.name}`;
          if (!PART.test(stem(e))) { bad(rel, 'unexpected file name'); continue; }
          await oneDoc('assetRecords', rel, [stem(e)], (d) => (d.assetId !== stem(e) ? 'its "assetId" is not its file name'
            : !Object.hasOwn(d, 'ownerId') ? 'no ownerId' : !['staging', 'ready'].includes(d.status) ? `status "${d.status}" is not staging or ready` : null));
        }
        break;
      case 'outbox':
        for (const e of files.filter(json)) {
          const rel = `${name}/${e.name}`;
          if (!PART.test(stem(e))) { bad(rel, 'unexpected file name'); continue; }
          await oneDoc('outbox', rel, [stem(e)]);
        }
        break;
      case 'stats':
        for (const p of files.filter((e) => e.isDirectory())) {
          if (!PID.test(p.name)) { bad(`stats/${p.name}/`, 'a project id must be lowercase letters, digits and dashes'); continue; }
          for (const e of (await readdirOrNone(path.join(dir, p.name))).sort((a, b) => (a.name < b.name ? -1 : 1))) {
            const rel = `stats/${p.name}/${e.name}`;
            if (e.isFile() && e.name.endsWith('.tmp')) ignored.push({ path: rel, reason: 'an interrupted write (never read by the API)' });
            else if (json(e) && MONTH.test(stem(e))) await oneDoc('stats', rel, [p.name, stem(e)]);
            else warnings.push({ file: rel, reason: 'not a month file; left where it is' });
          }
        }
        break;
      case 'reservations':
        for (const e of files.filter(json)) {
          const rel = `${name}/${e.name}`, pid = stem(e);
          if (!PID.test(pid)) { bad(rel, 'a project id must be lowercase letters, digits and dashes'); continue; }
          const list = parse(rel, await read(rel));
          if (list === undefined) continue;
          if (!Array.isArray(list)) { bad(rel, 'not a list of bookings'); continue; }
          const ids = new Set();
          const wrong = list.findIndex((r) => !isObject(r) || typeof r.id !== 'string' || !r.id || ids.size === ids.add(r.id).size);
          if (wrong >= 0) { bad(rel, `booking ${wrong + 1} has no id, or the same id as another`); continue; }
          add('reservations', [pid], rel, list, { rows: list.map((r) => ({ id: r.id, canon: JSON.stringify(r) })) });
        }
        break;
      case 'activity':
        for (const e of files) {
          const rel = `${name}/${e.name}`;
          if (!e.name.endsWith('.jsonl') || !/^[a-z0-9_-]+$/.test(e.name.slice(0, -6))) { warnings.push({ file: rel, reason: 'not an activity log; left where it is' }); continue; }
          const entries = [];
          let torn = 0;
          for (const line of (await read(rel)).split('\n')) {
            if (!line.trim()) continue;
            try {
              const entry = JSON.parse(line);
              if (isObject(entry)) entries.push(JSON.stringify(entry)); else torn += 1;
            } catch { torn += 1; }
          }
          if (torn) warnings.push({ file: rel, reason: `${torn} unreadable line(s) left out, as the API skips them (a crash mid-write)` });
          if (!entries.length) continue; // an empty log is no log
          add('activity', [e.name.slice(0, -6)], rel, null, { canon: entries.join('\n'), sha: sha(entries.join('\n')), entries });
        }
        break;
      case 'users':
        break;
      default:
        warnings.push({ file: `${name}/`, reason: 'a folder the API does not read as documents; left where it is' });
    }
  }
  // what PostgreSQL's unique indexes and the API's own rules would refuse
  const lower = new Map();
  for (const it of items.filter((x) => x.collection === 'scenes')) {
    const k = it.parts[0].toLowerCase();
    if (lower.has(k)) { bad(it.file, `${lower.get(k)} has the same id in other capitals`); it.invalid = true; } else lower.set(k, it.file);
  }
  const held = new Map();
  for (const it of items.filter((x) => x.collection === 'properties')) {
    const p = JSON.parse(it.canon);
    for (const [what, v] of [['address', p.address], ['storage folder', p.storagePrefix]]) {
      if (!v) continue;
      const k = `${what}:${v}`;
      if (held.has(k)) warnings.push({ file: it.file, reason: `its ${what} "${v}" is also ${held.get(k)}'s` }); else held.set(k, it.file);
    }
  }

  // accounts: read for the report only
  let users = [];
  const userDir = path.join(dataDir, 'users');
  for (const e of (await readdirOrNone(userDir)).filter((x) => x.isFile() && x.name.endsWith('.json'))) {
    const rel = `users/${e.name}`;
    const acc = parse(rel, await read(rel));
    if (acc !== undefined) users.push({ file: rel, account: acc });
  }
  return { items: items.filter((x) => !x.invalid), invalid, warnings, ignored, users, manifest };
}

/* ------------------------------------------------------------------ destination */

const keyOf = (collection, row) => TABLES[collection].cols.map((c) => row[c]).join('/');
/** A project with no bookings has no rows: the same as an empty list. */
const destText = (dest, collection, key, canon) => dest[collection].get(key) ?? (TABLES[collection].list && canon === '[]' ? '[]' : undefined);

/** PostgreSQL's documents as source-shaped texts: collection -> key -> canon. */
async function readDestination(client) {
  const out = Object.fromEntries(ORDER.map((c) => [c, new Map()]));
  for (const c of ORDER) {
    const t = TABLES[c];
    if (t.list) {
      const { rows } = await client.query('select property_id, doc::text as t from app.reservations order by property_id, position');
      const by = new Map();
      for (const r of rows) (by.get(r.property_id) ?? by.set(r.property_id, []).get(r.property_id)).push(r.t);
      for (const [pid, docs] of by) out[c].set(pid, `[${docs.join(',')}]`);
    } else if (t.lines) {
      const { rows } = await client.query('select property_id, entry::text as t from app.activity order by property_id, seq');
      const by = new Map();
      for (const r of rows) (by.get(r.property_id) ?? by.set(r.property_id, []).get(r.property_id)).push(r.t);
      for (const [pid, lines] of by) out[c].set(pid, lines.join('\n'));
    } else {
      const where = c === 'settings' ? " where key <> 'document-store'" : '';
      const { rows } = await client.query(`select ${t.cols.join(', ')}, doc::text as t from ${t.table}${where}`);
      for (const r of rows) out[c].set(keyOf(c, r), r.t);
    }
  }
  return out;
}

async function tablesExist(client) {
  return (await client.query("select to_regclass('app.document_import_items') is not null as ok")).rows[0].ok;
}

/* ------------------------------------------------------------------ the plan */

/** Each document's outcome (see the header), from source items, destination and tracking. */
export function planImport(source, dest, tracked) {
  const plan = [];
  const seen = new Set();
  for (const it of source.items) {
    const id = `${it.collection}:${it.key}`;
    seen.add(id);
    const d = destText(dest, it.collection, it.key, it.canon);
    const dSha = d === undefined ? null : sha(d);
    const t = tracked.get(id) ?? null;
    let action;
    if (dSha === it.sha) action = 'unchanged';
    else if (d === undefined) action = t === null ? 'new' : 'conflict';
    else if (t === null) action = 'conflict';
    else if (t === dSha) action = 'update';
    else if (t === it.sha) action = 'kept';
    else action = 'conflict';
    if (action === 'update' && it.collection === 'sceneVersions') action = 'conflict'; // a published version never changes
    const why = action === 'conflict'
      ? d === undefined ? 'deleted in PostgreSQL since it was imported'
        : t === null ? 'already in PostgreSQL with different content, and never imported by this tool'
          : it.collection === 'sceneVersions' && t === dSha ? 'a published version file changed after it was imported; versions never change'
            : 'changed in both the files and PostgreSQL since the last import'
      : undefined;
    plan.push({ action, collection: it.collection, key: it.key, file: it.file, item: it, ...(why ? { why } : {}) });
  }
  for (const [id, t] of tracked) {
    if (seen.has(id)) continue;
    const [collection, key] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    if (!dest[collection]) continue;
    const d = dest[collection].get(key);
    if (d === undefined) plan.push({ action: 'gone', collection, key }); // gone from both: forget it
    else if (sha(d) === t) plan.push({ action: 'removed', collection, key });
    else plan.push({ action: 'kept', collection, key, why: 'its file is gone, but PostgreSQL changed it since the import' });
  }
  for (const c of ORDER) {
    for (const key of dest[c].keys()) {
      if (!seen.has(`${c}:${key}`) && !tracked.has(`${c}:${key}`)) plan.push({ action: 'postgres-only', collection: c, key });
    }
  }
  return plan;
}

/* ------------------------------------------------------------------ writing */

async function writeItem(client, it) {
  const t = TABLES[it.collection];
  if (t.list) {
    await client.query('delete from app.reservations where property_id = $1', [it.parts[0]]);
    await client.query(`insert into app.reservations (property_id, id, position, doc)
      select $1, x.id, x.position - 1, x.doc::json from unnest($2::text[], $3::text[]) with ordinality as x(id, doc, position)`,
    [it.parts[0], it.rows.map((r) => r.id), it.rows.map((r) => r.canon)]);
  } else if (t.lines) {
    await client.query('delete from app.activity where property_id = $1', [it.parts[0]]);
    await client.query('insert into app.activity (property_id, entry) select $1, x.e::json from unnest($2::text[]) with ordinality as x(e, n) order by x.n', [it.parts[0], it.entries]);
  } else if (it.collection === 'sceneVersions') {
    await client.query('insert into app.scene_versions (scene_id, version, doc) values ($1, $2, $3::json)', [it.parts[0], it.parts[1], it.canon]);
  } else {
    const n = t.cols.length;
    await client.query(`insert into ${t.table} (${t.cols.join(', ')}, doc) values (${t.cols.map((_, i) => `$${i + 1}`).join(', ')}, $${n + 1}::json)
      on conflict (${t.cols.join(', ')}) do update set doc = excluded.doc, updated_at = now()`, [...it.parts, it.canon]);
  }
}

async function deleteKey(client, collection, key) {
  const t = TABLES[collection];
  if (t.list || t.lines) return client.query(`delete from ${t.table} where property_id = $1`, [key]);
  const parts = key.split('/');
  if (collection === 'sceneVersions') parts[1] = Number(parts[1]); // the trigger refuses updates only
  return client.query(`delete from ${t.table} where ${t.cols.map((c, i) => `${c} = $${i + 1}`).join(' and ')}`, parts);
}

/* ------------------------------------------------------------------ references */

/**
 * Soft references the stores rely on, after the import (files and PostgreSQL together): which
 * point at nothing. Reported, never repaired. `accounts`: the ids that exist (PostgreSQL's).
 */
export function checkReferences(source, dest, accounts, assetIds, plan, syncDeletions) {
  const docs = (c) => {
    const m = new Map();
    for (const [k, t] of dest[c] ?? []) m.set(k, t);
    if (!plan) {
      for (const it of source.items) if (it.collection === c) m.set(it.key, it.canon);
      return m;
    }
    for (const entry of plan) {
      if (entry.collection !== c) continue;
      if (['new', 'update', 'unchanged'].includes(entry.action)) m.set(entry.key, entry.item.canon);
      if (syncDeletions && entry.action === 'removed') m.delete(entry.key);
    }
    return m;
  };
  const parse = (t) => { try { return JSON.parse(t); } catch { return null; } };
  const props = docs('properties'), scenes = docs('scenes'), versions = docs('sceneVersions'), records = docs('assetRecords');
  const out = [];
  const flag = (where, what) => out.push({ where, what });
  const isAccount = (id) => id === null || id === undefined || accounts.has(String(id).toLowerCase());
  for (const [id, t] of props) {
    const p = parse(t);
    if (!isAccount(p?.ownerId)) flag(`project ${id}`, `owner ${p.ownerId} is not an account`);
    for (const field of ['members', 'staff']) {
      if (!Array.isArray(p?.[field])) continue;
      for (const m of p[field]) if (!isAccount(m)) flag(`project ${id}`, `member or staff ${m} is not an account`);
    }
  }
  for (const [id, t] of scenes) {
    const s = parse(t);
    if (s?.propertyId && !props.has(s.propertyId)) flag(`space ${id}`, `its project ${s.propertyId} is gone (the space shows as not in a project)`);
    if (!isAccount(s?.ownerId)) flag(`space ${id}`, `owner ${s.ownerId} is not an account`);
    if (s?.status === 'published' && !versions.has(`${id}/${s.publishedVersion}`)) flag(`space ${id}`, `published version ${s.publishedVersion} is missing: its tour is offline`);
    if (!Array.isArray(s?.hotspots)) continue;
    for (const hotspot of s.hotspots) {
      if (hotspot?.type !== 'portal' || !hotspot.payload?.sceneId) continue;
      const target = parse(scenes.get(hotspot.payload.sceneId));
      if (!target || (target.propertyId ?? null) !== (s.propertyId ?? null)) {
        flag(`space ${id}`, `portal ${hotspot.id ?? '(unnamed)'} points outside its project or at a missing space`);
      }
    }
  }
  for (const key of versions.keys()) {
    const id = key.split('/')[0];
    if (!scenes.has(id)) flag(`published version ${key}`, 'its space draft is gone (kept as history, as on disk)');
  }
  for (const c of ['sites', 'reservations', 'stats']) {
    for (const key of docs(c).keys()) { const pid = key.split('/')[0]; if (!props.has(pid)) flag(`${c} ${key}`, `project ${pid} is gone`); }
  }
  // asset ids referenced by projects, spaces, versions and websites
  const used = new Map();
  for (const [c, m] of [['project', props], ['space', scenes], ['published version', versions], ['website', docs('sites')]]) {
    for (const [key, t] of m) {
      for (const id of assetReferences(parse(t)).keys()) (used.get(id) ?? used.set(id, []).get(id)).push(`${c} ${key}`);
    }
  }
  const missing = [];
  for (const [id, by] of used) {
    if (assetIds ? assetIds.has(id) : records.has(id)) continue;
    if (/^(site|brand)_/.test(id) && !assetIds) continue; // project photo folders have no catalogue record
    missing.push({ assetId: id, usedBy: by.slice(0, 5), ...(assetIds ? { where: 'not in the selected asset storage' } : { where: 'no catalogue record (uploads before 2026-11-14 have none; run with --check-storage)' }) });
  }
  return { dangling: out, assets: { referenced: used.size, missing } };
}

/** File accounts against PostgreSQL's: what an import would bring, and what never to bring. */
export function compareAccounts(fileUsers, dbUsers) {
  const byId = new Map(dbUsers.map((u) => [u.id.toLowerCase(), u]));
  const byEmail = new Map(dbUsers.map((u) => [u.email, u]));
  const report = { inBoth: [], onlyInFiles: [], onlyInPostgres: [], conflicts: [], invalid: [] };
  for (const { file, account } of fileUsers) {
    try { validateAccounts([account]); } catch { report.invalid.push({ file }); continue; }
    const id = account.id.toLowerCase(), a = byId.get(id), b = byEmail.get(account.email);
    if (a && b && a === b) report.inBoth.push({ id, email: account.email, samePassword: a.password_hash === account.passwordHash, sameRole: a.role === (account.role ?? 'editor') });
    else if (!a && !b) report.onlyInFiles.push({ id, email: account.email, role: account.role ?? 'editor', account });
    else report.conflicts.push({ id, email: account.email, why: a ? 'its id is another email\'s in PostgreSQL' : 'its email has another id in PostgreSQL' });
  }
  const fileIds = new Set(fileUsers.map((u) => String(u.account?.id).toLowerCase()));
  for (const u of dbUsers) if (!fileIds.has(u.id.toLowerCase())) report.onlyInPostgres.push({ id: u.id, email: u.email, role: u.role });
  return report;
}

/* ------------------------------------------------------------------ the run */

const summarize = (plan) => {
  const s = {};
  for (const p of plan) {
    s[p.collection] ??= {};
    s[p.collection][p.action] = (s[p.collection][p.action] ?? 0) + 1;
  }
  return s;
};

/**
 * Compare, and with `apply` import in one transaction (all or nothing). `pool`: db.js's.
 * Options: apply, skipConflicts, skipInvalid, syncDeletions, force, importMissingUsers,
 * storageIds (a Set of asset ids in storage, for --check-storage).
 */
export async function runImport(pool, dataDir, opts = {}) {
  const source = await readSource(dataDir);
  const client = await pool.connect();
  let locked = false;
  try {
    const encoding = (await client.query('select pg_encoding_to_char(encoding) as e from pg_database where datname = current_database()')).rows[0].e;
    if (encoding !== 'UTF8') throw new Error(`The database's encoding is ${encoding}; Nepali and other text needs UTF8.`);
    const ready = await tablesExist(client);
    if (opts.apply && !ready) throw new Error('The document tables (db/002_documents.sql) are not there yet. Start the new API once (it applies migrations, in file mode), stop it, then import.');
    locked = (await client.query('select pg_try_advisory_lock($1, $2) as ok', API_LOCK)).rows[0].ok;
    if (!locked) throw new Error('An API is running on this database (or another import). Stop it first.');
    await client.query(opts.apply ? 'begin isolation level repeatable read' : 'begin isolation level repeatable read read only');
    const dest = ready ? await readDestination(client) : Object.fromEntries(ORDER.map((c) => [c, new Map()]));
    const tracked = new Map(ready ? (await client.query('select collection, key, sha256 from app.document_import_items')).rows.map((r) => [`${r.collection}:${r.key}`, r.sha256]) : []);
    const state = ready ? (await client.query("select doc from app.settings where key = 'document-store'")).rows[0]?.doc ?? null : null;
    const plan = planImport(source, dest, tracked);
    const hasUsers = (await client.query("select to_regclass('app.users') is not null as ok")).rows[0].ok;
    const dbUsers = hasUsers ? (await client.query('select id::text as id, email, password_hash, role from app.users')).rows : [];
    const accounts = compareAccounts(source.users, dbUsers);
    const references = checkReferences(source, dest, new Set([...dbUsers.map((u) => u.id.toLowerCase()), ...(opts.importMissingUsers ? accounts.onlyInFiles.map((u) => u.id) : [])]), opts.storageIds, plan, opts.syncDeletions);
    const count = (a) => plan.filter((p) => p.action === a).length;
    const sourceLooksEmpty = !source.items.some((x) => x.collection === 'properties') && [...tracked.keys()].some((k) => k.startsWith('properties:'));
    const report = {
      at: new Date().toISOString(), dataDir, mode: opts.apply ? 'apply' : 'dry-run', state,
      files: source.manifest.size, documents: source.items.length,
      summary: summarize(plan),
      conflicts: plan.filter((p) => p.action === 'conflict').map(({ collection, key, file, why }) => ({ collection, key, file, why })),
      kept: plan.filter((p) => p.action === 'kept').map(({ collection, key, why }) => ({ collection, key, why: why ?? 'changed in PostgreSQL since the import; the file did not change' })),
      removed: plan.filter((p) => p.action === 'removed').map(({ collection, key }) => ({ collection, key })),
      postgresOnly: plan.filter((p) => p.action === 'postgres-only').map(({ collection, key }) => ({ collection, key })),
      invalid: source.invalid, warnings: source.warnings, ignored: source.ignored,
      accounts: { ...accounts, onlyInFiles: accounts.onlyInFiles.map(({ account, ...u }) => u) },
      references, refused: [], applied: false
    };
    if (count('conflict') && !opts.skipConflicts) report.refused.push(`${count('conflict')} conflict(s): nothing is overwritten. Resolve them, or import the rest with --skip-conflicts.`);
    if (source.invalid.length && !opts.skipInvalid) report.refused.push(`${source.invalid.length} invalid file(s). Fix them, or import the rest with --skip-invalid.`);
    if (opts.syncDeletions && sourceLooksEmpty && !opts.force) report.refused.push('DATA_DIR has no projects but earlier imports did: is it the right folder? Deletions refused (--force overrides).');
    if (opts.syncDeletions && source.invalid.length) report.refused.push('Deletions are refused while any file is invalid: an unreadable file is not a deleted one.');
    if (accounts.conflicts.length && opts.importMissingUsers) report.refused.push('Accounts conflict by id or email; no account is imported.');
    if (state?.store === 'postgres' && (count('new') || count('update') || (opts.syncDeletions && count('removed'))) && !opts.force) {
      report.refused.push('The API has run on PostgreSQL since the import, so DATA_DIR\'s files are older than it (a git pull or a hand edit changed them). Writing them in needs --force.');
    }
    if (!opts.apply || report.refused.length) {
      await client.query('rollback');
      return report;
    }

    // the import, all in this one transaction
    const done = { written: 0, deleted: 0 };
    for (const p of plan) {
      if (p.action === 'new' || p.action === 'update') { await writeItem(client, p.item); done.written += 1; }
      else if (p.action === 'removed' && opts.syncDeletions) { await deleteKey(client, p.collection, p.key); done.deleted += 1; }
    }
    // what this run wrote (or found the same) is what PostgreSQL now holds of the files
    const track = plan.filter((p) => ['new', 'update', 'unchanged'].includes(p.action));
    if (track.length) {
      await client.query(`insert into app.document_import_items (collection, key, sha256)
        select * from unnest($1::text[], $2::text[], $3::text[])
        on conflict (collection, key) do update set sha256 = excluded.sha256, imported_at = now()`,
      [track.map((p) => p.collection), track.map((p) => p.key), track.map((p) => p.item.sha)]);
    }
    const forget = plan.filter((p) => p.action === 'gone' || (p.action === 'removed' && opts.syncDeletions));
    for (const p of forget) await client.query('delete from app.document_import_items where collection = $1 and key = $2', [p.collection, p.key]);
    if (opts.importMissingUsers && accounts.onlyInFiles.length) {
      report.accounts.imported = await importAccountsInto(client, accounts.onlyInFiles.map((u) => u.account));
    }

    // reconciliation: everything this run meant PostgreSQL to hold, read back and compared
    for (const collection of Object.values(dest)) collection.clear();
    const after = await readDestination(client);
    const wrong = track.filter((p) => { const t = destText(after, p.collection, p.key, p.item.canon); return t === undefined || sha(t) !== p.item.sha; });
    if (wrong.length) throw new Error(`Reconciliation failed for ${wrong.length} document(s) (first: ${wrong[0].collection} ${wrong[0].key}); nothing was imported.`);
    report.reconciled = { documents: track.length, counts: Object.fromEntries(ORDER.map((c) => [c, after[c].size])) };
    for (const collection of Object.values(after)) collection.clear();
    // the files must not have changed while this ran (the file-mode API writing)
    const again = await readSource(dataDir);
    const changed = [...new Set([...source.manifest.keys(), ...again.manifest.keys()])].filter((f) => source.manifest.get(f) !== again.manifest.get(f));
    if (changed.length) throw new Error(`DATA_DIR changed during the import (${changed.slice(0, 3).join(', ')}${changed.length > 3 ? '…' : ''}): stop the API and run it again. Nothing was imported.`);

    Object.assign(report, done);
    const summary = JSON.stringify({ summary: report.summary, written: done.written, deleted: done.deleted, files: report.files });
    report.importId = (await client.query('insert into app.document_imports (source, summary) values ($1, $2::json) returning id', [dataDir, summary])).rows[0].id;
    if (state?.store !== 'postgres') {
      await client.query(`insert into app.settings (key, doc) values ('document-store', $1::json)
        on conflict (key) do update set doc = excluded.doc, updated_at = now()`, [JSON.stringify({ store: 'imported', at: report.at, importId: Number(report.importId) })]);
    }
    await client.query('commit');
    report.applied = true;
    return report;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    if (locked) await client.query('select pg_advisory_unlock($1, $2)', API_LOCK).catch(() => {});
    client.release();
  }
}

/* ------------------------------------------------------------------ export (rollback) */

const pretty = (collection, canon) => (TABLES[collection].pretty ? JSON.stringify(JSON.parse(canon), null, 2) : canon);

/**
 * PostgreSQL's documents written back in DATA_DIR's layout, into `outDir` (must be empty or new),
 * from one consistent snapshot; then read back and compared. With `release`, records that files
 * hold the documents again (a postgres-mode API then refuses to start until a new import).
 */
export async function runExport(pool, outDir, { release = false, carryFrom } = {}) {
  if (carryFrom) {
    const rel = path.relative(carryFrom, outDir);
    if (!rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`))) {
      throw new Error('The export folder must be outside the active DATA_DIR.');
    }
  }
  const existing = await fs.readdir(outDir).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (existing?.length) throw new Error(`${outDir} is not empty. Export into a new folder.`);
  const client = await pool.connect();
  let locked = false;
  try {
    if (!(await tablesExist(client))) throw new Error('There are no document tables to export.');
    locked = (await client.query('select pg_try_advisory_lock($1, $2) as ok', API_LOCK)).rows[0].ok;
    if (!locked) throw new Error('An API is running on this database. Stop it first, so nothing is written after the export.');
    await client.query('begin isolation level repeatable read read only');
    const dest = await readDestination(client);
    await client.query('commit');
    const files = new Map();
    for (const [key, t] of dest.properties) files.set(`properties/${key}.json`, pretty('properties', t));
    for (const [key, t] of dest.scenes) files.set(`scenes/${key}.json`, pretty('scenes', t));
    for (const [key, t] of dest.sceneVersions) files.set(`scenes/${key.replace('/', '@')}.json`, pretty('sceneVersions', t));
    for (const [key, t] of dest.sites) files.set(`sites/${key}.json`, pretty('sites', t));
    for (const [key, t] of dest.leads) files.set(`leads/${key}.json`, pretty('leads', t));
    for (const [key, t] of dest.assetRecords) files.set(`asset-records/${key}.json`, t);
    for (const [key, t] of dest.outbox) files.set(`outbox/${key}.json`, t);
    for (const [key, t] of dest.stats) files.set(`stats/${key}.json`, t);
    for (const [key, t] of dest.reservations) files.set(`reservations/${key}.json`, pretty('reservations', t));
    for (const [key, t] of dest.activity) files.set(`activity/${key}.jsonl`, t ? `${t}\n` : '');
    const usage = dest.settings.get('ai-usage');
    if (usage !== undefined) files.set('ai-usage.json', usage);
    for (const [rel, text] of files) {
      await fs.mkdir(path.dirname(path.join(outDir, rel)), { recursive: true });
      await fs.writeFile(path.join(outDir, rel), text, { flag: 'wx' });
    }
    // read back as the importer reads files: every document identical
    const back = await readSource(outDir);
    const got = new Map(back.items.map((it) => [`${it.collection}:${it.key}`, it.sha]));
    let expected = 0;
    for (const c of ORDER) {
      for (const [key, t] of dest[c]) {
        if (c === 'settings' && key !== 'ai-usage') continue;
        expected += 1;
        if (got.get(`${c}:${key}`) !== sha(t)) throw new Error(`The export of ${c} ${key} does not read back the same. Do not use ${outDir}.`);
      }
    }
    if (back.invalid.length || got.size !== expected) throw new Error(`The export reads back ${got.size} document(s), not ${expected}. Do not use ${outDir}.`);
    const carried = [];
    if (carryFrom) {
      for (const dir of ['attachments', 'uploads-staging', 'upload-owners', 'users']) {
        const source = path.join(carryFrom, dir);
        if (!(await fs.lstat(source).catch((error) => { if (error.code === 'ENOENT') return null; throw error; }))) continue;
        await fs.cp(source, path.join(outDir, dir), {
          recursive: true, errorOnExist: true, force: false,
          filter: async (file) => {
            if ((await fs.lstat(file)).isSymbolicLink()) throw new Error(`Resolve the link in ${dir} before exporting.`);
            return true;
          }
        });
        carried.push(dir);
      }
    }
    const counts = Object.fromEntries(ORDER.map((c) => [c, dest[c].size]));
    await fs.writeFile(path.join(outDir, 'EXPORT.json'), JSON.stringify({ at: new Date().toISOString(), counts, files: files.size, carried }, null, 2), { flag: 'wx' });
    if (release) {
      await client.query('begin');
      try {
        // The verified export is the common baseline for subsequent file-mode edits.
        await client.query('delete from app.document_import_items');
        for (let i = 0; i < back.items.length; i += 1000) {
          const chunk = back.items.slice(i, i + 1000);
          await client.query('insert into app.document_import_items (collection, key, sha256) select * from unnest($1::text[], $2::text[], $3::text[])',
            [chunk.map((it) => it.collection), chunk.map((it) => it.key), chunk.map((it) => it.sha)]);
        }
        await client.query(`insert into app.settings (key, doc) values ('document-store', $1::json)
          on conflict (key) do update set doc = excluded.doc, updated_at = now()`, [JSON.stringify({ store: 'files', at: new Date().toISOString(), exportedTo: outDir })]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      }
    }
    return { outDir, files: files.size, documents: expected, counts, released: release };
  } finally {
    if (locked) await client.query('select pg_advisory_unlock($1, $2)', API_LOCK).catch(() => {});
    client.release();
  }
}
