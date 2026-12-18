import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR, writeFileWhole } from './dataDir.js';
import { validAssetId } from './assetReferences.js';

const directory = path.join(DATA_DIR, 'asset-records');
const fileOf = id => {
  if (!validAssetId(id)) throw Object.assign(new Error('Invalid asset id.'), { status: 400 });
  return path.join(directory, `${id}.json`);
};
export async function assetRecord(id) {
  try {
    const record = JSON.parse(await fs.readFile(fileOf(id), 'utf8'));
    if (!record || record.assetId !== id || !Object.hasOwn(record, 'ownerId') || !['staging', 'ready'].includes(record.status)) throw new Error('Invalid asset ownership record.');
    return record;
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
/** `storagePrefix`: the project folder its files go to in the bucket (storage-s3.js); none = the legacy folder. */
export async function createAssetRecord(id, ownerId, storagePrefix = null) {
  await fs.mkdir(directory, { recursive: true });
  await writeFileWhole(fileOf(id), JSON.stringify({ version: 1, assetId: id, ownerId, ...(storagePrefix ? { storagePrefix } : {}), createdAt: new Date().toISOString(), status: 'staging' }), { flag: 'wx' });
}
/** `extra`: more fields written in the same write (the finished finalize job and its result). */
export async function completeAssetRecord(id, files, extra = {}) {
  const record = await assetRecord(id);
  if (!record) throw new Error('Upload ownership record is missing.');
  await writeFileWhole(fileOf(id), JSON.stringify({ ...record, ...extra, status: 'ready', completedAt: new Date().toISOString(), files }));
}
/** Change fields of an unfinished upload's record (its finalize job, its project folder). Under the upload's lock. */
export async function updateAssetRecord(id, patch) {
  const record = await assetRecord(id);
  if (!record) throw new Error('Upload ownership record is missing.');
  if (record.status === 'ready') throw Object.assign(new Error('This upload has already finished.'), { status: 409 });
  const next = { ...record, ...patch };
  await writeFileWhole(fileOf(id), JSON.stringify(next));
  return next;
}
export const removeAssetRecord = id => fs.rm(fileOf(id), { force: true });
/** Every catalog record: id -> record. */
export async function allAssetRecords() {
  let names;
  try { names = await fs.readdir(directory); } catch (error) { if (error.code === 'ENOENT') return new Map(); throw error; }
  const out = new Map();
  for (const name of names.filter(name => name.endsWith('.json') && validAssetId(name.slice(0, -5)))) {
    const record = await assetRecord(name.slice(0, -5));
    if (record) out.set(record.assetId, record);
  }
  return out;
}
