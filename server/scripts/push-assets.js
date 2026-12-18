#!/usr/bin/env node
/**
 * Copy this PC's uploaded assets (server/src/data/assets, or ASSET_DIR) into
 * the S3 bucket set in server/.env, so every PC and the hosted API can serve
 * them. Run it once on each PC that has uploads, before or after switching
 * ASSET_DRIVER=s3 on. Each asset goes to the key the API will read: its
 * project's folder (<storagePrefix>/assets/<id>/, from DATA_DIR's asset
 * record) or the legacy S3_PREFIX<id>/. A file already there with the same
 * contents is skipped. Conflicting keys are reported and never overwritten.
 * Newly copied files are read back and compared. Nothing is deleted.
 * Settings come from server/.env; variables already set (DATA_DIR,
 * ASSET_DIR, S3_*) win, so production can run it with its own values.
 *
 *   cd server && npm run assets:push             copy what's missing
 *   cd server && npm run assets:push -- --dry-run   list it, send nothing
 */
import 'dotenv/config';
import { createReadStream, promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createS3Driver } from '../src/storage-s3.js';
import { ASSET_DIR, contentTypeFor } from '../src/storage.js';
import { assetRecord } from '../src/assetCatalog.js';

const dry = process.argv.includes('--dry-run');
const prefixes = new Map();
const folderOf = async (id) => {
  if (!prefixes.has(id)) prefixes.set(id, (await assetRecord(id))?.storagePrefix ?? null);
  return prefixes.get(id);
};
let s3;
try { s3 = createS3Driver(process.env, { folderOf }); } catch (e) { console.error(e.message); process.exit(1); }

async function checksum(stream, algorithm) {
  const hash = createHash(algorithm);
  for await (const bytes of stream) hash.update(bytes);
  return hash.digest('hex');
}
const statRemote = (id, rel) => s3.stat(id, rel).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
async function matches(id, file, localSize, remote) {
  if (remote?.bytes !== localSize) return false;
  if (/^[0-9a-f]{32}$/i.test(remote.etag ?? '')) {
    return remote.etag.toLowerCase() === await checksum(createReadStream(file.full), 'md5');
  }
  const remoteHash = await checksum(s3.get(id, file.rel), 'sha256');
  return remoteHash === await checksum(createReadStream(file.full), 'sha256');
}

async function files(dir, base = dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(full, base)));
    else if (e.isFile()) out.push({ full, rel: path.relative(base, full).split(path.sep).join('/') });
  }
  return out;
}

let assets;
try { assets = (await fs.readdir(ASSET_DIR, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); } catch (e) {
  if (e.code === 'ENOENT') { console.log(`No uploads on this PC (${ASSET_DIR}). Nothing to push.`); process.exit(0); }
  throw e;
}

let sent = 0, skipped = 0, bytes = 0, failed = 0;
for (const id of assets) {
  let mine = 0;
  for (const f of await files(path.join(ASSET_DIR, id))) {
    try {
      const { size } = await fs.stat(f.full);
      const there = await statRemote(id, f.rel);
      if (there) {
        if (!(await matches(id, f, size, there))) throw new Error('Existing object differs. Investigate the destination key.');
        skipped += 1;
        continue;
      }
      if (!dry) {
        const md5 = await checksum(createReadStream(f.full), 'md5');
        try {
          await s3.put(id, f.rel, createReadStream(f.full), contentTypeFor(f.rel), {
            createOnly: true, contentMd5: Buffer.from(md5, 'hex').toString('base64')
          });
        } catch (error) { if (error.code !== 'EEXIST') throw error; }
        if (!(await matches(id, f, size, await statRemote(id, f.rel)))) throw new Error('Destination checksum or size verification failed.');
      }
      sent += 1; mine += 1; bytes += size;
    } catch (error) {
      failed += 1;
      console.error(`${id}/${f.rel}: ${error.message}`);
    }
  }
  const folder = await folderOf(id);
  console.log(`${id}${folder ? ` (${folder}/)` : ''}: ${mine ? `${dry ? 'would send' : 'sent'} ${mine} file(s)` : 'already in the bucket'}`);
}
const mb = (bytes / 1024 / 1024).toFixed(1);
console.log(`\n${dry ? 'Would copy' : 'Copied and verified'} ${sent} file(s), ${mb} MB. ${skipped} already verified, ${failed} failed.`);
if (failed) process.exitCode = 1;
