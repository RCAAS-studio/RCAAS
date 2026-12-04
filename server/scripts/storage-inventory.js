#!/usr/bin/env node
/**
 * Read-only inventory before any cleanup: every project with its spaces (draft, published version,
 * the scans they use), every stored upload with who uses it, unused and duplicate uploads,
 * scans a space points at that storage doesn't have, unfinished uploads, and objects in the
 * asset folder or bucket that belong to no upload. Works on local disk and R2 (one listing).
 * Writes nothing, deletes nothing, prints no secret.
 *
 *   cd server && npm run storage:inventory                 (a readable summary)
 *   cd server && npm run storage:inventory -- --json out.json   (and the whole inventory as JSON)
 */
import 'dotenv/config';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../src/dataDir.js';
import * as storage from '../src/storage.js';
import { storageReport } from '../src/routes/storage.js';
import { assetGraph } from '../src/assetAccess.js';
import { allAssetRecords } from '../src/assetCatalog.js';

const readDir = async (dir) => {
  const out = new Map();
  const names = await fs.readdir(dir).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
  for (const name of names.filter((n) => n.endsWith('.json'))) out.set(name.slice(0, -5), JSON.parse(await fs.readFile(path.join(dir, name), 'utf8')));
  return out;
};
const mb = (b) => (b == null ? '?' : `${(b / 1048576).toFixed(1)} MB`);

const strays = [];
const [report, graph, records, stored, properties, scenes] = await Promise.all([
  storageReport(), assetGraph(), allAssetRecords(), storage.inventory(strays),
  readDir(path.join(DATA_DIR, 'properties')), readDir(path.join(DATA_DIR, 'scenes'))
]);

const usedBy = (id) => (graph.references.get(id) ?? []).map((s) => `${s.type}:${s.id}`);
const projects = [...properties.values()].map((p) => ({
  id: p.id, title: p.title, status: p.status ?? 'in progress', storagePrefix: p.storagePrefix ?? null, createdAt: p.createdAt ?? null,
  spaces: [...scenes.entries()].filter(([key, s]) => !key.includes('@') && s.propertyId === p.id).map(([key, s]) => ({
    id: key, title: s.title, status: s.status ?? 'draft', publishedVersion: s.publishedVersion ?? null,
    versions: [...scenes.keys()].filter((k) => k.startsWith(`${key}@`)).length,
    assets: [...new Set([...graph.references.entries()].filter(([, src]) => src.some((x) => x.type === 'scene' && x.id.split('@')[0] === key)).map(([a]) => a))]
  }))
}));
const orphanSpaces = [...scenes.entries()].filter(([key, s]) => !key.includes('@') && !properties.has(s.propertyId)).map(([key, s]) => ({ id: key, title: s.title, propertyId: s.propertyId ?? null }));
const uploads = [...stored.entries()].map(([id, { files, bytes }]) => ({
  id, files, bytes, project: records.get(id)?.storagePrefix ?? null, status: records.get(id)?.status ?? 'no record',
  uploadedAt: records.get(id)?.createdAt ?? null, usedBy: usedBy(id)
})).sort((a, b) => b.bytes - a.bytes);
// a scan a draft or published version points at that storage doesn't hold: that space shows no 3D
const missing = [...graph.references.entries()].filter(([id]) => !stored.has(id) && !/^(site|brand)_/.test(id)).map(([id, src]) => ({ id, usedBy: src.map((s) => `${s.type}:${s.id}`) }));

const inventory = { at: new Date().toISOString(), driver: storage.DRIVER, dataDir: DATA_DIR, totalBytes: report.totalBytes, totalFiles: report.totalFiles,
  projects, orphanSpaces, uploads, unused: report.unused, missing, unfinished: report.unfinished, strays };

const json = process.argv.indexOf('--json');
if (json > 0) { await fs.writeFile(process.argv[json + 1], JSON.stringify(inventory, null, 2)); console.log(`Wrote ${process.argv[json + 1]}`); }

console.log(`Storage (${inventory.driver}): ${mb(inventory.totalBytes)} in ${inventory.totalFiles} files. Data folder: ${DATA_DIR}\n`);
for (const p of projects) {
  console.log(`PROJECT ${p.id}  "${p.title}"  ${p.status}  folder=${p.storagePrefix ?? '-'}`);
  for (const s of p.spaces) console.log(`  space ${s.id}  "${s.title}"  ${s.status}${s.publishedVersion ? ` v${s.publishedVersion}` : ''}  versions=${s.versions}  scans=${s.assets.join(',') || '-'}`);
}
if (orphanSpaces.length) console.log(`\nSPACES WITH NO PROJECT: ${orphanSpaces.map((s) => `${s.id} (project ${s.propertyId})`).join(', ')}`);
console.log(`\nUNUSED UPLOADS (${report.unused.length}, nothing deleted):`);
for (const u of report.unused) console.log(`  ${u.id}  ${mb(u.bytes)}  ${u.files} files  uploaded ${u.uploadedAt ?? '?'} by ${u.uploadedBy ?? '?'}${u.sameAs.length ? `  SAME FILES AS ${u.sameAs.join(',')}` : ''}`);
if (missing.length) { console.log(`\nREFERENCED BUT NOT IN STORAGE (these spaces show no 3D):`); for (const m of missing) console.log(`  ${m.id}  used by ${m.usedBy.join(', ')}`); }
if (report.unfinished.length) { console.log(`\nUNFINISHED UPLOADS:`); for (const u of report.unfinished) console.log(`  ${u.id}  sent ${mb(u.stagedBytes)} of ${mb(u.declaredBytes)}  last activity ${u.lastActivityAt}  by ${u.ownerName ?? '?'}`); }
if (strays.length) { console.log(`\nOBJECTS THAT BELONG TO NO UPLOAD (${strays.length}):`); for (const s of strays.slice(0, 200)) console.log(`  ${s.key}  ${mb(s.bytes)}`); if (strays.length > 200) console.log(`  … ${strays.length - 200} more in --json`); }
