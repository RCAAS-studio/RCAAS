/** Spaces (scene documents): the studio’s list, load and save, publishing with numbered snapshots, version history, and the public reads of published spaces and their pictures. */
import express, { Router } from 'express';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  listScenes, getScene, saveScene, publishChecks, readiness, publishScene, unpublishScene,
  getPublishedScene, revertToPublished, listPublished, getProperty, setSceneProperty, listVersions, restoreVersion, deleteScene, addressOf, renameSceneTitle, ensureStoragePrefix
} from '../store.js';
import { requireEditorSession } from '../middleware/auth.js';
import { sceneGuard, optionalSession, visibleScenes, mayWorkOnScene } from '../access.js';
import { withWriteLock } from '../writeQueue.js';
import { checkDraftRevision, draftRevision, sceneDraft } from '../draftRevision.js';
import { record, recordScene } from '../activity.js';
import * as storage from '../storage.js';
import { assertAssetReferences } from '../assetAccess.js';
import { assetRecord, createAssetRecord, completeAssetRecord } from '../assetCatalog.js';
import { imageKind, imageSize } from './assets.js';
import { rateLimiter } from '../rateLimit.js';

export const scenesRouter = Router();
export const galleryRouter = Router();

const wrap = (fn) => (req, res, next) => {
  if (['GET', 'HEAD'].includes(req.method)) return Promise.resolve().then(() => fn(req, res)).catch(next);
  return withWriteLock('documents', async () => {
    if (req.session && req.params.id) {
      const into = req.body && 'propertyId' in req.body ? req.body.propertyId : undefined;
      if (!(await mayWorkOnScene(req.access ?? req.session, req.params.id, into))) return res.status(403).json({ error: 'You do not have access to this space.' });
      const existing = await getScene(req.params.id);
      if (existing && req.get('If-None-Match') === '*') return res.status(409).json({ error: 'This space already exists. Choose a different name.' });
      checkDraftRevision(req.get('X-Expected-Revision'), existing ? sceneDraft(existing) : null);
      if (req.method === 'PUT') await assertAssetReferences(req.access ?? req.session, req.body);
      else if (req.path.endsWith('/publish') && existing) await assertAssetReferences(req.access ?? req.session, existing);
    }
    return fn(req, res);
  }).catch(next);
};
const notFound = (res, id) => res.status(404).json({ error: `Scene "${id}" not found.` });

// Public: every published space, for the gallery page.
// ?property=<id>: just that project's (its hub page, /t/<id>).
galleryRouter.get('/', wrap(async (req, res) => {
  const all = await listPublished();
  const want = typeof req.query.property === 'string' ? req.query.property : null;
  // one project's page also learns which spaces' scans aren't on the server yet (a few checks)
  res.json(want ? await Promise.all(all.filter((g) => g.propertyId === want).map(withPending)) : all.map(publicItem));
}));

/** A list entry without the scan's file path (the tour reads it from the published doc). */
const publicItem = ({ scanFile, ...g }) => g;
/** `pending`: published, but its scan isn't on this server (not uploaded or not copied yet),
 *  so pages show it as coming soon instead of a tour that won't load (2026-12-08). */
async function withPending(g) {
  if (!g.scan || !g.scanFile || String(g.scan).startsWith('local:')) return { ...publicItem(g), pending: false };
  try { await storage.stat(g.scan, g.scanFile); return { ...publicItem(g), pending: false }; }
  catch { return { ...publicItem(g), pending: true }; }
}

