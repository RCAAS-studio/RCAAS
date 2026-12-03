/**
 * Storage, for admins: what's stored and by which project, finished uploads
 * nothing uses (and which of them are exact copies of another upload), and
 * uploads that never finished. Two things delete, only when an admin asks: an
 * unfinished upload idle for days (its staging folder, upload record and any
 * partial copy in storage), and an unused finished upload, which is first copied
 * whole into the archive folder on this server and checked (archiveUnused).
 *
 * Runs inside the API on purpose: removal holds the same locks as saves,
 * publication and uploads (`documents`, then `upload:<id>`), so it can't race
 * a resumed chunk or a draft that starts using the asset.
 */
import { Router } from 'express';
import { promises as fs, createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import path from 'node:path';
import { requireAdmin } from '../middleware/auth.js';
import { DATA_DIR } from '../dataDir.js';
import { withWriteLock } from '../writeQueue.js';
import { assetGraph, assertAssetUnreferenced } from '../assetAccess.js';
import { assetRecord, allAssetRecords, removeAssetRecord } from '../assetCatalog.js';
import { assetsChanged } from '../assetChanges.js';
import { listUsers } from '../usersStore.js';
import * as storage from '../storage.js';
import { aiUsage } from '../claude.js';

export const STAGING_DIR = path.join(DATA_DIR, 'uploads-staging');
export const OWNERS_DIR = path.join(DATA_DIR, 'upload-owners');
/** Where archived uploads go: beside DATA_DIR, so the daily DATA_DIR backup doesn't carry scans. */
export const ARCHIVE_DIR = path.resolve(process.env.ASSET_ARCHIVE_DIR || `${DATA_DIR}-archive`);
const DAY = 86400000;

/** Size and last write of one staging folder (chunks bump their file's mtime). */
async function staged(id) {
  const walk = async (dir) => {
    const info = await fs.lstat(dir);
    if (!info.isDirectory()) return { bytes: info.size, lastAt: info.mtimeMs };
    let bytes = 0, lastAt = info.mtimeMs;
    for (const name of await fs.readdir(dir)) {
      const sub = await walk(path.join(dir, name));
      bytes += sub.bytes; lastAt = Math.max(lastAt, sub.lastAt);
    }
    return { bytes, lastAt };
  };
  try { return await walk(path.join(STAGING_DIR, id)); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

const ownerOf = async (id) => {
  try { return JSON.parse(await fs.readFile(path.join(OWNERS_DIR, `${id}.json`), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};

/** One unfinished upload, or null if it finished or is gone. */
async function unfinished(id, record, stored) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return null;
  const files = await staged(id);
  if (!files && record?.status !== 'staging') return null;
  const owner = await ownerOf(id);
  const declared = owner?.files ? Object.values(owner.files).reduce((sum, bytes) => sum + (Number(bytes) || 0), 0) : null;
  const created = Date.parse(record?.createdAt ?? '') || 0;
  return {
    id,
    ownerId: record?.ownerId ?? owner?.ownerId ?? null,
    startedAt: record?.createdAt ?? null,
    lastActivityAt: new Date(Math.max(files?.lastAt ?? 0, created)).toISOString(),
    stagedBytes: files?.bytes ?? 0,
    // a cloud copy that failed half-way: stored objects not yet readable
    partialBytes: record?.status === 'staging' ? (stored.get(id)?.bytes ?? 0) : 0,
    declaredBytes: declared,
    finished: record?.status === 'ready' // finished, but its staging folder was left behind
  };
}

export async function storageReport() {
  const [graph, stored, records, users] = await Promise.all([assetGraph(), storage.inventory(), allAssetRecords(), listUsers()]);
  const names = new Map(users.map((u) => [u.id, u.name || u.email]));
  const projects = new Map();
  const projectEntry = (id) => {
    if (!projects.has(id)) projects.set(id, { id, title: id ? (graph.properties.get(id)?.title ?? id) : null, assets: 0, bytes: 0 });
    return projects.get(id);
  };
  const unused = [];
  let totalBytes = 0, totalFiles = 0;
  // an upload's content, from the checksums finalize recorded: the same export uploaded twice matches
  const contentOf = (r) => (r?.files ? Object.values(r.files).map((f) => `${f.sha256}:${f.bytes}`).sort().join(',') : null);
  const sameContent = new Map();
  for (const r of records.values()) { const c = r.status === 'ready' && contentOf(r); if (c) sameContent.set(c, [...(sameContent.get(c) ?? []), r.assetId]); }
  for (const [id, { files, bytes }] of stored) {
    if (records.get(id)?.status === 'staging') continue; // listed under unfinished
    totalBytes += bytes; totalFiles += files;
    const sources = graph.references.get(id) ?? [];
    const using = new Set(sources.map((s) => s.propertyId ?? ''));
    const own = /^(?:site|brand)_(.+)$/.exec(id)?.[1];
    if (own && graph.properties.has(own)) using.add(own);
    if (!using.size) {
      const record = records.get(id);
      const twins = (sameContent.get(contentOf(record)) ?? []).filter((other) => other !== id);
      unused.push({ id, files, bytes, uploadedAt: record?.createdAt ?? null, uploadedBy: record?.ownerId ? (names.get(record.ownerId) ?? null) : null, sameAs: twins });
    }
    // an asset two projects share counts in both; the total counts it once
    for (const p of using) { const entry = projectEntry(p); entry.assets += 1; entry.bytes += bytes; }
  }
  const ids = new Set([
    ...(await fs.readdir(STAGING_DIR).catch((e) => { if (e.code === 'ENOENT') return []; throw e; })),
    ...[...records.values()].filter((r) => r.status === 'staging').map((r) => r.assetId)
  ]);
  const uploads = [];
  for (const id of ids) {
    const item = await unfinished(id, records.get(id), stored);
    if (item) uploads.push({ ...item, ownerName: item.ownerId ? (names.get(item.ownerId) ?? null) : null });
  }
  const bySize = (a, b) => b.bytes - a.bytes;
  return {
    driver: storage.DRIVER,
    totalBytes, totalFiles,
    projects: [...projects.values()].sort(bySize),
    unused: unused.sort(bySize),
    unfinished: uploads.sort((a, b) => a.lastActivityAt.localeCompare(b.lastActivityAt)),
    ai: await aiUsage() // Claude tokens this month (claude.js)
  };
}

/** Remove unfinished uploads idle for at least `idleDays`. Each is checked
 *  again inside its locks, and one a document points at is kept. */
export async function removeIdleUploads(idleDays, now = Date.now()) {
  const cutoff = now - idleDays * DAY;
  const { unfinished: candidates } = await storageReport();
  const removed = [], kept = [];
  for (const { id } of candidates) {
    await withWriteLock('documents', () => withWriteLock(`upload:${id}`, async () => {
      const record = await assetRecord(id);
      const item = await unfinished(id, record, new Map());
      if (!item || Date.parse(item.lastActivityAt) > cutoff) return;
      if ((await assetGraph()).references.get(id)?.length) { kept.push({ id, reason: 'A draft, published version or website points at it.' }); return; }
      await fs.rm(path.join(STAGING_DIR, id), { recursive: true, force: true });
      await fs.rm(path.join(OWNERS_DIR, `${id}.json`), { force: true });
      if (record?.status === 'staging') { await storage.remove(id); await removeAssetRecord(id); }
      console.log(`[storage] removed unfinished upload ${id} (idle since ${item.lastActivityAt})`);
      removed.push({ id, bytes: item.stagedBytes });
    }));
  }
  if (removed.length) assetsChanged();
  return { removed, kept };
}

/**
 * Archive, then remove, one finished upload nothing uses (2026-12-03). Every file is copied from
 * storage (local disk or the bucket) into ARCHIVE_DIR/<date>_<id>/files/, its size and checksum
 * compared with the upload's record, and a manifest.json written with the record; only then is
 * it deleted from storage. Same locks and reference check as deleting an asset (routes/assets.js).
 * To restore: copy files/ back to ASSET_DIR/<id>/ and manifest.record to
 * DATA_DIR/asset-records/<id>.json (then `npm run assets:push` with ASSET_DRIVER=s3).
 */
export async function archiveUnused(id, by = null) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id ?? '')) throw Object.assign(new Error('Invalid asset id.'), { status: 400 });
  return withWriteLock('documents', () => withWriteLock(`upload:${id}`, async () => {
    const record = await assetRecord(id);
    if (record?.status === 'staging') throw Object.assign(new Error('This upload never finished: remove it with the idle-upload removal instead.'), { status: 409 });
    const own = /^(?:site|brand)_(.+)$/.exec(id)?.[1];
    if (own && (await assetGraph()).properties.has(own)) throw Object.assign(new Error('These are a project’s logo or website photos, so they are in use.'), { status: 409 });
    await assertAssetUnreferenced(id);
    const rels = await storage.list(id);
    if (!rels.length) throw Object.assign(new Error('Nothing is stored for this upload.'), { status: 404 });
    const dir = path.join(ARCHIVE_DIR, `${new Date().toISOString().slice(0, 10)}_${id}`);
    await fs.rm(dir, { recursive: true, force: true }); // a half-written archive from an earlier try
    const files = [];
    for (const rel of rels) {
      const dest = path.resolve(dir, 'files', rel);
      if (!dest.startsWith(path.join(dir, 'files') + path.sep)) throw new Error(`Unsafe stored path: ${rel}`);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      const hash = createHash('sha256');
      let bytes = 0;
      await pipeline(storage.get(id, rel), new Transform({ transform(c, e, done) { hash.update(c); bytes += c.length; done(null, c); } }), createWriteStream(dest));
      const sha256 = hash.digest('hex'), want = record?.files?.[rel];
      if ((want && (want.sha256 !== sha256 || want.bytes !== bytes)) || bytes !== (await storage.stat(id, rel)).bytes) {
        throw Object.assign(new Error(`The archived copy of ${rel} doesn’t match what is stored, so nothing was deleted. Try again.`), { status: 502 });
      }
      files.push({ rel, bytes, sha256 });
    }
    await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ assetId: id, archivedAt: new Date().toISOString(), by, driver: storage.DRIVER, record, files }, null, 2));
    await storage.remove(id);
    await removeAssetRecord(id);
    assetsChanged();
    const total = files.reduce((n, f) => n + f.bytes, 0);
    console.log(`[storage] archived unused upload ${id} (${files.length} files, ${total} bytes) to ${dir}, then removed it from storage`);
    return { id, files: files.length, bytes: total, archivedTo: dir };
  }));
}

export const storageRouter = Router();

// Admin: archive one unused finished upload on this server, then remove it from storage.
storageRouter.post('/archive-unused', requireAdmin, (req, res, next) => {
  archiveUnused(req.body?.assetId, req.session?.sub ?? null).then((r) => res.json(r), next);
});

// Admin: stored bytes per project, finished uploads nothing uses, unfinished uploads.
storageRouter.get('/', requireAdmin, (req, res, next) => storageReport().then((r) => res.json(r), next));

// Admin: remove unfinished uploads idle for `idleDays` (1–365, default 7). Finished files are never touched.
storageRouter.post('/remove-idle-uploads', requireAdmin, (req, res, next) => {
  const idleDays = req.body?.idleDays ?? 7;
  if (!Number.isInteger(idleDays) || idleDays < 1 || idleDays > 365) return res.status(400).json({ error: 'idleDays must be a whole number of days from 1 to 365.' });
  removeIdleUploads(idleDays).then((r) => res.json(r), next);
});
