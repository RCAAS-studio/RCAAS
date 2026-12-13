/**
 * Upload init/chunk/finalize + range-capable read (CLAUDE.md §7.1, §9).
 *
 * One assetId per upload (one per splat variant — high/medium/low are three
 * separate assets, per the scene schema's `splat.variants`, CLAUDE.md §5.2).
 * Files land in a local staging area first, one small chunk at a time, and
 * only move into real storage (storage.js) on finalize — so a scan is never
 * held in server memory to validate it (§7.1), and a half-finished upload
 * never pollutes the asset store.
 *
 * Resumability needs no client-side bookkeeping: POST .../files always
 * reports how many bytes of that relPath are already staged, so a dropped
 * connection resumes from there instead of restarting (§7.1).
 */
import { Router } from 'express';
import express from 'express';
import { promises as fs, createWriteStream, createReadStream } from 'fs';
import path from 'path';
import { randomUUID, createHash } from 'crypto';
import yauzl from 'yauzl';
import zlib from 'zlib';
import { Readable, Transform, pipeline } from 'stream';
import { pipeline as pipelineAsync } from 'node:stream/promises';
import { requireEditorSession, readSession, staleReason } from '../middleware/auth.js';
import { assetGuard, refuseStaff, freshSession } from '../access.js';
import { recordAsset } from '../activity.js';
import * as storage from '../storage.js';
import { buildFloorPlan, renameRooms, saveMarks } from '../floorplan.js';
import { writeFileWhole } from '../dataDir.js';
import { outsideLocks, withWriteLock } from '../writeQueue.js';
import { assetRecord, createAssetRecord, completeAssetRecord, removeAssetRecord, updateAssetRecord } from '../assetCatalog.js';
import { readAssetAccess, assertAssetUnreferenced, mayManageAsset } from '../assetAccess.js';
import { cleanAssetPath } from '../assetReferences.js';
import { assetsChanged } from '../assetChanges.js';
import { STAGING_DIR, OWNERS_DIR } from './storage.js';
import { rateLimiter } from '../rateLimit.js';
import { getProperty, propertyIsVisible, ensureStoragePrefix } from '../store.js';
import { uploadPath, uploadManifest, checkUploadSize, stagedInventory, verifyUpload, uploadError, LCC_INDEX_MAX_BYTES } from '../uploadPolicy.js';

export const assetsRouter = Router();

// Every route joins :assetId into a filesystem path, and several rm -rf it.
// Same rule storage.js enforces — letters, digits, _ and - only, so "..",
// "/" and "\\" never reach path.join.
assetsRouter.param('assetId', (req, res, next, id) => {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: 'Invalid asset id.' });
  next();
});

// STAGING_DIR: chunks before finalize. OWNERS_DIR: who started each upload,
// kept apart from uploaded files so a ZIP cannot replace it.
const CHUNK_MAX = '16mb'; // client sends 8 MB chunks (§7.1); headroom for slop

const ownerFile = (assetId) => path.join(OWNERS_DIR, `${assetId}.json`);
const withUpload = (fn) => (req, res, next) => {
  // A finalize job holds this upload's lock while it stores the files (minutes, for a big scan):
  // answer now instead of queueing behind it (finalize itself is answered by finalizeBusy).
  if (jobs.has(req.params.assetId) && !req.finalizing) return res.status(409).json({ error: 'This upload is being processed. Wait for it to finish.' });
  return lockedUpload(fn, req, res, next);
};
const lockedUpload = (fn, req, res, next) => withWriteLock(`upload:${req.params.assetId}`, async () => {
  if (await refuseStaff(req, res)) return;
  let owner;
  try {
    owner = JSON.parse(await fs.readFile(ownerFile(req.params.assetId), 'utf8'));
    const staging = await fs.stat(path.join(STAGING_DIR, req.params.assetId));
    if (!staging.isDirectory()) throw new Error('Invalid upload staging directory.');
  } catch (err) {
    if (err.code === 'ENOENT') return res.status(404).json({ error: 'This upload is no longer available. Start the upload again.' });
    throw err;
  }
  if (!owner || !Object.hasOwn(owner, 'ownerId') || owner.ownerId !== (req.session.sub ?? null)) {
    return res.status(403).json({ error: 'Only the account that started this upload can change it.' });
  }
  req.uploadOwner = owner;
  if ((await assetRecord(req.params.assetId))?.status === 'ready') {
    return res.status(409).json({ error: 'This upload has already finished. Start a new upload to replace it.' });
  }
  try {
    return await fn(req, res, next);
  } finally {
    // Finalization (including a rejected upload) removes staging. Retire its
    // ownership record as well, so completed IDs cannot be staged again.
    try { await fs.stat(path.join(STAGING_DIR, req.params.assetId)); }
    catch (err) {
      if (err.code !== 'ENOENT') throw err;
      await fs.rm(ownerFile(req.params.assetId), { force: true });
    }
  }
}).catch(next);

