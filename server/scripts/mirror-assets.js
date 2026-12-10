#!/usr/bin/env node
/**
 * Copies every upload in the R2 (S3) bucket down to a folder (2026-12-10): the scans' backup once
 * ASSET_DRIVER=s3, since R2 keeps no old versions. The folder has ASSET_DIR's own layout
 * (<assetId>/<file>), so it is also the way back: ASSET_DRIVER=local with ASSET_DIR=<folder>.
 * Only what's new or a different size comes down, so a nightly run is quick; nothing is deleted,
 * here or there. Run it where DATA_DIR is (the VPS): a project's uploads sit under its folder,
 * which the asset records name.
 *
 *   cd server && npm run assets:mirror -- D:/RCAAS/assets-mirror
 */
import 'dotenv/config';
import { createWriteStream, promises as fs } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { createS3Driver } from '../src/storage-s3.js';
import { assetRecord } from '../src/assetCatalog.js';

const target = process.argv[2] || process.env.ASSET_MIRROR_DIR;
if (!target) { console.error('Name the folder: npm run assets:mirror -- <folder> (or set ASSET_MIRROR_DIR)'); process.exit(1); }
const dest = path.resolve(target);
const folderOf = async (id) => (await assetRecord(id).catch(() => null))?.storagePrefix ?? null;
const s3 = createS3Driver(process.env, { folderOf });

/** Files and bytes already in the mirror for one upload. */
async function local(dir) {
  let files = 0, bytes = 0;
  for (const e of await fs.readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) {
    if (!e.isFile() || e.name.endsWith('.part')) continue;
    files += 1; bytes += (await fs.stat(path.join(e.parentPath ?? e.path, e.name))).size;
  }
  return { files, bytes };
}

let fetched = 0, bytes = 0, same = 0, failed = 0;
for (const [id, inBucket] of await s3.inventory()) {
  const dir = path.join(dest, id);
  const have = await local(dir);
  if (have.files === inBucket.files && have.bytes === inBucket.bytes) { same += 1; continue; }
  for (const rel of await s3.list(id)) {
    const out = path.join(dir, ...rel.split('/'));
    if (!out.startsWith(dir + path.sep)) continue; // a key that would climb out of its folder
    try {
      const { bytes: size } = await s3.stat(id, rel);
      // ponytail: size only; an upload never changes once ready (a new upload gets a new id)
      if ((await fs.stat(out).catch(() => null))?.size === size) continue;
      await fs.mkdir(path.dirname(out), { recursive: true });
      await pipeline(s3.get(id, rel), createWriteStream(`${out}.part`));
      await fs.rename(`${out}.part`, out);
      fetched += 1; bytes += size;
    } catch (e) {
      failed += 1;
      console.error(`[mirror] ${id}/${rel}: ${e.message}`);
    }
  }
}
console.log(`[mirror] ${dest}: ${fetched} file(s) fetched (${(bytes / 1048576).toFixed(1)} MB), ${same} upload(s) already complete${failed ? `, ${failed} failed` : ''}`);
if (failed) process.exit(1);