// Public: the gallery by project (2026-12-08): each project with at least one published
// space, its name, line, status and a cover, and its spaces in the order they were published.
// A published space outside any project is listed on its own (`single: true`, its id the space's;
// 2026-12-09, the owner: "if the proper project is not established then only show as space").
// Night versions and archived projects are left out. A scan already shown by another project's
// earlier space isn't shown again under a second name (the sample Chyasal House reuses Office Chyasal's scan).
// ponytail: reads every published snapshot per request; cache it if the gallery grows past ~100 spaces.
galleryRouter.get('/projects', wrap(async (req, res) => {
  const all = (await listPublished()).reverse(); // oldest first
  const shown = new Map(); // scan -> project (or lone space) that showed it first
  const byProject = new Map();
  const loose = [];
  for (const g of all) {
    if (all.some((d) => d.night === g.id)) continue; // a night version, reached from its day space
    const owner = g.propertyId || `space:${g.id}`;
    if (g.scan && shown.has(g.scan) && shown.get(g.scan) !== owner) continue;
    if (g.scan) shown.set(g.scan, owner);
    if (!g.propertyId) { loose.push(g); continue; }
    if (!byProject.has(g.propertyId)) byProject.set(g.propertyId, []);
    byProject.get(g.propertyId).push(g);
  }
  const out = [];
  for (const g of loose) {
    const sp = await withPending(g);
    out.push({
      id: sp.id, single: true, title: sp.title, line: sp.tagline || null, kind: null, status: null,
      cover: sp.pending ? null : sp.thumb ?? null, formats: { [sp.format]: 1 }, updatedAt: sp.publishedAt ?? '',
      spaces: [{ id: sp.id, title: sp.title, thumb: sp.thumb ?? null, format: sp.format, pending: sp.pending }]
    });
  }
  for (const [id, listed] of byProject) {
    const p = await getProperty(id);
    if (!p || p.status === 'archived') continue;
    const spaces = await Promise.all(listed.map(withPending));
    const formats = {};
    for (const sp of spaces) formats[sp.format] = (formats[sp.format] ?? 0) + 1;
    out.push({
      id,
      address: addressOf(p),
      title: p.theme?.brand || p.title,
      line: p.info?.tagline || spaces.find((sp) => sp.tagline)?.tagline || null,
      kind: p.kind ?? null,
      status: p.status ?? 'in-progress',
      ...projectCover(p, spaces),
      formats,
      updatedAt: spaces.reduce((a, sp) => (sp.publishedAt > a ? sp.publishedAt : a), ''),
      spaces: spaces.map(({ id: sid, title, thumb, format, pending }) => ({ id: sid, title, thumb, format, pending }))
    });
  }
  res.json(out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)));
}));

/** A listed project's cover and where to centre it (2026-12-18): its uploaded cover, once a space
 *  visitors can open exists (the same rule makes the picture public, assetAccess.js); else the
 *  space it names, if open; else, as before, the first open space with a picture. Never a
 *  picture of a space still coming. */
function projectCover(p, spaces) {
  const open = spaces.filter((sp) => !sp.pending);
  const pos = p.cover ? `${Math.round((p.cover.x ?? 0.5) * 100)}% ${Math.round((p.cover.y ?? 0.5) * 100)}%` : null;
  if (p.cover?.image && open.length) return { cover: p.cover.image, coverPos: pos };
  const named = p.cover?.space && open.find((sp) => sp.id === p.cover.space && sp.thumb);
  if (named) return { cover: named.thumb, coverPos: pos };
  return { cover: open.find((sp) => sp.thumb)?.thumb ?? null, coverPos: null };
}

// Public: a published space's picture (its first view's thumbnail, kept as a
// data URL in the doc) as a real image, for the gallery and link previews.
galleryRouter.get('/:id/thumb.jpg', wrap(async (req, res) => {
  const snap = await getPublishedScene(req.params.id);
  sendDataImage(res, spacePicture(snap));
}));

/** A space's picture (2026-12-18): the one chosen for it (`thumb`), else its first camera
 *  track's, else none. Docs from before have no `thumb`. */
export const spacePicture = (doc) => (typeof doc?.thumb === 'string' && doc.thumb) || doc?.tracks?.find((t) => t.thumb)?.thumb || null;

/** A view thumbnail, which the doc keeps as a data URL, sent as the image it is. */
function sendDataImage(res, dataUrl) {
  if (/^\/api\/assets\/ast_preview_[a-f0-9]{40}\/preview\.(?:jpg|png|webp)$/.test(dataUrl ?? '')) {
    return res.set('Cache-Control', 'public, no-cache').redirect(dataUrl);
  }
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(dataUrl ?? '');
  if (!m) return res.status(404).end();
  res.type(m[1]).set('Cache-Control', 'public, no-cache').send(Buffer.from(m[2], 'base64'));
}