function newAssetId() {
  return `ast_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

/** No `..`, no leading slash, no backslashes — a relPath is a posix-relative path. */
function safeRelPath(relPath) {
  return uploadPath(relPath);
}

function stagingFile(assetId, relPath) {
  return path.join(STAGING_DIR, assetId, relPath);
}

async function stagedBytes(assetId, relPath) {
  try {
    const s = await fs.stat(stagingFile(assetId, relPath));
    return s.size;
  } catch (err) {
    if (err.code === 'ENOENT') return 0;
    throw err;
  }
}

/* -------------------------------------------------------------------- */
/* Create — mints an assetId and its staging area                        */
/* -------------------------------------------------------------------- */

// Per account, per 10 minutes: resuming reuses its upload, so only a flood of new ones is refused.
const tooManyUploads = rateLimiter(Number(process.env.UPLOAD_START_RATE_MAX) || 30);

// Start an upload: a new asset id to send a scan's files to (team accounts, not staff).
assetsRouter.post('/', requireEditorSession, async (req, res, next) => {
  try {
    if (await refuseStaff(req, res)) return;
    if (tooManyUploads(req.session.sub ?? req.ip)) return res.status(429).json({ error: 'Too many new uploads in the last 10 minutes. Wait a few minutes, or pick the same files again to continue one that stopped.' });
    const files = uploadManifest(req.body?.files);
    // The project it's for, if the studio says: its files go in that project's bucket folder.
    let storagePrefix = null;
    if (req.body?.property != null) {
      const project = await getProperty(req.body.property);
      if (!project || !propertyIsVisible(project, req.session)) return res.status(404).json({ error: 'Project not found.' });
      storagePrefix = await ensureStoragePrefix(project.id);
    }
    const assetId = newAssetId();
    await fs.mkdir(path.join(STAGING_DIR, assetId), { recursive: true });
    await fs.mkdir(OWNERS_DIR, { recursive: true });
    await fs.writeFile(ownerFile(assetId), JSON.stringify({ ownerId: req.session.sub ?? null, files }), { flag: 'wx' });
    await createAssetRecord(assetId, req.session.sub ?? null, storagePrefix);
    res.json({ assetId });
  } catch (err) {
    next(err);
  }
});

/* -------------------------------------------------------------------- */
/* Init / resume-check for one file                                      */
/* -------------------------------------------------------------------- */

// One file of an upload, at its path inside the asset (chunked and resumable).
assetsRouter.post('/:assetId/files', requireEditorSession, withUpload(async (req, res, next) => {
  try {
    const relPath = safeRelPath(req.body?.relPath);
    if (!relPath) return res.status(400).json({ error: 'relPath is required and must be a relative path.' });
    const bytesReceived = await stagedBytes(req.params.assetId, relPath);
    res.json({ relPath, bytesReceived });
  } catch (err) {
    next(err);
  }
}));

/* -------------------------------------------------------------------- */
/* Chunk — raw bytes, appended at a caller-declared offset                */
/* -------------------------------------------------------------------- */

assetsRouter.put(
  '/:assetId/files/chunk',
  requireEditorSession,
  express.raw({ type: () => true, limit: CHUNK_MAX }),
  withUpload(async (req, res, next) => {
    try {
      const relPath = safeRelPath(req.query.relPath);
      const offset = Number(req.query.offset);
      if (!relPath) return res.status(400).json({ error: 'relPath is required and must be a relative path.' });
      if (!Number.isSafeInteger(offset) || offset < 0) {
        return res.status(400).json({ error: 'offset must be a non-negative integer.' });
      }
      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(400).json({ error: 'Empty chunk body.' });
      }
      const expected = req.uploadOwner.files;
      if (expected && (!Object.hasOwn(expected, relPath) || offset + req.body.length > expected[relPath])) {
        return res.status(400).json({ error: 'This chunk does not match the declared upload files.' });
      }

      const current = await stagedBytes(req.params.assetId, relPath);
      if (current !== offset) {
        // Caller's view of the file is stale — tell it where to actually resume.
        return res.status(409).json({ error: 'Offset does not match bytes already staged.', bytesReceived: current });
      }
      // A declared package was budgeted at creation and each chunk is bounded
      // above. Only legacy uploads need a disk inventory on every chunk.
      if (!expected) {
        const inventory = await stagedInventory(path.join(STAGING_DIR, req.params.assetId));
        if ([...inventory.files.keys()].some(file => file !== relPath && file.toLowerCase() === relPath.toLowerCase())) {
          return res.status(400).json({ error: 'Duplicate upload paths are not allowed.' });
        }
        checkUploadSize(inventory.total + req.body.length, inventory.files.size + (inventory.files.has(relPath) ? 0 : 1), offset + req.body.length);
      }

      const dest = stagingFile(req.params.assetId, relPath);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await new Promise((resolve, reject) => {
        const ws = createWriteStream(dest, { flags: offset === 0 ? 'w' : 'r+', start: offset });
        ws.on('error', reject);
        // 'close', not 'finish': finish fires once the data is handed to the
        // OS but the fd is still open, and Windows won't delete a directory
        // that still has open handles — which left rejected uploads staged.
        ws.on('close', resolve);
        ws.end(req.body);
      });

      res.json({ relPath, bytesReceived: offset + req.body.length });
    } catch (err) {
      next(err);
    }
  })
);

/* -------------------------------------------------------------------- */
/* Zip — extracted in place, staging-to-staging, before finalize's       */
/* usual validate-and-move (so drop-a-zip and drop-a-folder converge     */
/* on the exact same code path from here on).                           */
/* -------------------------------------------------------------------- */

/** Extract serially with bounded expanded bytes and entries. Reject ambiguous
 * paths, links and attempts to overwrite the archive being read. */
function extractZipToStaging(assetId, zipRelPath) {
  const zipPath = stagingFile(assetId, zipRelPath);
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err) return reject(err);
      let failed = false, expanded = 0, count = 0;
      const names = new Set();
      const fail = (error) => {
        if (failed) return;
        failed = true;
        zipfile.close();
        reject(error);
      };
      zipfile.on('error', fail);
      zipfile.on('end', resolve);
      zipfile.on('entry', async (entry) => {
        try {
          if (failed) return;
          count++;
          expanded += entry.uncompressedSize;
          checkUploadSize(expanded, count, entry.uncompressedSize);
          const directory = /\/$/.test(entry.fileName);
          const relPath = safeRelPath(directory ? entry.fileName.slice(0, -1) : entry.fileName);
          const type = (entry.externalFileAttributes >>> 16) & 0xf000;
          if (!relPath || relPath.toLowerCase() === zipRelPath.toLowerCase()
            || names.has(relPath.toLowerCase()) || (type && type !== (directory ? 0x4000 : 0x8000))) {
            throw uploadError('The ZIP contains an unsafe or duplicate path.');
          }
          names.add(relPath.toLowerCase());
          if (!directory) {
            const readStream = await new Promise((yes, no) => zipfile.openReadStream(entry, (error, stream) => error ? no(error) : yes(stream)));
            const dest = stagingFile(assetId, relPath);
            await fs.mkdir(path.dirname(dest), { recursive: true });
            let crc = 0;
            const checksum = new Transform({ transform(chunk, encoding, done) {
              crc = zlib.crc32(chunk, crc);
              done(null, chunk);
            } });
            // yauzl verifies actual expanded length; pipeline closes both handles
            // before cleanup, including on Windows and corrupt ZIPs.
            await pipelineAsync(readStream, checksum, createWriteStream(dest, { flags: 'wx' }));
            if (crc !== entry.crc32) throw uploadError('The ZIP contains a corrupt file.');
          }
          if (!failed) zipfile.readEntry();
        } catch (error) { fail(error); }
      });
      zipfile.readEntry();
    });
  });
}

/* -------------------------------------------------------------------- */
/* meta.lcc2 — plain JSON, despite the extension. Its `root` tree lists   */
/* every tile the renderer will ask for, so we can check an export is     */
/* actually complete instead of finding out as a 404 storm at view time.  */
/* -------------------------------------------------------------------- */

/** Every splat/mesh/bvh file the index references, as paths relative to
 *  meta.lcc2's own directory. The `child` map is keyed by octant, not an
 *  array, so walk values either way. */
function collectReferencedFiles(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out;
  for (const key of ['splatFiles', 'meshFiles', 'bvhFiles']) {
    for (const f of node[key] ?? []) if (typeof f === 'string') out.add(f.replace(/\\/g, '/'));
  }
  const kids = node.child;
  if (Array.isArray(kids)) for (const c of kids) collectReferencedFiles(c, out);
  else if (kids && typeof kids === 'object') for (const c of Object.values(kids)) collectReferencedFiles(c, out);
  return out;
}

/* -------------------------------------------------------------------- */
/* Finalize — validate + move staged files into real storage              */
/* -------------------------------------------------------------------- */

async function listStagedFiles(assetId) {
  const root = path.join(STAGING_DIR, assetId);
  let entries;
  try {
    entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return entries
    .filter((e) => e.isFile())
    // Node's recursive readdir gives `parentPath` (or `path` on older 20.x) per entry.
    .map((e) => path.relative(root, path.join(e.parentPath ?? e.path, e.name)).replace(/\\/g, '/'));
}

/** Check every source before writing any object; hash in bounded streaming
 * memory. Readiness is committed only after the entire copy succeeds. */
async function copyStagedAsset(assetId, relPaths) {
  const files = {};
  for (const relPath of relPaths) {
    const full = stagingFile(assetId, relPath);
    const { size } = await fs.stat(full);
    if (!size) throw Object.assign(new Error(`${relPath} uploaded empty. Upload the complete file before finalizing.`), { status: 400 });
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(full)) hash.update(chunk);
    files[relPath] = { bytes: size, sha256: hash.digest('hex') };
  }
  for (const relPath of relPaths) await storage.put(assetId, relPath, createReadStream(stagingFile(assetId, relPath)));
  return files;
}

/* -------------------------------------------------------------------- */
/* Audio (§6.3) — one AAC .m4a, at most 2 MB. Same upload, same asset ids */
/* as a splat export; only the validation differs.                       */
/* -------------------------------------------------------------------- */

const AUDIO_MAX_BYTES = 2 * 1024 * 1024;

/** An .m4a is an MP4 container: bytes 4-8 are "ftyp". Catches an .mp3 or a
 *  .wav renamed to .m4a, which would otherwise fail silently on a visitor's
 *  phone instead of here. */
async function looksLikeMp4(file) {
  const fh = await fs.open(file, 'r');
  try {
    const head = Buffer.alloc(12);
    const { bytesRead } = await fh.read(head, 0, 12, 0);
    return bytesRead === 12 && head.toString('latin1', 4, 8) === 'ftyp';
  } finally {
    await fh.close();
  }
}

/** Refuse a finalize for good: its staging goes (nothing to retry), and the job reports `error`. */
async function refuse(assetId, error, code = 400) {
  await fs.rm(path.join(STAGING_DIR, assetId), { recursive: true, force: true });
  return { code, error };
}

/** A 360 camera video, equirectangular (2:1), as a space of its own: one
 *  MP4/MOV (checked by its `ftyp` box) or WebM (its EBML header). Stored as
 *  is; visitors stream it by byte range like any asset. Raw INSV isn't one:
 *  it's two fisheye views that Insta360's own software stitches first. */
async function checkVideo360(assetId) {
  const relPaths = await listStagedFiles(assetId);
  if (relPaths.length !== 1) return refuse(assetId, 'Upload one 360 video at a time.');
  const [relPath] = relPaths;
  const ext = relPath.toLowerCase().split('.').pop();
  if (ext === 'insv') {
    return refuse(assetId, 'That’s a raw Insta360 file (INSV): two fisheye views, not yet one picture. Export it from Insta360 Studio as a 360 MP4 (equirectangular), then upload that.');
  }
  if (!['mp4', 'mov', 'm4v', 'webm'].includes(ext)) return refuse(assetId, 'A 360 video must be an MP4, MOV or WebM file.');
  const full = stagingFile(assetId, relPath);
  const { size } = await fs.stat(full);
  if (!size) return refuse(assetId, `${relPath} uploaded empty. Upload it again.`);
  const fh = await fs.open(full, 'r');
  const head = Buffer.alloc(12);
  try { await fh.read(head, 0, 12, 0); } finally { await fh.close(); }
  const ok = ext === 'webm' ? head.readUInt32BE(0) === 0x1a45dfa3 : head.toString('latin1', 4, 8) === 'ftyp';
  if (!ok) return refuse(assetId, `${relPath} isn’t really a video file of that kind. Export it again.`);
  return { relPaths, result: { assetId, bytes: size, fileCount: 1, meta: relPath, format: 'video360', splatCount: null, bbox: null } };
}

/** A 360 photo, equirectangular (2:1), as a space of its own: one JPEG, PNG or
 *  WebP, recognised by its first bytes and measured from its header. Stored as is.
 *  A fisheye pair or a flat photo is refused here, not shown stretched to visitors. */
const PANO_IMAGE_MAX = 60 * 1024 * 1024;
async function checkImage360(assetId) {
  const relPaths = await listStagedFiles(assetId);
  if (relPaths.length !== 1) return refuse(assetId, 'Upload one 360 photo per space.');
  const [relPath] = relPaths;
  const full = stagingFile(assetId, relPath);
  const { size } = await fs.stat(full);
  if (!size) return refuse(assetId, `${relPath} uploaded empty. Upload it again.`);
  if (size > PANO_IMAGE_MAX) return refuse(assetId, `${relPath} is ${(size / 1048576).toFixed(0)} MB. A 360 photo can be 60 MB at most: export it as a JPEG at quality 85–90.`, 413);
  const fh = await fs.open(full, 'r');
  const head = Buffer.alloc(Math.min(size, 512 * 1024)); // a camera's EXIF and XMP come before the JPEG's size
  try { await fh.read(head, 0, head.length, 0); } finally { await fh.close(); }
  const kind = imageKind(head);
  if (!kind) return refuse(assetId, `${relPath} isn’t a JPEG, PNG or WebP picture. Export the 360 photo as a JPEG.`);
  const dims = imageSize(head, kind);
  if (!dims) return refuse(assetId, `The size of ${relPath} couldn’t be read. Export it again as a JPEG.`);
  const [w, h] = dims;
  if (Math.abs(w / h - 2) > 0.04) {
    return refuse(assetId, `${relPath} is ${w} × ${h}. A 360 photo is twice as wide as it is tall (equirectangular, e.g. 6080 × 3040). Export it from the camera's app as a 360 photo, not a flat or fisheye one.`);
  }
  if (w < 2000) return refuse(assetId, `${relPath} is only ${w} px wide: it would look blurred all round. Use the camera's full-size export (4000 px wide or more).`);
  return { relPaths, result: { assetId, bytes: size, fileCount: 1, meta: relPath, format: 'image360', splatCount: null, bbox: null, width: w, height: h } };
}

