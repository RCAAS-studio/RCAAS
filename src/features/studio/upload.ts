/**
 * Chunked resumable upload engine for the studio's Uploader (CLAUDE.md §7.1).
 * Two independent jobs:
 *
 *   1. Walk a dropped folder (drag-and-drop DataTransferItems, or a
 *      <input webkitdirectory> FileList) into a flat file list.
 *   2. Push that file list to the server 8 MB at a time, resuming from
 *      wherever the server says it already got to if a chunk fails.
 *
 * A folder (drag or browse) or a single .zip both work — a lone .zip is
 * uploaded as one file and extracted server-side on finalize
 * (server/src/routes/assets.js), so the client never needs to look inside it.
 */
import { ApiError, createAsset, initAssetFile, uploadAssetChunk, finalizeAsset, finalizeAudio, finalizeVideo360, finalizeImage360, getUploadStatus, type FinishOptions } from '../../lib/api';
import type { StagedFile, UploadProgress, UploadResult } from '../../@types/upload.types';
import type { ConvertedModel, UpChoice } from './modelConvert';
import { studioProperty } from '../scene/scenes';

/** The model converted in a Web Worker (modelConvert.worker.ts), so the tab
 *  keeps responding through a big FBX; on the main thread, as before, if the
 *  worker can't start or meets something workers lack. */
async function convertOffThread(files: StagedFile[], up: UpChoice | undefined, onStage: (s: string) => void, signal?: AbortSignal): Promise<ConvertedModel> {
  signal?.throwIfAborted();
  try {
    return await new Promise<ConvertedModel>((resolve, reject) => {
      const worker = new Worker(new URL('./modelConvert.worker.ts', import.meta.url), { type: 'module' });
      const cleanup = () => { signal?.removeEventListener('abort', abort); worker.terminate(); };
      const abort = () => { cleanup(); reject(signal?.reason); };
      signal?.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }) => {
        if (data.stage !== undefined) return onStage(data.stage);
        cleanup();
        if (data.done) resolve(data.done);
        else reject(Object.assign(new Error(data.error), { retry: data.retry }));
      };
      worker.onerror = (e) => { cleanup(); reject(Object.assign(new Error(e.message || 'The model worker stopped.'), { retry: true })); };
      try { worker.postMessage({ files, up }); }
      catch (error) { cleanup(); reject(error); }
    });
  } catch (err) {
    if (!(err as { retry?: boolean }).retry) throw err;
    console.warn('[model] converting on the main thread instead:', (err as Error).message);
    const { convertModel } = await import('./modelConvert');
    return convertModel(files, { up, onStage });
  }
}

const CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB, per §7.1
/** Same list as modelConvert.ts, kept here so this file doesn't pull in three. */
const MODEL_FILE = /\.(fbx|glb|gltf|obj|ply)$/i;
const MAX_RETRIES_PER_CHUNK = 3;

/* ------------------------------------------------------------------ */
/* Folder walking                                                      */
/* ------------------------------------------------------------------ */

function readAllEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FileSystemEntry[] = [];
    const readBatch = () => {
      reader.readEntries((batch) => {
        if (!batch.length) { resolve(all); return; }
        all.push(...batch);
        readBatch(); // readEntries only returns a batch at a time — drain it
      }, reject);
    };
    readBatch();
  });
}