// Public: what visitors see. Never the draft (§7.5, constraint 6). Its view
// thumbnails go as links (below), not the data URLs the doc keeps: ten of
// them are ~700 KB the tour would fetch before its first frame.
scenesRouter.get('/:id/published', wrap(async (req, res) => {
  const doc = await getPublishedScene(req.params.id);
  if (!doc) return res.status(404).json({ error: 'This space is not published.' });
  const link = (t) => `/api/scenes/${encodeURIComponent(doc.id)}/published/thumbs/${encodeURIComponent(t.id)}.jpg?v=${doc.publishedVersion}`;
  // visitors get the space, not which studio account owns it
  const { ownerId, ...pub } = doc;
  res.json({ ...pub, tracks: (pub.tracks ?? []).map((t) => (t.thumb?.startsWith?.('data:') ? { ...t, thumb: link(t) } : t)) });
}));

// A published camera track's thumbnail, as a JPEG.
scenesRouter.get('/:id/published/thumbs/:track.jpg', wrap(async (req, res) => {
  const doc = await getPublishedScene(req.params.id);
  sendDataImage(res, doc?.tracks?.find((t) => t.id === req.params.track)?.thumb);
}));

/** Is the space's scan on this server's storage at all? A checkout or server
 *  without the uploaded files (they're never in git) serves a tour that
 *  shows its start screen and never any 3D. A warning, not a block. */
async function missingFiles(doc) {
  const high = doc.splat?.variants?.high;
  if (!high?.assetId || !high.meta || String(high.assetId).startsWith('local:')) return [];
  try {
    await storage.stat(high.assetId, high.meta);
    return [];
  } catch {
    return [`This space’s scan files aren’t on this server (${high.assetId}). Visitors will get the start screen but no 3D. Upload the model again, or copy that folder from the computer it was uploaded on.`];
  }
}

/** Portals visitors won't see (2026-11-03): the tour hides one whose space is unset, deleted,
 *  unpublished or in another project, so the studio says which and why. */
async function deadPortals(doc) {
  const out = [];
  for (const h of doc.hotspots ?? []) {
    if (h.type !== 'portal') continue;
    const name = `“${h.label || 'A portal'}”`, to = h.payload?.sceneId;
    if (!to) { out.push(`${name} has no space to go to, so visitors won’t see it. Pick one, or remove it.`); continue; }
    // Nothing about the target is echoed (its title, or whether it exists in someone else's project):
    // deleted and another project read the same, and an unfiled space only says it can't be opened.
    const target = await getScene(to);
    const mine = !!target && !!doc.propertyId && target.propertyId === doc.propertyId;
    const live = !!target && (target.propertyId ?? null) === (doc.propertyId ?? null) && !!(await getPublishedScene(to));
    if (live) continue;
    out.push(mine
      ? `${name} leads to a space in this project that isn’t published, so visitors won’t see it until it is.`
      : `${name} leads to a space visitors can’t open (deleted, not published or not in this project), so they won’t see it. Pick another, or remove it.`);
  }
  return out;
}

// Studio: publish state, what would block or warn, and the ready checklist, without publishing.
scenesRouter.get('/:id/publish', requireEditorSession, sceneGuard, wrap(async (req, res) => {
  const draft = await getScene(req.params.id);
  if (!draft) return notFound(res, req.params.id);
  const checks = publishChecks(draft);
  const missing = await missingFiles(draft);
  res.json({
    status: draft.status ?? 'draft',
    publishedVersion: draft.publishedVersion ?? null,
    publishedAt: draft.publishedAt ?? null,
    ...checks,
    warnings: [...missing, ...checks.warnings, ...await deadPortals(draft)],
    ready: [
      { key: 'files', label: 'Its scan on this server', done: !!draft.splat?.variants?.high?.assetId && !missing.length },
      ...readiness(draft)
    ]
  });
}));

// Publish: run the checks, write snapshot n, and return warnings (missing scan files among them).
scenesRouter.post('/:id/publish', requireEditorSession, sceneGuard, wrap(async (req, res) => {
  const result = await publishScene(req.params.id);
  if (!result) return notFound(res, req.params.id);
  const saved = await getScene(req.params.id);
  result.warnings = [...await missingFiles(saved), ...(result.warnings ?? []), ...await deadPortals(saved)];
  if (result.published) await recordScene(req, req.params.id, 'published', `version ${result.version}`);
  res.status(result.published ? 200 : 422).json(result);
}));

// Take the space offline; its snapshots stay as history.
scenesRouter.post('/:id/unpublish', requireEditorSession, sceneGuard, wrap(async (req, res) => {
  const result = await unpublishScene(req.params.id);
  if (!result) return notFound(res, req.params.id);
  await recordScene(req, req.params.id, 'unpublished');
  res.json(result);
}));