async function checkAudio(assetId) {
  const relPaths = await listStagedFiles(assetId);
  if (relPaths.length !== 1) return refuse(assetId, 'Upload one audio file at a time.');
  const [relPath] = relPaths;
  if (!relPath.toLowerCase().endsWith('.m4a')) {
    return refuse(assetId, 'Audio must be AAC in an .m4a file (mono, 96 kbps). That format plays in every browser, including older Safari.');
  }
  const full = stagingFile(assetId, relPath);
  const { size } = await fs.stat(full);
  if (!size) return refuse(assetId, `${relPath} uploaded empty.`);
  if (size > AUDIO_MAX_BYTES) {
    return refuse(assetId, `${relPath} is ${(size / 1048576).toFixed(1)} MB. Audio is capped at 2 MB per space — re-encode it mono at 96 kbps, or trim it.`);
  }
  if (!(await looksLikeMp4(full))) return refuse(assetId, `${relPath} isn't really an .m4a file — export it again as AAC (.m4a).`);
  return { relPaths, result: { assetId, bytes: size, file: relPath } };
}

/* -------------------------------------------------------------------- */
/* 3D models — FBX / OBJ / PLY / glTF. The studio converts them in the   */
/* browser (src/lib/modelConvert.ts: upright, metres, centred, a floor   */
/* for point clouds, meshopt-compressed) and uploads one .glb. This     */
/* checks it is one, and keeps a gzipped copy to send (§3 budgets).     */
/* -------------------------------------------------------------------- */

