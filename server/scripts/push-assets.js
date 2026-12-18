#!/usr/bin/env node
/**
 * Copy this PC's uploaded assets (server/src/data/assets, or ASSET_DIR) into
 * the S3 bucket set in server/.env, so every PC and the hosted API can serve
 * them. Run it once on each PC that has uploads, before or after switching
 * ASSET_DRIVER=s3 on. Each asset goes to the key the API will read: its
 * project's folder (<storagePrefix>/assets/<id>/, from DATA_DIR's asset
 * record) or the legacy S3_PREFIX<id>/. A file already there with the same
 * contents (size, and MD5: R2/S3 report it as the ETag of a single-part
 * upload) is skipped, so a second run sends only what's new or changed and
 * doubles as the check that everything arrived. Nothing is deleted, here or
 * there. Settings come from server/.env; variables already set (DATA_DIR,
 * ASSET_DIR, S3_*) win, so production can run it with its own values.
 *
 *   cd server && npm run assets:push             copy what's missing
 *   cd server && npm run assets:push -- --dry-run   list it, send nothing
 */
import 'dotenv/config';
import { createReadStream, promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { createS3Driver } from '../src/storage-s3.js';
import { ASSET_DIR, contentTypeFor } from '../src/storage.js';
import { assetRecord } from '../src/assetCatalog.js';

const dry = process.argv.includes('--dry-run');
// the API's own folder rule (storage.js folderOf); an unreadable record falls back to the legacy key
const folderOf = async (id) => (await assetRecord(id).catch(() => null))?.storagePrefix ?? null;
let s3;
try { s3 = createS3Driver(process.env, { folderOf }); } catch (e) { console.error(e.message); process.exit(1); }

const md5 = async (file) => { const h = createHash('md5'); await pipeline(createReadStream(file), h); return h.digest('hex'); };

async function files(dir, base = dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(full, base)));
    else out.push({ full, rel: path.relative(base, full).split(path.sep).join('/') });
  }
  return out;
}

let assets;
try { assets = (await fs.readdir(ASSET_DIR, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); } catch (e) {
  if (e.code === 'ENOENT') { console.log(`No uploads on this PC (${ASSET_DIR}). Nothing to push.`); process.exit(0); }
  throw e;
}

let sent = 0, skipped = 0, bytes = 0;
for (const id of assets) {
  let mine = 0;
  for (const f of await files(path.join(ASSET_DIR, id))) {
    const { size } = await fs.stat(f.full);
    const there = await s3.stat(id, f.rel).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
    // an ETag that isn't a plain MD5 (a multipart upload made elsewhere) can't be compared: trust the size
    const same = there && there.bytes === size &&
      (!/^[0-9a-f]{32}$/i.test(there.etag ?? '') || there.etag.toLowerCase() === await md5(f.full));
    if (same) { skipped += 1; continue; }
    if (!dry) await s3.put(id, f.rel, createReadStream(f.full), contentTypeFor(f.rel));
    sent += 1; mine += 1; bytes += size;
  }
  const folder = await folderOf(id);
  console.log(`${id}${folder ? ` (${folder}/)` : ''}: ${mine ? `${dry ? 'would send' : 'sent'} ${mine} file(s)` : 'already in the bucket'}`);
}
const mb = (bytes / 1024 / 1024).toFixed(1);
console.log(`\n${dry ? 'Would send' : 'Sent'} ${sent} file(s), ${mb} MB; ${skipped} already there.`);