// Throw away draft changes: copy the published version back into the draft.
scenesRouter.post('/:id/revert', requireEditorSession, sceneGuard, wrap(async (req, res) => {
  const doc = await revertToPublished(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Nothing to revert to — this space is not published.' });
  await recordScene(req, req.params.id, 'reverted to the published version');
  res.json(doc);
}));

// Studio: every published version, newest first.
scenesRouter.get('/:id/versions', requireEditorSession, sceneGuard, wrap(async (req, res) => {
  res.json(await listVersions(req.params.id));
}));

// Studio: bring back published version N as the draft; with `publish: true`,
// put it live at once (as a new version, so the history keeps every step).
scenesRouter.post('/:id/restore', requireEditorSession, sceneGuard, wrap(async (req, res) => {
  const version = Number(req.body?.version);
  const doc = await restoreVersion(req.params.id, version);
  if (!doc) return res.status(404).json({ error: `There is no published version ${req.body?.version ?? ''} of this space.` });
  await recordScene(req, req.params.id, 'restored an earlier version', `version ${version}`);
  if (req.body?.publish !== true) return res.json({ doc });
  const result = await publishScene(req.params.id);
  if (result?.published) await recordScene(req, req.params.id, 'published', `version ${result.version}, restored from ${version}`);
  res.status(result?.published ? 200 : 422).json({ doc, publish: result });
}));

// Studio: move a space into a property, or out of all of them with null.
scenesRouter.post('/:id/property', requireEditorSession, sceneGuard, wrap(async (req, res) => {
  const propertyId = req.body?.propertyId ?? null;
  if (propertyId !== null && typeof propertyId !== 'string') {
    return res.status(400).json({ error: 'propertyId must be a property id or null.' });
  }
  const before = await getScene(req.params.id).catch(() => null);
  const result = await setSceneProperty(req.params.id, propertyId, req.access?.sub ?? null);
  if (!result) return notFound(res, req.params.id);
  const title = before?.title || req.params.id;
  if ((before?.propertyId ?? null) !== propertyId) {
    if (before?.propertyId) await record(req, before.propertyId, 'moved a space out', title);
    await record(req, propertyId, 'moved a space in', title);
  }
  res.json(result);
}));

// Delete one space (draft and published versions; its tour goes offline). The project
// and its other spaces stay; the scan file stays for the Storage panel.
scenesRouter.delete('/:id', requireEditorSession, sceneGuard, wrap(async (req, res) => {
  const gone = await deleteScene(req.params.id);
  if (!gone) return notFound(res, req.params.id);
  await record(req, gone.propertyId, 'deleted a space', gone.title);
  res.json(gone);
}));

// Rename one space from the project home: its draft's name only (renameSceneTitle).
scenesRouter.patch('/:id', requireEditorSession, sceneGuard, wrap(async (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 80) : '';
  if (!title) return res.status(400).json({ error: 'Give the space a name.' });
  const renamed = await renameSceneTitle(req.params.id, title);
  if (!renamed) return notFound(res, req.params.id);
  if (renamed.was !== title) await record(req, renamed.propertyId, 'renamed a space', title, `was “${renamed.was}”`);
  res.json(renamed);
}));

// The studio's space list: only the spaces your projects allow. (Visitors
// never needed it: the tour and gallery read published copies. It was public
// until 2026-09-27, which listed everyone's drafts to anyone.)
scenesRouter.get('/', requireEditorSession, async (req, res, next) => {
  try {
    const session = await optionalSession(req);
    if (!session) return res.status(401).json({ error: 'Your account no longer exists.' });
    res.json(await visibleScenes(session, await listScenes()));
  } catch (err) {
    next(err);
  }
});

// Full draft document — splat pointer, spawn, hotspots, tracks, theme. The
// studio's, so only for those who may work on the space (visitors: /published).
scenesRouter.get('/:id', requireEditorSession, sceneGuard, async (req, res, next) => {
  try {
    const scene = await getScene(req.params.id);
    if (!scene) return res.status(404).json({ error: `Scene "${req.params.id}" not found.` });
    res.set('X-Draft-Revision', draftRevision(sceneDraft(scene))).json(scene);
  } catch (err) {
    next(err);
  }
});