const MODEL_SOURCE = /\.(fbx|obj|ply|gltf)$/i;

/** Reads the start of a GLB: its header and JSON chunk, never the geometry
 *  (§7.1). Returns { kind } or { error }. */
export function inspectGlb(head, name) {
  if (head.length < 20 || head.toString('latin1', 0, 4) !== 'glTF') return { error: `${name} isn't a GLB file.` };
  if (head.readUInt32LE(4) !== 2) return { error: `${name} is glTF version ${head.readUInt32LE(4)}; only version 2 loads.` };
  const jsonLength = head.readUInt32LE(12);
  if (head.toString('latin1', 16, 20) !== 'JSON' || 20 + jsonLength > head.length) {
    return { error: `${name} has no readable scene description. Export it again.` };
  }
  let gltf;
  try {
    gltf = JSON.parse(head.toString('utf8', 20, 20 + jsonLength));
  } catch {
    return { error: `${name} has a corrupt scene description. Export it again.` };
  }
  // mode 0 = POINTS. The converter adds a hidden floor to a point cloud, on
  // a node named rcaas-collision, so "points" means: everything *drawn* is
  // points. (The exporter names nodes, not meshes.)
  const meshes = gltf.meshes ?? [];
  if (!meshes.some((m) => m.primitives?.length)) return { error: `${name} has no geometry in it.` };
  const hidden = new Set((gltf.nodes ?? []).filter((n) => n.name === 'rcaas-collision').map((n) => n.mesh));
  const drawn = meshes.filter((_, i) => !hidden.has(i)).flatMap((m) => m.primitives ?? []);
  return { kind: drawn.length && drawn.every((p) => p.mode === 0) ? 'points' : 'mesh' };
}

async function checkGlb(assetId, relPath) {
  const full = stagingFile(assetId, relPath);
  const { size } = await fs.stat(full);
  if (!size) return refuse(assetId, `${relPath} uploaded empty. Upload it again.`);
  // Header + JSON: the JSON chunk is the scene description, a few MB at most.
  const fh = await fs.open(full, 'r');
  let head;
  try {
    const want = Math.min(size, 16 * 1024 * 1024);
    head = Buffer.alloc(want);
    await fh.read(head, 0, want, 0);
  } finally {
    await fh.close();
  }
  const found = inspectGlb(head, relPath);
  if (found.error) return refuse(assetId, found.error);
  return {
    relPaths: [relPath],
    result: { assetId, bytes: size, fileCount: 1, meta: relPath, format: 'glb', kind: found.kind, splatCount: null, bbox: null },
    // Meshopt data is laid out to compress well; the read route sends this
    // copy to any client that accepts gzip and didn't ask for a byte range.
    after: async () => { await storage.put(assetId, `${relPath}.gz`, createReadStream(full).pipe(zlib.createGzip({ level: 6 }))); return {}; }
  };
}

const exists = (file) => fs.stat(file).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; });

/** A restart can stop a ZIP extraction half way. Put staging back as it was before (the archive
 *  alone) or as after (the extracted files alone), so finalize can simply run again. */
async function recoverExtraction(assetId, owner) {
  const zip = owner.extracting;
  if (!zip || !(await exists(stagingFile(assetId, zip)))) return;
  const declared = owner.files ? Object.keys(owner.files) : null;
  if (!declared || (declared.length === 1 && declared[0] === zip)) {
    for (const rel of await listStagedFiles(assetId)) if (rel !== zip) await fs.rm(stagingFile(assetId, rel), { force: true });
  } else {
    await fs.rm(stagingFile(assetId, zip), { force: true }); // the manifest already names the extracted files
  }
}

/**
 * Everything finalize checks before storing: which files, and what the studio is told about them.
 * Cheap (reads staging only, extracts a ZIP in place). Refusals remove staging.
 * Returns { relPaths, result, after? } or { code, error }.
 */
