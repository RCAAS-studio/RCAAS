// The upload catalogue, one record per upload (docStore.js 'assetRecords': data/asset-records/, or app.asset_records).
import * as docs from './docStore.js';
import { validAssetId } from './assetReferences.js';

const keyOf = id => {
  if (!validAssetId(id)) throw Object.assign(new Error('Invalid asset id.'), { status: 400 });
  return id;
};
const checked = (id, record) => {
  if (!record || record.assetId !== id || !Object.hasOwn(record, 'ownerId') || !['staging', 'ready'].includes(record.status)) throw new Error('Invalid asset ownership record.');
  return record;
};
export async function assetRecord(id) {
  const record = await docs.get('assetRecords', keyOf(id));
  return record === null ? null : checked(id, record);
}
/** `storagePrefix`: the project folder its files go to in the bucket (storage-s3.js); none = the legacy folder. */
export async function createAssetRecord(id, ownerId, storagePrefix = null) {
  await docs.create('assetRecords', keyOf(id), { version: 1, assetId: id, ownerId, ...(storagePrefix ? { storagePrefix } : {}), createdAt: new Date().toISOString(), status: 'staging' });
}
/** `extra`: more fields written in the same write (the finished finalize job and its result). */
export async function completeAssetRecord(id, files, extra = {}) {
  const record = await assetRecord(id);
  if (!record) throw new Error('Upload ownership record is missing.');
  await docs.put('assetRecords', id, { ...record, ...extra, status: 'ready', completedAt: new Date().toISOString(), files });
}
/** Change fields of an unfinished upload's record (its finalize job, its project folder). Under the upload's lock. */
export async function updateAssetRecord(id, patch) {
  const record = await assetRecord(id);
  if (!record) throw new Error('Upload ownership record is missing.');
  if (record.status === 'ready') throw Object.assign(new Error('This upload has already finished.'), { status: 409 });
  const next = { ...record, ...patch };
  await docs.put('assetRecords', id, next);
  return next;
}
export const removeAssetRecord = id => docs.remove('assetRecords', keyOf(id));
/** Every catalog record: id -> record. */
export async function allAssetRecords() {
  const out = new Map();
  for (const { key: [id], doc } of await docs.list('assetRecords')) if (validAssetId(id)) out.set(id, checked(id, doc));
  return out;
}