/** A space's save carries its views' pictures (data URLs, up to ~300 KB each before 2026-12-03),
 *  so it gets more room than the 2 MB every other body gets (index.js). Read only once signed in.
 *  Under IIS's default 30,000,000-byte request filter and Cloudflare's 100 MB. */
export const SCENE_JSON_MAX = '16mb';
const previewRate = rateLimiter(600);
const previewBody = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '512kb' });
scenesRouter.post('/:id/track-preview', requireEditorSession, (req, res, next) => previewBody(req, res, (error) => {
  if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'A preview can be up to 512 KB.' });
  next(error);
}), sceneGuard,
  async (req, res, next) => {
    try {
      if (previewRate(req.access.sub ?? req.ip)) return res.status(429).json({ error: 'Too many preview uploads. Try again in a few minutes.' });
      const scene = await getScene(req.params.id);
      if (!scene) return notFound(res, req.params.id);
      const stored = await storeImageAsset(req.body, { owner: req.access.sub, propertyId: scene.propertyId ?? null, kind: 'preview' });
      if (!stored) return res.status(400).json({ error: 'Choose a JPEG, PNG or WebP preview up to 4096 pixels per side.' });
      res.json({ thumb: stored });
    } catch (error) {
      next(error);
    }
  });

/** Track previews, space pictures and project covers (2026-12-18): one JPEG, PNG or WebP
 *  (by its bytes) up to 4096 px a side, stored once per uploader, project and content as
 *  `ast_<kind>_<hash>/<kind>.<ext>` under the project's storage folder (local disk or R2).
 *  Never served publicly until a published space or a live project cover points at it
 *  (assetAccess.js). Resolves the asset path, or null for a body that isn't such an image. */
export async function storeImageAsset(body, { owner, propertyId, kind, minWidth = 1 }) {
  const type = Buffer.isBuffer(body) && imageKind(body);
  const size = type && imageSize(body, type);
  if (!size || size.some((n) => n < 1 || n > 4096) || size[0] < minWidth) return null;
  const prefix = propertyId ? await ensureStoragePrefix(propertyId) : null;
  const sha256 = createHash('sha256').update(body).digest('hex');
  const id = `ast_${kind}_` + createHash('sha256')
    .update(JSON.stringify([owner, propertyId, sha256])).digest('hex').slice(0, 40);
  const file = `${kind}.${type}`;
  await withWriteLock(`upload:${id}`, async () => {
    const record = await assetRecord(id);
    if (record?.status === 'ready') return;
    if (!record) await createAssetRecord(id, owner, prefix);
    await storage.put(id, file, Readable.from(body));
    await completeAssetRecord(id, { [file]: { bytes: body.length, sha256 } });
  });
  return `/api/assets/${id}/${file}`;
}
/** A stored track preview or space picture's path, as storeImageAsset gives it. */
export const PREVIEW_PATH = /^\/api\/assets\/ast_preview_[a-f0-9]{40}\/preview\.(?:jpg|png|webp)$/;
const sceneJson = express.json({ limit: SCENE_JSON_MAX });
const sceneBody = (req, res, next) => sceneJson(req, res, (err) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: `This space is over ${SCENE_JSON_MAX.replace('mb', ' MB')} to save, almost always from its views' pictures. Delete some camera tracks, or retake their pictures (they are smaller now), then save again.` });
  }
  next(err);
});

// Editor save. Session-auth only for now — add embed-token write scoping if
// the editor ever needs to save from an embedded context (it doesn't today).
scenesRouter.put('/:id', requireEditorSession, sceneBody, sceneGuard, wrap(async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Request body must be a scene JSON document.' });
    }
    // The space's picture is a stored image, never an inline one (2026-12-18): the studio
    // uploads it first (POST …/track-preview), as it does camera track pictures.
    if (req.body.thumb != null && !(typeof req.body.thumb === 'string' && PREVIEW_PATH.test(req.body.thumb))) {
      return res.status(400).json({ error: 'The space picture must be uploaded from the studio. Choose it again, then save.' });
    }
    const existed = !!(await getScene(req.params.id));
    const saved = await saveScene(req.params.id, req.body, { creator: req.access?.sub ?? null });
    await record(req, saved.propertyId ?? null, existed ? 'saved changes' : 'added a space', saved.title || saved.id);
    res.set('X-Draft-Revision', draftRevision(sceneDraft(await getScene(req.params.id)))).json(saved);
}));