async function checkUpload(assetId, kind, owner) {
  if (kind === 'audio') return checkAudio(assetId);
  if (kind === 'video360') return checkVideo360(assetId);
  if (kind === 'image360') return checkImage360(assetId);
  let relPaths = await listStagedFiles(assetId);
  if (!relPaths.length) return { code: 400, error: 'No files were uploaded for this asset.' };

  // A single .zip upload extracts in place, then the rest runs exactly as it
  // would for a dropped folder — one code path either way.
  const zipRelPath = relPaths.length === 1 && relPaths[0].toLowerCase().endsWith('.zip') ? relPaths[0] : null;
  if (zipRelPath) {
    owner.extracting = zipRelPath;
    await writeFileWhole(ownerFile(assetId), JSON.stringify(owner));
    try {
      await extractZipToStaging(assetId, zipRelPath);
    } catch (error) {
      // Don't leak yauzl's raw error text (§11: no exception strings).
      return refuse(assetId, error.status === 413 ? error.message : 'That zip looks corrupt or unsafe — re-export it and try again.', error.status === 413 ? 413 : 400);
    }
    // The archive is now replaced by extracted files. Persist their lengths
    // first (so a cloud copy failure, or a restart, can retry safely), then drop it.
    const extracted = await stagedInventory(path.join(STAGING_DIR, assetId));
    extracted.files.delete(zipRelPath);
    owner.files = Object.fromEntries(extracted.files);
    await writeFileWhole(ownerFile(assetId), JSON.stringify(owner));
    await fs.rm(stagingFile(assetId, zipRelPath), { force: true });
    relPaths = await listStagedFiles(assetId);
    if (!relPaths.length) return refuse(assetId, 'The zip file was empty.');
  }

  // One .glb: a 3D model the studio converted (FBX/OBJ/PLY/glTF).
  if (relPaths.length === 1 && relPaths[0].toLowerCase().endsWith('.glb')) return checkGlb(assetId, relPaths[0]);
  // A model that skipped the studio's conversion: inside a zip, most likely.
  if (!relPaths.some((p) => p.toLowerCase().endsWith('.lcc2')) && relPaths.some((p) => MODEL_SOURCE.test(p))) {
    return refuse(assetId, "3D models are converted in the studio before upload. Pick the model's folder or its files, not a .zip.");
  }

  // The index is NOT reliably called meta.lcc2 — Lixel Studio names it after
  // the capture (Library.lcc2, Bar_Restro.lcc2, ...), and a folder can hold
  // more than one, including a stale one left over from an earlier export.
  // So: don't trust the filename. Check each candidate against the files
  // actually present and use the one that matches; a stale index is exactly
  // the thing that shows up later as a 404 storm from CollLoader.
  const indexPaths = relPaths
    .filter((p) => p.toLowerCase().endsWith('.lcc2'))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  if (!indexPaths.length) {
    return refuse(assetId, 'No .lcc2 index, .obj or .ply found in the upload. Pick the whole Lixel Studio export, or an OBJ/PLY model.');
  }

  const sizes = (await stagedInventory(path.join(STAGING_DIR, assetId))).files;
  let chosen = null; // first candidate whose every referenced tile is present
  let closest = null; // else the least-broken one, for the error message
  for (const relPath of indexPaths) {
    let meta;
    try {
      // ~100 KB of JSON: the index, not the scan (§7.1's "never load a scan
      // into server memory" still holds).
      if ((await fs.stat(stagingFile(assetId, relPath))).size > LCC_INDEX_MAX_BYTES) continue;
      meta = JSON.parse(await fs.readFile(stagingFile(assetId, relPath), 'utf8'));
      if (!meta?.root || typeof meta.root !== 'object' || Array.isArray(meta.root)) continue;
    } catch {
      continue; // not readable JSON — try the next candidate
    }
    const dir = path.posix.dirname(relPath);
    let references;
    try { references = [...collectReferencedFiles(meta.root)]; } catch { continue; }
    if (!references.length || references.some(file => !safeRelPath(file))) continue;
    // an empty tile is as good as missing
    const missing = references.filter(
      (rel) => !sizes.get(dir === '.' ? rel : `${dir}/${rel}`)
    );
    if (!missing.length) { chosen = { relPath, meta }; break; }
    if (!closest || missing.length < closest.missing.length) closest = { relPath, meta, missing };
  }

  if (!chosen) {
    if (!closest) return refuse(assetId, `${indexPaths[0]} isn't readable JSON — the export looks corrupt.`);
    return refuse(assetId,
      `This export is incomplete: ${closest.relPath} references ${closest.missing.length} file(s) that are ` +
      `missing or empty, starting with ${closest.missing.slice(0, 3).join(', ')}. Re-export it from Lixel Studio.`);
  }

  const { relPath: metaRelPath, meta } = chosen;
  // Lixel Studio can leave a file the index doesn't use empty (info/poses.json with no recorded
  // path): store the rest without it. Staging keeps it, so a retried finalize still matches the list.
  const skipped = relPaths.filter((rel) => !sizes.get(rel)).map((rel) => `${rel} (empty)`);
  relPaths = relPaths.filter((rel) => sizes.get(rel));
  return {
    relPaths,
    result: {
      assetId,
      bytes: relPaths.reduce((sum, rel) => sum + (sizes.get(rel) ?? 0), 0),
      fileCount: relPaths.length,
      meta: metaRelPath,
      splatCount: typeof meta.totalSplats === 'number' ? meta.totalSplats : null,
      bbox: meta.root?.boundingBox ?? null,
      skipped
    },
    // a floor plan from the export's own collision mesh; never fails the upload
    after: async () => ({ floorPlan: await buildFloorPlan(assetId, meta.name && meta.name !== 'XGrids Lcc2 Splats' ? meta.name : 'Floor plan').catch(() => null) })
  };
}

/* -------------------------------------------------------------------- */
/* Finalize jobs (2026-11-27). Copying a large scan to R2 can outlast a   */
/* proxy's timeout (Cloudflare ~100 s, ARR 120 s), so finalize answers    */
/* 202 at once and the copy runs here, under the upload's lock. The job's */
/* state is kept in the asset's record (asset-records/<id>.json). The    */
/* work itself lives only in this process: after a restart a record that */
/* still says "processing" reads as failed, and finalizing again redoes  */
/* it from staging (kept until the copy is done; same keys, so no        */
/* duplicate objects).                                                    */
/* -------------------------------------------------------------------- */