function fileFromEntry(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function walkEntry(entry: FileSystemEntry, base: string, out: StagedFile[]): Promise<void> {
  const relPath = base ? `${base}/${entry.name}` : entry.name;
  if (entry.isFile) {
    out.push({ relPath, file: await fileFromEntry(entry as FileSystemFileEntry) });
  } else if (entry.isDirectory) {
    const entries = await readAllEntries((entry as FileSystemDirectoryEntry).createReader());
    for (const child of entries) {
       
      await walkEntry(child, relPath, out);
    }
  }
}

/** Drag-and-drop folder support. Falls back to nothing for browsers without
 *  webkitGetAsEntry (Safari has shipped it for years; this isn't IE11). */
export async function filesFromDataTransfer(items: DataTransferItemList): Promise<StagedFile[]> {
  const out: StagedFile[] = [];
  const entries = Array.from(items)
    .map((item) => item.webkitGetAsEntry())
    .filter((e): e is FileSystemEntry => e !== null);
  for (const entry of entries) {
     
    await walkEntry(entry, '', out);
  }
  return out;
}

/** <input webkitdirectory> browse fallback — the browser already flattens
 *  the tree and stamps each File with its folder-relative path. */
export function filesFromFileList(list: FileList): StagedFile[] {
  return Array.from(list).map((file) => ({
    relPath: file.webkitRelativePath || file.name,
    file
  }));
}

/* ------------------------------------------------------------------ */
/* Validation — fail fast, before spending any bandwidth (§7.1)         */
/* ------------------------------------------------------------------ */

/** Returns an error message, or null if the selection is worth uploading. A
 *  single .zip is allowed through untouched — the server extracts it on
 *  finalize and checks it there, since we can't peek inside a zip on the
 *  client without another dependency (CLAUDE.md §4).
 *
 *  The index is NOT reliably called meta.lcc2: Lixel Studio names it after the
 *  capture (Library.lcc2, Floor3_Madan.lcc2, ...). Only require *an* .lcc2. */
export function validateExport(files: StagedFile[]): string | null {
  if (!files.length) return 'Drop a folder or a .zip — it looked empty.';
  if (files.length === 1 && files[0].relPath.toLowerCase().endsWith('.zip')) return null;

  const indexes = files.filter((f) => f.relPath.toLowerCase().endsWith('.lcc2'));
  // A 3D model: converted to one .glb in the browser before upload.
  if (!indexes.length && files.some((f) => MODEL_FILE.test(f.relPath))) return null;
  if (!indexes.length) return 'No .lcc2 index or 3D model here. Pick a Lixel Studio export folder, or an FBX, OBJ, PLY or GLB model.';
  // The .lcc2 is only an index; on its own it points at tiles that aren't here.
  if (files.length === indexes.length) {
    return 'A .lcc2 on its own is only the index — pick the whole export folder (or a .zip of it) so its data/ tiles come too.';
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Upload                                                               */
/* ------------------------------------------------------------------ */

async function uploadOneFile(
  assetId: string,
  staged: StagedFile,
  onBytes: (sentSoFar: number) => void,
  signal?: AbortSignal
): Promise<void> {
  const { relPath, file } = staged;
  const initial = await initAssetFile(assetId, relPath, signal);
  let offset = initial?.bytesReceived ?? 0;
  if (!initial || !Number.isSafeInteger(offset) || offset < 0 || offset > file.size) {
    throw new Error('The server could not confirm upload progress. Try the upload again.');
  }
  onBytes(offset);

  let retries = 0;
  while (offset < file.size) {
    const end = Math.min(offset + CHUNK_BYTES, file.size);
    const chunk = file.slice(offset, end);
     
    const result = await uploadAssetChunk(assetId, relPath, offset, chunk, signal);
    if (result.bytesReceived > file.size) throw new Error('The staged file is larger than the selected file. Start a new upload.');

    if (result.ok) {
      offset = result.bytesReceived;
      onBytes(offset);
      retries = 0;
    } else {
      // 409: the server's already further along than we thought (a retried
      // chunk that actually landed) — resync and continue, don't restart.
      if (result.bytesReceived > offset) {
        offset = result.bytesReceived;
        onBytes(offset);
        continue;
      }
      retries += 1;
      if (retries > MAX_RETRIES_PER_CHUNK) {
        throw new Error(`Upload stalled on "${relPath}" — check your connection and try again.`);
      }
    }
  }
}

/** Uploads every staged file for one variant, then finalizes the asset.
 *  `onProgress` fires with cumulative bytes across all files in the batch. */
export async function uploadVariant(
  files: StagedFile[],
  onProgress: (p: UploadProgress) => void,
  { up = 'auto', onStage = () => {}, project, hold = false, signal }: { up?: UpChoice; onStage?: (stage: string) => void; project?: string | null; hold?: boolean; signal?: AbortSignal } = {}
): Promise<UploadResult> {
  const { keep, skipped } = leaveOut(files);
  files = keep;
  const said = skipped.length ? ` Left out: ${listed(skipped)}.` : '';
  const invalid = validateExport(files);
  if (invalid) throw new Error(invalid + said);

  // A 3D model (no LCC index, not a zip): convert it here, upload one .glb.
  const isZip = files.length === 1 && files[0].relPath.toLowerCase().endsWith('.zip');
  if (!isZip && !files.some((f) => f.relPath.toLowerCase().endsWith('.lcc2'))) {
    const c = await convertOffThread(files, up, onStage, signal);
    onStage('');
    const result = await sendFiles([{ relPath: c.file.name, file: c.file }], onProgress, finalizeAsset, { project, hold, signal });
    return {
      ...result,
      converted: {
        from: files.reduce((n, f) => n + f.file.size, 0),
        triangles: c.triangles, points: c.points, up: c.up, toMetres: c.toMetres, missing: c.missing
      }
    };
  }

  try {
    const result = await sendFiles(files, onProgress, finalizeAsset, { project, hold, signal });
    return { ...result, skipped: [...skipped, ...(result.skipped ?? [])] };
  } catch (e) {
    if (said && e instanceof Error) e.message += said; // a file the scan needed may be one of them
    throw e;
  }
}

/** A file the server can't take is left out rather than failing the upload: 0 bytes (Lixel Studio's
 *  info/poses.json with no recorded path), or a name Windows or the bucket can't store (the server's
 *  uploadPath rule, uploadPolicy.js). If the scan needs it, the server's export check says it's missing. */
export function leaveOut(files: StagedFile[]): { keep: StagedFile[]; skipped: string[] } {
  const skipped: string[] = [];
  const keep = files.filter(({ relPath, file }) => {
    const why = !file.size ? 'empty'
      : relPath.split('/').some((p) => /[. ]$|[<>"|?*:\x00-\x1f]/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)) ? 'name not allowed'
      : '';
    if (why) skipped.push(`${relPath} (${why})`);
    return !why;
  });
  return { keep, skipped };
}

export const listed = (names: string[]) => names.slice(0, 4).join(', ') + (names.length > 4 ? ` and ${names.length - 4} more` : '');

/** Store an upload that was only checked (`hold`) in the project made for it: the New project
 *  dialog's first space. Its files go in that project's storage folder. Safe to call again. */
export async function storeInProject(held: UploadResult, project: string, onProcessing?: () => void): Promise<UploadResult> {
  const finalize = held.format === 'video360' ? finalizeVideo360 : held.format === 'image360' ? finalizeImage360 : finalizeAsset;
  const stored = await finalize(held.assetId, { property: project, onProcessing });
  if (!stored) throw new Error('The server did not confirm the upload. Try again.');
  return { ...held, ...stored, skipped: held.skipped }; // held's list has the studio's own too
}

/* Resume after a reload: each unfinished upload's id is kept in this browser
 * under a hash of its files (path, size, last modified). Picking the same
 * files again continues from the server's byte counts, and retries a
 * finalize that failed. A changed file, another account or an upload the
 * server removed (Storage → idle uploads) starts afresh. */
const RESUME_KEY = 'rcaas-upload-resume';
const RESUME_MAX = 20;

export async function uploadFingerprint(files: StagedFile[]): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null; // not a secure context: no resume after reload
  const text = files.map(({ relPath, file }) => `${relPath}\u0000${file.size}\u0000${file.lastModified}`).sort().join('\n');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function resumeList(): Record<string, string> {
  try { const all = JSON.parse(localStorage.getItem(RESUME_KEY) || '{}'); return all && typeof all === 'object' && !Array.isArray(all) ? all : {}; }
  catch { return {}; }
}
export function rememberUpload(print: string | null, assetId: string | null) {
  if (!print) return;
  const all = resumeList();
  delete all[print];
  if (assetId) all[print] = assetId;
  const keys = Object.keys(all);
  for (const old of keys.slice(0, Math.max(0, keys.length - RESUME_MAX))) delete all[old];
  try { localStorage.setItem(RESUME_KEY, JSON.stringify(all)); } catch { /* private mode: no resume after reload */ }
}
export const rememberedUpload = (print: string | null) => (print && typeof resumeList()[print] === 'string' ? resumeList()[print] : null);

/** The remembered upload if the server still has it for this account, else a new one. */
async function startOrResume(files: StagedFile[], project: string | null, signal?: AbortSignal): Promise<{ assetId: string; print: string | null; finalizeOnly?: boolean }> {
  // the same files for another project are another upload (another bucket folder)
  const own = await uploadFingerprint(files);
  signal?.throwIfAborted();
  const print = own && project ? `${project}:${own}` : own;
  const known = rememberedUpload(print);
  if (known) {
    try {
      await initAssetFile(known, files[0].relPath, signal);
      return { assetId: known, print };
    } catch (e) {
      // gone, finished, or someone else's: start a new one
      if (!(e instanceof ApiError) || ![403, 404, 409].includes(e.status)) throw e;
      if (e.status !== 403) {
        const status = await getUploadStatus(known, signal).catch((error) => {
          if (error instanceof ApiError && [403, 404].includes(error.status)) return null;
          throw error;
        });
        if (status?.status === 'processing' || status?.status === 'ready') return { assetId: known, print, finalizeOnly: true };
        if (status?.status === 'failed' && (status.code ?? 0) >= 500) return { assetId: known, print };
      }
      rememberUpload(print, null);
    }
  }
  // Keep the new ID if the user pauses while the start request is in flight.
  const created = await createAsset(files.map(({ relPath, file }) => ({ relPath, bytes: file.size })), project);
  if (!created?.assetId) throw new Error('Could not start the upload: the server is unreachable.');
  rememberUpload(print, created.assetId);
  return { assetId: created.assetId, print };
}

/**
 * Create (or resume) an asset, push every file 8 MB at a time, finalize.
 * `project`: the project it's for (its files go in that project's storage folder); the editor's
 * own project when not given, none outside a project. `hold`: only check it on the server, and
 * store it later with storeInProject (no project yet, so never one, not even the editor's).
 */
async function sendFiles<T>(
  files: StagedFile[],
  onProgress: (p: UploadProgress) => void,
  finalize: (assetId: string, opts: FinishOptions) => Promise<T | null>,
  { project, hold = false, signal }: { project?: string | null; hold?: boolean; signal?: AbortSignal } = {}
): Promise<T> {
  const { assetId, print, finalizeOnly } = await startOrResume(files, hold ? null : project ?? studioProperty(), signal);
  signal?.throwIfAborted();

  const bytesTotal = files.reduce((sum, f) => sum + f.file.size, 0);
  const sentPerFile = new Map<string, number>();
  const report = () => {
    let bytesSent = 0;
    for (const v of sentPerFile.values()) bytesSent += v;
    onProgress({ bytesSent, bytesTotal });
  };

  for (const staged of finalizeOnly ? [] : files) {
     
    await uploadOneFile(assetId, staged, (sent) => { sentPerFile.set(staged.relPath, sent); report(); }, signal);
  }

  let result: T | null;
  try { result = await finalize(assetId, { hold, signal, onProcessing: () => onProgress({ bytesSent: bytesTotal, bytesTotal, phase: 'processing' }) }); }
  catch (e) {
    // a refused package is gone from the server; anything else can be retried by picking the same files
    if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 409) rememberUpload(print, null);
    throw e;
  }
  if (!result) throw new Error('Upload finished but the server did not confirm it. Pick the same files again to retry.');
  if (!hold) rememberUpload(print, null); // a held upload can still be picked again until it's stored
  return result;
}

/* ------------------------------------------------------------------ */
/* Audio (§6.3) — one .m4a per hotspot, same chunked path               */
/* ------------------------------------------------------------------ */

export const AUDIO_MAX_BYTES = 2 * 1024 * 1024;

/** Checked here for instant feedback; the server checks again, including
 *  that the file really is an MP4 container and not a renamed MP3. */
export function validateAudio(file: File): string | null {
  if (!file.name.toLowerCase().endsWith('.m4a')) {
    return 'Use an AAC .m4a file (mono, 96 kbps). It plays in every browser, including older Safari.';
  }
  if (file.size > AUDIO_MAX_BYTES) {
    return `That file is ${(file.size / 1048576).toFixed(1)} MB. Audio is capped at 2 MB per space: re-encode it mono at 96 kbps, or trim it.`;
  }
  if (!file.size) return 'That file is empty.';
  return null;
}

/** Uploads one audio file and returns the `asset://` reference a scene
 *  document stores (§9) — never a URL. */
export async function uploadAudio(file: File, onProgress: (p: UploadProgress) => void): Promise<string> {
  const invalid = validateAudio(file);
  if (invalid) throw new Error(invalid);
  // Keep the name readable in the inspector, but nothing a path could trip on.
  const relPath = file.name.replace(/[^A-Za-z0-9._-]+/g, '-');
  const result = await sendFiles([{ relPath, file }], onProgress, finalizeAudio);
  return `asset://${result.assetId}/${result.file}`;
}

/* ------------------------------------------------------------------ */
/* 360 camera video — one equirectangular MP4/MOV/WebM as a space        */
/* ------------------------------------------------------------------ */

export const isVideo360File = (name: string) => /\.(mp4|mov|m4v|webm|insv)$/i.test(name);

/** Why this file can't be a 360 space, or null. Reads only the video's
 *  header in the browser: a 360 picture is twice as wide as it is tall. */
export async function checkVideo360(file: File): Promise<string | null> {
  if (/\.insv$/i.test(file.name)) {
    return 'That’s a raw Insta360 file (INSV): two fisheye views, not yet one picture. Export it from Insta360 Studio as a 360 MP4 (equirectangular), then drop that here.';
  }
  if (!/\.(mp4|mov|m4v|webm)$/i.test(file.name)) return 'A 360 video must be an MP4, MOV or WebM file.';
  const url = URL.createObjectURL(file);
  try {
    const shape = await new Promise<{ w: number; h: number } | null>((done) => {
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.muted = true;
      v.onloadedmetadata = () => done({ w: v.videoWidth, h: v.videoHeight });
      v.onerror = () => done(null);
      v.src = url;
    });
    // Not every browser decodes every codec (HEVC in Firefox); let the server check the file then.
    if (!shape || !shape.w || !shape.h) return null;
    const r = shape.w / shape.h;
    if (r < 1.9 || r > 2.1) {
      return `This video is ${shape.w} × ${shape.h}, not a 360 picture (twice as wide as it is tall). Export it from the camera's app as equirectangular 360.`;
    }
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Upload one 360 video, 8 MB at a time (resumes like any upload), as a space's model. */
export async function uploadVideo360(file: File, onProgress: (p: UploadProgress) => void, project?: string | null, hold = false, signal?: AbortSignal): Promise<UploadResult> {
  const invalid = await checkVideo360(file);
  if (invalid) throw new Error(invalid);
  const relPath = file.name.replace(/[^A-Za-z0-9._-]+/g, '-');
  return sendFiles([{ relPath, file }], onProgress, finalizeVideo360, { project, hold, signal });
}

/* ------------------------------------------------------------------ */
/* 360 photo — one equirectangular JPEG/PNG/WebP as a space (2026-12-08) */
/* ------------------------------------------------------------------ */

export const isPanoImageFile = (name: string) => /\.(jpe?g|png|webp)$/i.test(name);
export const PANO_IMAGE_MAX_BYTES = 60 * 1024 * 1024;

/** Why this file can't be a 360 photo space, or null: the same rules as the server
 *  (routes/assets.js checkImage360), checked before a 40 MB upload, not after it. */
export async function checkImage360(file: File): Promise<string | null> {
  if (!isPanoImageFile(file.name)) return `${file.name} isn’t a JPEG, PNG or WebP picture.`;
  if (file.size > PANO_IMAGE_MAX_BYTES) return `${file.name} is ${(file.size / 1048576).toFixed(0)} MB. A 360 photo can be 60 MB at most: export it as a JPEG at quality 85–90.`;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { return `${file.name} couldn’t be opened as a picture. Export it again as a JPEG.`; }
    const w = img.naturalWidth, h = img.naturalHeight;
    if (Math.abs(w / h - 2) > 0.04) return `${file.name} is ${w} × ${h}. A 360 photo is twice as wide as it is tall (equirectangular). Export it as a 360 photo, not a flat or fisheye one.`;
    if (w < 2000) return `${file.name} is only ${w} px wide: it would look blurred all round. Use the camera's full-size export.`;
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Upload one 360 photo (resumes like any upload) as a space's picture. */
export async function uploadImage360(
  file: File, onProgress: (p: UploadProgress) => void,
  { project, hold, signal }: { project?: string | null; hold?: boolean; signal?: AbortSignal } = {}
): Promise<UploadResult> {
  const invalid = await checkImage360(file);
  if (invalid) throw new Error(invalid);
  const relPath = file.name.replace(/[^A-Za-z0-9._-]+/g, '-');
  return sendFiles([{ relPath, file }], onProgress, finalizeImage360, { project, hold, signal });
}
