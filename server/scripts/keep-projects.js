#!/usr/bin/env node
/**
 * Keep one project, delete every other (2026-12-10, the owner: "only show Basera in our tours").
 * Goes with each other project: its spaces (drafts and published versions, so their tours go
 * offline), website, bookings, logo and photos, guests' event plans, stats, activity log and
 * enquiries. Spaces in no project (or in a project already gone) go too, since the tours list
 * shows a published one on its own. Scan files stay in storage: the Storage panel then lists
 * them as unused (archive or remove them there).
 *
 * With --delete-website the kept project's website goes as well (its page, photos and the
 * Website switch); the booking requests made from its tours stay.
 *
 *   cd server && npm run projects:keep -- baseras                         list what would go
 *   cd server && npm run projects:keep -- baseras --delete-website --yes  back up DATA_DIR, then delete
 *
 * Stop the API first: its write locks live in its own process. The backup is a .tar.gz of
 * DATA_DIR in BACKUP_DIR (DATA_DIR's sibling "backups"); restore = stop the API, extract it
 * over DATA_DIR's parent folder, start the API.
 */
import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../src/dataDir.js';
import * as storage from '../src/storage.js';
import { listProperties, getProperty, deleteProperty, deleteScene, setPropertyFeatures } from '../src/store.js';
import { removeSite } from '../src/routes/sites.js';
import { DOCUMENT_STORE } from '../src/docStore.js';

// It reads and deletes DATA_DIR's files directly; in PostgreSQL mode those are a stale copy.
if (DOCUMENT_STORE !== 'files') { console.error('projects:keep works on the file store only (DOCUMENT_STORE=files). Nothing was changed.'); process.exit(1); }

const args = process.argv.slice(2);
const keep = args.find((a) => !a.startsWith('--'));
const yes = args.includes('--yes');
const dropWebsite = args.includes('--delete-website');
if (!keep) { console.error('Name the project to keep: npm run projects:keep -- <project id> [--delete-website] [--yes]'); process.exit(1); }
if (!(await getProperty(keep))) { console.error(`No project "${keep}" in ${DATA_DIR}. Projects: ${(await listProperties()).map((p) => p.id).join(', ') || 'none'}`); process.exit(1); }

const read = async (dir) => (await fs.readdir(path.join(DATA_DIR, dir)).catch((e) => (e.code === 'ENOENT' ? [] : Promise.reject(e))));
const json = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));

// Every space by id (draft or published versions only), with the project its draft names.
const spaces = new Map();
for (const f of (await read('scenes')).filter((n) => n.endsWith('.json'))) {
  const id = f.slice(0, -5).split('@')[0];
  const s = spaces.get(id) ?? { id, files: [], propertyId: null, title: id };
  s.files.push(f);
  if (!f.includes('@')) { const doc = await json(path.join(DATA_DIR, 'scenes', f)); s.propertyId = doc.propertyId ?? null; s.title = doc.title || id; }
  spaces.set(id, s);
}
const others = (await listProperties()).filter((p) => p.id !== keep);
// files left by a project whose own file is already gone (e.g. a git pull removed it first)
const leftovers = new Set([
  ...(await read('sites')).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)),
  ...(await read('reservations')).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)),
  ...(await read('activity')).filter((n) => n.endsWith('.jsonl')).map((n) => n.slice(0, -6)),
  ...await read('stats'), ...await read('attachments')
].filter((id) => /^[a-z0-9-]+$/.test(id) && id !== keep && !others.some((p) => p.id === id)));
for (const id of leftovers) others.push({ id, title: 'its project file is already gone' });
const doomedSpaces = [...spaces.values()].filter((s) => s.propertyId !== keep);
const leads = [];
for (const f of (await read('leads')).filter((n) => n.endsWith('.json'))) {
  const lead = await json(path.join(DATA_DIR, 'leads', f)).catch(() => null);
  if (lead?.propertyId && lead.propertyId !== keep) leads.push(f);
}

console.log(`Data: ${DATA_DIR}\nKeep: ${keep}${dropWebsite ? ' (its website deleted)' : ''}\n`);
for (const p of others) {
  const own = doomedSpaces.filter((s) => s.propertyId === p.id);
  console.log(`Delete project ${p.id} ("${p.title}"): ${own.length} space(s)${own.length ? ` (${own.map((s) => s.title).join(', ')})` : ''}, its website, bookings, logo, stats and activity`);
}
const loose = doomedSpaces.filter((s) => !others.some((p) => p.id === s.propertyId));
for (const s of loose) console.log(`Delete space ${s.id} ("${s.title}"): ${s.propertyId ? `its project "${s.propertyId}" is gone` : 'in no project'}`);
if (leads.length) console.log(`Delete ${leads.length} enquiry record(s) of those projects`);
if (!others.length && !loose.length && !dropWebsite) { console.log('Nothing to delete.'); process.exit(0); }
if (!yes) { console.log('\nDry run: nothing deleted. Add --yes to back up and delete (stop the API first).'); process.exit(0); }

// Backup first; nothing is deleted unless it was written whole.
const outDir = path.resolve(process.env.BACKUP_DIR || path.join(path.dirname(DATA_DIR), 'backups'));
const name = `before-projects-keep-${new Date().toISOString().replace(/[:.]/g, '-')}.tar.gz`;
await fs.mkdir(outDir, { recursive: true });
// a relative archive name: GNU tar reads "C:\…" as a remote host
const tar = spawnSync('tar', ['-czf', name, '-C', path.dirname(DATA_DIR), path.basename(DATA_DIR)], { cwd: outDir, stdio: 'inherit' });
if (tar.status !== 0) { console.error(`Backup failed (${tar.error?.message ?? `exit ${tar.status}`}): nothing deleted.`); process.exit(1); }
console.log(`\nBackup: ${path.join(outDir, name)}`);

for (const s of doomedSpaces) {
  if (s.files.includes(`${s.id}.json`)) await deleteScene(s.id);
  // published versions left without their draft
  for (const f of s.files) await fs.rm(path.join(DATA_DIR, 'scenes', f), { force: true });
}
for (const p of others) {
  await removeSite(p.id); // website, its photos and bookings
  await storage.remove(`brand_${p.id}`); // logo, favicon
  for (const dir of ['attachments', 'stats']) await fs.rm(path.join(DATA_DIR, dir, p.id), { recursive: true, force: true });
  await fs.rm(path.join(DATA_DIR, 'activity', `${p.id}.jsonl`), { force: true });
  await deleteProperty(p.id);
}
for (const f of leads) await fs.rm(path.join(DATA_DIR, 'leads', f), { force: true });
if (dropWebsite) {
  // not removeSite: that also deletes the bookings made from the kept project's tours
  await fs.rm(path.join(DATA_DIR, 'sites', `${keep}.json`), { force: true });
  await storage.remove(`site_${keep}`);
  await setPropertyFeatures(keep, { website: false });
}
console.log(`Done: ${others.length} project(s) and ${doomedSpaces.length} space(s) deleted${dropWebsite ? `, ${keep}'s website deleted` : ''}. Scan files stay: see the studio's Storage panel.`);