const jobs = new Map(); // asset id -> { hold } for each finalize this process is running now

/** What the studio is told about an upload's finalize. */
function jobView(assetId, record) {
  if (record.status === 'ready') return { assetId, status: 'ready', result: record.job?.result ?? { assetId } };
  if (jobs.has(assetId)) return { assetId, status: 'processing' };
  const job = record.job;
  if (!job) return { assetId, status: 'uploading' };
  if (job.state === 'validated') return { assetId, status: 'validated', result: job.result };
  if (job.state === 'processing') {
    return { assetId, status: 'failed', code: 503, retry: true, error: 'Processing stopped before it finished (the server restarted). Pick the same files again to finish it.' };
  }
  return { assetId, status: 'failed', code: job.code, retry: job.code >= 500, error: job.error };
}

/** Run one finalize in the background. `hold`: check only, store later (into a project). */
function startJob(assetId, kind, hold) {
  const running = { hold };
  jobs.set(assetId, running);
  const job = { state: 'processing', kind, hold, startedAt: new Date().toISOString() };
  const finished = (fields) => ({ job: { ...job, ...fields, finishedAt: new Date().toISOString() } });
  // outsideLocks: started inside the finalize request's lock, it must queue for its own, so it
  // holds the upload's lock for the whole copy (idle-upload removal and delete wait for it)
  return running.done = outsideLocks(() => withWriteLock(`upload:${assetId}`, async () => {
    try {
      const owner = JSON.parse(await fs.readFile(ownerFile(assetId), 'utf8'));
      const checked = await checkUpload(assetId, kind, owner);
      if (checked.error) return await updateAssetRecord(assetId, finished({ state: 'failed', code: checked.code, error: checked.error }));
      if (hold) return await updateAssetRecord(assetId, finished({ state: 'validated', result: checked.result }));
      const files = await copyStagedAsset(assetId, checked.relPaths);
      const result = { ...checked.result, ...(checked.after ? await checked.after() : {}) };
      // ready (readable, referenceable) only once every object is stored
      await completeAssetRecord(assetId, files, finished({ state: 'ready', result }));
      await fs.rm(path.join(STAGING_DIR, assetId), { recursive: true, force: true });
    } catch (error) {
      if (!error.status) console.error('[assets] finalize', assetId, error);
      await updateAssetRecord(assetId, finished({
        state: 'failed', code: error.status ?? 500,
        error: error.status ? error.message : 'Processing the upload failed. Pick the same files again to retry.'
      })).catch((e) => console.error('[assets] finalize record', assetId, e));
    } finally {
      jobs.delete(assetId);
      // staging gone (finished or refused): retire its ownership record, as withUpload does
      if (!(await exists(path.join(STAGING_DIR, assetId)))) await fs.rm(ownerFile(assetId), { force: true });
    }
  })).catch((e) => console.error('[assets] finalize lock', assetId, e));
}

/**
 * Answer a finalize. `?async=1` (today's studio): how it's going, then it polls GET. Without it, a
 * studio page from before 2026-12-01 (still open, or an older front end beside this API): wait for
 * the job and answer the result itself, as finalize used to. That page read a 202 "processing" as
 * the result: "NaN GB", then a space saved over an upload not yet stored ("ask its project owner").
 */
async function reply(req, res, assetId, status = 200) {
  if (req.query.async === '1') return res.status(status).json(status === 202 ? { assetId, status: 'processing' } : jobView(assetId, await assetRecord(assetId)));
  await jobs.get(assetId)?.done;
  const view = jobView(assetId, await assetRecord(assetId));
  if (view.status === 'failed') return res.status(view.code ?? 500).json({ error: view.error });
  res.json(view.result ?? { assetId });
}

// How an upload's finalize is going: processing, validated (held), ready (with its result) or failed.
assetsRouter.get('/:assetId/finalize', requireEditorSession, async (req, res, next) => {
  try {
    const record = await assetRecord(req.params.assetId);
    if (!record || record.ownerId !== (req.session.sub ?? null)) return res.status(404).json({ error: 'This upload is no longer available. Start the upload again.' });
    res.json(jobView(req.params.assetId, record));
  } catch (err) {
    next(err);
  }
});

/**
 * The storage folder a finalize's `{ property }` asks for: the project's own, never a new one.
 * null when none is asked (or `hold`); false after answering a refusal. Only an upload with no
 * folder yet, that never began storing elsewhere, can be given one.
 */
async function projectFolderFor(req, res, record) {
  if (req.body?.property == null || req.body?.hold === true) return null;
  const project = await getProperty(req.body.property);
  if (!project || !propertyIsVisible(project, req.session)) { res.status(404).json({ error: 'Project not found.' }); return false; }
  const storagePrefix = await ensureStoragePrefix(project.id);
  if (record.storagePrefix === storagePrefix) return storagePrefix;
  if (record.storagePrefix) { res.status(409).json({ error: 'This upload belongs to another project. Upload the files again for this one.' }); return false; }
  // A job that stored (or began storing) under the legacy folder can't move.
  if (record.job && !record.job.hold) { res.status(409).json({ error: 'This upload was stored without a project. Upload the files again for this one.' }); return false; }
  if (jobs.has(record.assetId)) { res.status(409).json({ error: 'This upload is still being checked. Try again in a moment.' }); return false; }
  return storagePrefix;
}

/** Finalize while its job runs: the same job (202), answered without waiting for its lock. */
async function finalizeBusy(req, res, next) {
  try {
    const running = jobs.get(req.params.assetId);
    if (!running) { req.finalizing = true; return next(); }
    const record = await assetRecord(req.params.assetId);
    if (!record || record.ownerId !== (req.session.sub ?? null)) return res.status(404).json({ error: 'This upload is no longer available. Start the upload again.' });
    // A store asked for while it is still only being checked: its answer would be "checked", not "stored".
    if (running.hold && req.body?.hold !== true) return res.status(409).json({ error: 'This upload is still being checked. Try again in a moment.' });
    if ((await projectFolderFor(req, res, record)) === false) return;
    await reply(req, res, req.params.assetId, 202);
  } catch (err) {
    next(err);
  }
}

/** Finalize again after it finished: the same answer, not an error (a retried request, a second tab). */
const finishedAlready = async (req, res, next) => {
  try {
    const record = await assetRecord(req.params.assetId);
    if (record?.status === 'ready' && record.ownerId === (req.session.sub ?? null)) return await reply(req, res, req.params.assetId);
    next();
  } catch (err) {
    next(err);
  }
};

/**
 * Finish an upload: check every file arrived, then store it in the background (202; poll GET).
 * Body: `{ hold: true }` checks it without storing (the New project dialog, before the project
 * exists); `{ property }` files it in that project's storage folder, if it has none yet.
 * ?kind= audio | video360 | image360; anything else is a scan or a model.
 */
assetsRouter.post('/:assetId/finalize', requireEditorSession, assetGuard, finishedAlready, finalizeBusy, withUpload(async (req, res, next) => {
  const { assetId } = req.params;
  try {
    const kind = ['audio', 'video360', 'image360'].includes(req.query.kind) ? req.query.kind : 'scan';
    const hold = req.body?.hold === true;
    let record = await assetRecord(assetId);
    if (!record) return res.status(404).json({ error: 'This upload is no longer available. Start the upload again.' });
    // a job started just before this request got the lock
    if (jobs.has(assetId)) return finalizeBusy(req, res, next);
    const project = await projectFolderFor(req, res, record);
    if (project === false) return;
    if (project && record.storagePrefix !== project) record = await updateAssetRecord(assetId, { storagePrefix: project });
    if (hold && record.job?.state === 'validated') return await reply(req, res, assetId);

    await recoverExtraction(assetId, req.uploadOwner);
    await verifyUpload(path.join(STAGING_DIR, assetId), req.uploadOwner.files);
    await updateAssetRecord(assetId, { job: { state: 'processing', kind, hold, startedAt: new Date().toISOString() } });
    startJob(assetId, kind, hold); // waits for this request's lock, then runs
    // not awaited: the job needs this request's lock, which frees when this handler returns
    reply(req, res, assetId, 202).catch(next);
  } catch (err) {
    next(err);
  }
}));

/* -------------------------------------------------------------------- */
/* Read — publication/session scoped, range-capable (SDK tile 206s)     */
/* -------------------------------------------------------------------- */

/** Stream a stored file to the response. With the cloud driver a read can
 *  fail half way; pipeline ends the response instead of leaving it hanging. */
const send = (src, res) => pipeline(src, res, (err) => {
  if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.warn('[assets] read:', err.message);
});

// Serve authorized files with ranges; revalidate public access after unpublish.
assetsRouter.get('/:assetId/*', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Origin').vary('Cookie').vary('Accept-Encoding');
    const relPath = cleanAssetPath(req.params[0]);
    if (!relPath) return res.status(400).json({ error: 'Invalid asset path.' });

    let access = await readAssetAccess(null, req.params.assetId, relPath);
    if (!access.allowed) {
      const claims = readSession(req);
      const session = claims && !(await staleReason(claims)) ? await freshSession(claims) : null;
      if (session) access = await readAssetAccess(session, req.params.assetId, relPath);
    }
    if (!access.allowed) return res.status(404).json({ error: 'Asset not found.' });

    const { bytes, contentType } = await storage.stat(req.params.assetId, relPath);
    const range = req.headers.range;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);
    // Opened on its own, a file stays a file: an uploaded SVG with a script in
    // it can't run on this origin. <img>, <video> and fetch() are unaffected.
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    // File bytes may be stable, but publication and membership can change.
    // Public caches must revalidate; authenticated private bytes are not stored.
    res.setHeader('Cache-Control', access.public ? 'public, no-cache' : 'private, no-store');

    // A whole-file read of a model: send the gzipped copy finalizeGlb made.
    // Byte ranges (the LCC SDK's tiles) always get the raw file.
    if (!range && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '') && relPath.toLowerCase().endsWith('.glb')) {
      const gz = await storage.stat(req.params.assetId, `${relPath}.gz`).catch(() => null);
      if (gz) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', gz.bytes);
        return send(storage.get(req.params.assetId, `${relPath}.gz`), res);
      }
    }

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      const suffix = match && !match[1] && !!match[2];
      const start = suffix ? Math.max(0, bytes - Number(match[2])) : Number(match?.[1] || 0);
      const end = suffix || !match?.[2] ? bytes - 1 : Math.min(Number(match[2]), bytes - 1);
      if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= bytes) {
        res.setHeader('Content-Range', `bytes */${bytes}`);
        return res.status(416).end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${bytes}`);
      res.setHeader('Content-Length', end - start + 1);
      send(storage.get(req.params.assetId, relPath, { range: { start, end } }), res);
    } else {
      res.setHeader('Content-Length', bytes);
      send(storage.get(req.params.assetId, relPath), res);
    }
  } catch (err) {
    if (err.code === 'ENOENT') return res.status(404).json({ error: 'Asset not found.' });
    next(err);
  }
});

// Studio-only provenance and source-file checksums; never exposes ownership IDs.
assetsRouter.get('/:assetId', requireEditorSession, assetGuard, async (req, res, next) => {
  try {
    const record = await assetRecord(req.params.assetId);
    if (!record && !(await storage.exists(req.params.assetId))) return res.status(404).json({ error: 'Asset not found.' });
    const { ownerId: _owner, ...metadata } = record ?? { assetId: req.params.assetId, status: 'ready', legacy: true, files: null };
    res.set('Cache-Control', 'private, no-store').json(metadata);
  } catch (error) { next(error); }
});

/** (Re)build a space's floor plan, e.g. for a scan uploaded before plans existed. */
assetsRouter.post('/:assetId/floorplan', requireEditorSession, assetGuard, async (req, res, next) => {
  try {
    const plan = await buildFloorPlan(req.params.assetId, String(req.query.title || 'Floor plan').slice(0, 80));
    if (!plan) return res.status(422).json({ error: 'This space has no collision mesh to draw a plan from. Upload the full Lixel Studio export.' });
    await recordAsset(req, req.params.assetId, 'redrew the floor plan', `${plan.size[0]} × ${plan.size[1]} m`);
    res.json(plan);
  } catch (err) {
    next(err);
  }
});

/** The author's marks for a drawn plan: rooms traced corner by corner and
 *  doors and windows marked side to side in the studio's 3D view, in the
 *  scan's own frame ({ rooms: [{ corners: [[x, y, z], …] }], openings:
 *  [{ kind: 'door' | 'window', a, b }] }, floorplan.js cleanMarks). The
 *  whole set each time; the next redraw follows them. */
assetsRouter.put('/:assetId/floorplan/marks', requireEditorSession, assetGuard, async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Send { rooms: [...], openings: [...] }.' });
    }
    const marks = await saveMarks(req.params.assetId, req.body);
    if (!marks) return res.status(404).json({ error: 'This space has no plan drawn from its scan yet.' });
    res.json(marks);
  } catch (err) {
    next(err);
  }
});

/** Name the rooms of a drawn plan: { names: { r1: 'Lobby', r2: '' } }. An
 *  empty name puts a room back to its number. Names survive a redraw. */
assetsRouter.patch('/:assetId/floorplan/rooms', requireEditorSession, assetGuard, async (req, res, next) => {
  try {
    const names = req.body?.names;
    if (!names || typeof names !== 'object' || Array.isArray(names)
      || !Object.entries(names).every(([id, n]) => /^r\d{1,3}$/.test(id) && typeof n === 'string' && n.length <= 200)) {
      return res.status(400).json({ error: 'Send { names: { r1: "Lobby" } }: room ids and names.' });
    }
    const rooms = await renameRooms(req.params.assetId, names);
    if (!rooms) return res.status(404).json({ error: 'This space has no plan drawn from its scan yet.' });
    await recordAsset(req, req.params.assetId, 'named the rooms on the floor plan', rooms.map((r) => r.name).join(', ').slice(0, 120));
    res.json({ rooms });
  } catch (err) {
    next(err);
  }
});

/* -------------------------------------------------------------------- */
/* Your own floor plan — an architect's drawing, a fire plan — beside     */
/* the one drawn from the scan. One per space; a new one replaces it.     */
/* PNG, JPEG or WebP by their first bytes. Not SVG: it can carry script   */
/* and is served from this origin. Not PDF: an <img> can't show it.       */
/* -------------------------------------------------------------------- */

const PLAN_MAX = 15 * 1024 * 1024;
const PLAN_KINDS = [
  ['png', (b) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a],
  ['jpg', (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['webp', (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP']
];
/** 'png' | 'jpg' | 'webp' from an image's first bytes, or undefined. */
export const imageKind = (buf) => PLAN_KINDS.find(([, is]) => is(buf))?.[0];

/** [width, height] as the image shows (a phone photo's EXIF turn applied),
 *  read from its header, or null. `kind` is imageKind's answer. */
export function imageSize(b, kind) {
  try {
    if (kind === 'png') return b.toString('latin1', 12, 16) === 'IHDR' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
    if (kind === 'webp') {
      const f = b.toString('latin1', 12, 16);
      if (f === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
      if (f === 'VP8L') return [1 + (((b[22] & 0x3f) << 8) | b[21]), 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6))];
      if (f === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
      return null;
    }
    let turned = false;
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff || b[i + 1] === 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xe1 && b.toString('latin1', i + 4, i + 10) === 'Exif\0\0') turned = exifTurned(b, i + 10);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        const w = b.readUInt16BE(i + 7), h = b.readUInt16BE(i + 5);
        return turned ? [h, w] : [w, h];
      }
      i += 2 + b.readUInt16BE(i + 2);
    }
  } catch { /* a truncated header */ }
  return null;
}

/** True when the EXIF orientation (tag 0x0112) turns the photo a quarter (5–8). */
function exifTurned(b, tiff) {
  const le = b.toString('latin1', tiff, tiff + 2) === 'II';
  const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const ifd = tiff + (le ? b.readUInt32LE(tiff + 4) : b.readUInt32BE(tiff + 4));
  for (let k = 0, n = u16(ifd); k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (u16(e) === 0x0112) return u16(e + 8) >= 5;
  }
  return false;
}

const clearUploadedPlan = (assetId) =>
  Promise.all(PLAN_KINDS.map(([ext]) => storage.remove(assetId, `floorplan/uploaded.${ext}`)));

assetsRouter.put(
  '/:assetId/floorplan/upload',
  requireEditorSession,
  assetGuard,
  express.raw({ type: () => true, limit: PLAN_MAX }),
  async (req, res, next) => {
    try {
      if (!(await storage.exists(req.params.assetId))) return res.status(404).json({ error: 'Asset not found.' });
      const body = req.body;
      if (!Buffer.isBuffer(body) || !body.length) return res.status(400).json({ error: 'Choose an image of the floor plan to upload.' });
      const kind = imageKind(body);
      if (!kind) return res.status(415).json({ error: 'Use a PNG, JPEG or WebP image. For a PDF, export the page as a PNG first.' });
      await clearUploadedPlan(req.params.assetId);
      const rel = `floorplan/uploaded.${kind}`;
      await storage.put(req.params.assetId, rel, Readable.from([body]));
      await recordAsset(req, req.params.assetId, 'uploaded a floor plan');
      res.status(201).json({ path: rel, bytes: body.length });
    } catch (err) {
      next(err);
    }
  },
  // only reached when express.raw refuses the body
  (err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That image is over 15 MB. Export it smaller and try again.' });
    next(err);
  }
);

// Remove the floor plan image someone uploaded; the one drawn from the scan stays.
assetsRouter.delete('/:assetId/floorplan/upload', requireEditorSession, assetGuard, async (req, res, next) => {
  try {
    await clearUploadedPlan(req.params.assetId);
    await recordAsset(req, req.params.assetId, 'removed the uploaded floor plan');
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// Delete an asset and all its files.
assetsRouter.delete('/:assetId', requireEditorSession, assetGuard, (req, res, next) => withWriteLock('documents', () => withWriteLock(`upload:${req.params.assetId}`, async () => {
  try {
    // Recheck after acquiring the same lock used by saves and publication.
    if (!(await mayManageAsset(req.access, req.params.assetId))) return res.status(403).json({ error: 'This asset is not available to your account.' });
    await assertAssetUnreferenced(req.params.assetId);
    if ((await assetRecord(req.params.assetId))?.status === 'staging') return res.status(409).json({ error: 'This upload has not finished.' });
    await recordAsset(req, req.params.assetId, 'deleted a model', req.params.assetId);
    await storage.remove(req.params.assetId);
    await removeAssetRecord(req.params.assetId);
    assetsChanged();
    res.status(204).end();
  } catch (err) {
    next(err);
  }
})).catch(next));
