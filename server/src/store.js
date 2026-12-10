import { serialized } from './writeQueue.js';
/**
 * File-backed scene/project store used by the Express API. PostgreSQL, when
 * configured, currently stores accounts only; project and scene documents
 * remain under DATA_DIR. Changing that boundary requires a migration.
 *
 * One JSON file per scene under data/scenes/<id>.json, each already shaped to
 * the CLAUDE.md scene schema (splat + spawn + camera + waypoints + hotspots +
 * tracks + theme + neighbours). Assets use the separate local/S3 driver and
 * authorized asset routes; enabling S3 does not make document storage stateless.
 */
import { promises as fs } from 'fs';
import path from 'path';
import { migrateScene, CURRENT_VERSION } from './migrate.js';
import { DATA_DIR, writeFileWhole } from './dataDir.js';
import { phoneOf } from './notify.js';
import { assetsChanged } from './assetChanges.js';
import { allAssetRecords } from './assetCatalog.js';

const SCENES_DIR = path.join(DATA_DIR, 'scenes');
const PROPERTIES_DIR = path.join(DATA_DIR, 'properties');

const badRequest = (msg) => Object.assign(new Error(msg), { status: 400 });

/** A fresh DATA_DIR has no scenes/ yet: read it as empty, create it on write. */
async function sceneFiles() {
  try {
    return await fs.readdir(SCENES_DIR);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function sceneFile(id, version) {
  // No path traversal via the id — it becomes a filename.
  if (!/^[a-z0-9-]+$/i.test(id)) throw Object.assign(new Error('invalid scene id'), { status: 400 });
  if (version !== undefined && !Number.isInteger(version)) throw Object.assign(new Error('invalid version'), { status: 400 });
  return path.join(SCENES_DIR, version === undefined ? `${id}.json` : `${id}@${version}.json`);
}

// Drafts only — `<id>@<n>.json` files are published snapshots (§7.5).
const isDraftFile = (f) => f.endsWith('.json') && !f.includes('@');

export async function listScenes() {
  const files = await sceneFiles();
  const scenes = await Promise.all(
    files
      .filter(isDraftFile)
      .map(async (f) => migrateScene(JSON.parse(await fs.readFile(path.join(SCENES_DIR, f), 'utf8'))))
  );
  // Only what the menu / spawn logic needs — not the full hotspot/track payload.
  return scenes.map((s) => ({
    id: s.id,
    title: s.title,
    tagline: s.tagline,
    spawn: s.spawn,
    outdoor: s.outdoor ?? false,
    unitScale: s.unitScale,
    // High-variant asset id, so the client's metaPath() can resolve an
    // uploaded scene through /api/assets/ instead of the legacy
    // public/assets/rooms/ convention (CLAUDE.md §2, §9).
    assetId: s.splat?.variants?.high?.assetId,
    meta: s.splat?.variants?.high?.meta,
    variants: lighterVariants(s),
    // Which loader the client uses: the LCC SDK, or meshModel.ts for obj/ply.
    format: s.splat?.format ?? 'lcc2',
    neighbours: s.neighbours ?? [],
    propertyId: s.propertyId ?? null,
    ownerId: s.ownerId ?? null,
    night: s.night ?? null,
    // Multi-building and multi-floor sites (2026-09-28): where in the site this space is.
    building: typeof s.building === 'string' ? s.building.slice(0, 60) : '',
    floor: typeof s.floor === 'string' ? s.floor.slice(0, 60) : ''
  }));
}

/** A space's lighter LCC exports (medium, low), for devices that can't carry the full scan.
 *  Only LCC streams variants; only ones with an asset and its index file count. */
export function lighterVariants(doc) {
  if ((doc.splat?.format ?? 'lcc2') !== 'lcc2') return {};
  const out = {};
  for (const tier of ['medium', 'low']) {
    const v = doc.splat?.variants?.[tier];
    if (typeof v?.assetId === 'string' && typeof v.meta === 'string' && !v.assetId.startsWith('local:')) out[tier] = { assetId: v.assetId, meta: v.meta };
  }
  return out;
}

/** Migrated on read (CLAUDE.md §5.3) — the file on disk is untouched until
 *  the next saveScene() call writes the migrated shape back. */
export async function getScene(id) {
  try {
    const raw = JSON.parse(await fs.readFile(sceneFile(id), 'utf8'));
    return migrateScene(raw);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// Owned by their own routes (publish, embed), never by a studio save: a tab
// opened earlier would otherwise write stale values back.
const PUBLISH_FIELDS = ['status', 'publishedVersion', 'publishedAt', 'embed'];

async function readRaw(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** `creator`: the account saving a new space. It's recorded as the space's
 *  `ownerId`, which decides who may see it while it's in no project
 *  (access.js); the editor can't change it, like the publish fields. */
export const saveScene = serialized('documents', async (id, doc, { creator = null } = {}) => {
  if (doc.id && doc.id !== id) throw Object.assign(new Error('id mismatch'), { status: 400 });
  // Publish state is owned by the publish routes below, not by the editor: a
  // studio tab opened before a publish would otherwise save its stale
  // `status` back and silently unpublish the space.
  const existing = await readRaw(sceneFile(id));
  const withId = { ...doc, id, version: doc.version ?? CURRENT_VERSION };
  for (const k of PUBLISH_FIELDS) {
    if (existing && k in existing) withId[k] = existing[k];
    else if (k === 'status') withId.status = 'draft';
    else delete withId[k];
  }
  withId.ownerId = existing ? existing.ownerId ?? null : creator;
  await fs.mkdir(SCENES_DIR, { recursive: true });
  await writeFileWhole(sceneFile(id), JSON.stringify(withId, null, 2));
  return withId;
});

/** A space's name in its draft only (2026-12-10, the project home's Rename): the id, links and
 *  embeds stay, and visitors see the new name once it is published again (rule 3). */
export const renameSceneTitle = serialized('documents', async (id, title) => {
  const raw = await readRaw(sceneFile(id));
  if (!raw) return null;
  await writeFileWhole(sceneFile(id), JSON.stringify({ ...raw, title }, null, 2));
  return { id, title, was: raw.title || id, propertyId: raw.propertyId ?? null };
});

/* ------------------------------------------------------------------ */
/* Publishing (§7.5) — immutable snapshots, visitors read only these   */
/* ------------------------------------------------------------------ */

/** What makes a space ready for visitors beyond what publish insists on: the
 *  studio's checklist (project home, Publish panel). The route adds whether
 *  the scan files are on this server. */
export function readiness(doc) {
  const p = doc.spawn?.position;
  const ownStart = Array.isArray(p) && p.length === 3 && !(p[0] === 0 && p[1] === 1.7 && p[2] === 3);
  return [
    { key: 'start', label: 'Its own start view', done: ownStart },
    // a track's first view is also the space's picture (gallery, link previews)
    { key: 'track', label: 'A camera track', done: !!doc.tracks?.length },
    { key: 'hotspot', label: 'A hotspot', done: !!doc.hotspots?.length }
  ];
}

/** Reasons publish must refuse, and things worth a warning. */
export function publishChecks(doc) {
  const blockers = [];
  const warnings = [];
  const high = doc.splat?.variants?.high;
  if (!high?.assetId) blockers.push('This space has no model. Upload the high-quality export first.');
  else if (String(high.assetId).startsWith('local:')) {
    warnings.push('This model is served from the legacy public folder, not uploaded storage. It will not move to hosting with the rest.');
  }
  const p = doc.spawn?.position;
  if (!Array.isArray(p) || p.length !== 3) blockers.push('Set a start view before publishing.');
  else if (p[0] === 0 && p[1] === 1.7 && p[2] === 3) {
    warnings.push('The start view is still the default, so visitors may open facing a wall. Stand where they should arrive, then Scene panel → Start view → Set to current, and save.');
  }
  const v = doc.splat?.variants ?? {};
  const format = doc.splat?.format ?? 'lcc2';
  const streams = format === 'lcc2' || format === 'video360'; // a video streams by byte range too
  if (format === 'lcc2' && high?.assetId && !v.medium && !v.low) {
    warnings.push('No lighter versions, so laptops and phones load the full scan. It works, only slower. Add Medium and Low under Scene panel → Quality versions.');
  }
  // An OBJ/PLY doesn't stream: the whole file is the bytes to first frame,
  // and constraint 2 budgets that at 35 MB even on the high tier.
  if (!streams && format !== 'image360' && Number(high?.bytes) > 35e6) {
    warnings.push(
      `This ${doc.splat.format.toUpperCase()} model is ${(high.bytes / 1e6).toFixed(0)} MB and loads whole before the first frame, ` +
      'so phones wait a long time or run out of memory. For a large space, upload the Lixel Studio LCC export instead: it streams.'
    );
  }
  if (!doc.tracks?.length) warnings.push('No camera tracks, so the tour bar has no views to fly to and the space has no picture in the gallery.');

  // §6.3: spoken content needs a text equivalent for the visitor who never unmutes.
  for (const h of doc.hotspots ?? []) {
    if (h.payload?.audio && !String(h.payload.transcript ?? '').trim()) {
      warnings.push(`Hotspot "${h.label}" has audio but no transcript. Muted visitors will miss what it says.`);
    }
  }
  for (const t of doc.tracks ?? []) {
    if (t.audio && !String(t.transcript ?? '').trim()) {
      warnings.push(`Camera track "${t.label}" has narration but no transcript, so no caption. Muted visitors will miss what it says.`);
    }
  }

  if (doc.booking?.enabled && !isWebUrl(doc.booking.url)) {
    blockers.push('Book now is switched on but its link is not a web address. Add the booking page URL or switch Book now off.');
  }
  return { blockers, warnings };
}

/** Only http(s) links reach a visitor's page — never javascript: or data:. */
export const isWebUrl = (u) => typeof u === 'string' && /^https?:\/\/\S+$/i.test(u.trim());

export const publishScene = serialized('documents', async (id) => {
  const draft = await getScene(id);
  if (!draft) return null;
  const { blockers, warnings } = publishChecks(draft);
  if (blockers.length) return { published: false, blockers, warnings };

  const version = (draft.publishedVersion ?? 0) + 1;
  const publishedAt = new Date().toISOString();
  const snapshot = { ...draft, status: 'published', publishedVersion: version, publishedAt };
  // 'wx': a snapshot, once written, is never overwritten.
  await writeFileWhole(sceneFile(id, version), JSON.stringify(snapshot, null, 2), { flag: 'wx' });

  const raw = await readRaw(sceneFile(id));
  await writeFileWhole(sceneFile(id), JSON.stringify({ ...raw, status: 'published', publishedVersion: version, publishedAt }, null, 2));
  return { published: true, version, publishedAt, warnings };
});

export const unpublishScene = serialized('documents', async (id) => {
  const raw = await readRaw(sceneFile(id));
  if (!raw) return null;
  // Snapshots stay on disk as history; the draft just stops pointing at one.
  const { publishedVersion, publishedAt, ...rest } = raw;
  await writeFileWhole(sceneFile(id), JSON.stringify({ ...rest, status: 'draft' }, null, 2));
  return { published: false, lastVersion: publishedVersion ?? null };
});

/** Delete a space: its draft and every published snapshot, so its tour goes offline.
 *  Its uploaded scan stays (the Storage panel lists it as unused). Null if there was none. */
export const deleteScene = serialized('documents', async (id) => {
  const raw = await readRaw(sceneFile(id));
  if (!raw) return null;
  for (const { version } of await listVersions(id)) await fs.rm(sceneFile(id, version), { force: true });
  await fs.rm(sceneFile(id), { force: true });
  return { id, title: raw.title ?? id, propertyId: raw.propertyId ?? null };
});

/** The live published document, or null if the space isn't published. */
export async function getPublishedScene(id) {
  const raw = await readRaw(sceneFile(id));
  if (!raw || raw.status !== 'published' || !raw.publishedVersion) return null;
  const snap = await readRaw(sceneFile(id, raw.publishedVersion));
  return snap ? migrateScene(snap) : null;
}

/** Throw away draft edits: the draft becomes the published snapshot again. */
export const revertToPublished = serialized('documents', async (id) => {
  const raw = await readRaw(sceneFile(id));
  if (!raw || raw.status !== 'published' || !raw.publishedVersion) return null;
  return restoreVersion(id, raw.publishedVersion);
});

/** Every published version of a space, newest first: { version, publishedAt, title }. */
export async function listVersions(id) {
  sceneFile(id); // validates the id
  const prefix = `${id}@`;
  const out = [];
  for (const f of await sceneFiles()) {
    if (!f.startsWith(prefix) || !f.endsWith('.json')) continue;
    const n = Number(f.slice(prefix.length, -5));
    if (!Number.isInteger(n)) continue;
    const snap = await readRaw(sceneFile(id, n));
    if (snap) out.push({ version: n, publishedAt: snap.publishedAt ?? null, title: snap.title ?? id });
  }
  return out.sort((a, b) => b.version - a.version);
}

/**
 * Put published version `n` back as the draft. What the routes own stays as
 * it is now — publish state, and the embed key (an old snapshot's would
 * un-retire snippets retired since) — and so does the project the space is
 * in. Everything else is that version's.
 */
export const restoreVersion = serialized('documents', async (id, n) => {
  const draft = await readRaw(sceneFile(id));
  if (!draft || !Number.isInteger(n)) return null;
  const snap = await readRaw(sceneFile(id, n));
  if (!snap) return null;
  const next = migrateScene(snap);
  for (const k of [...PUBLISH_FIELDS, 'propertyId']) {
    if (k in draft) next[k] = draft[k];
    else delete next[k];
  }
  await writeFileWhole(sceneFile(id), JSON.stringify(next, null, 2));
  return next;
});

/**
 * Move a space into a property (or out of all of them, with null). Patches
 * the draft on disk directly so nothing else in it changes — publish state
 * included. The published snapshot keeps whatever it had until the next publish.
 */
/** Moving a space out of its project makes it the mover's (`by`): out of a
 *  project, only its owner sees it. */
export const setSceneProperty = serialized('documents', async (id, propertyId, by = null) => {
  const raw = await readRaw(sceneFile(id));
  if (!raw) return null;
  if (propertyId !== null && !(await getProperty(propertyId))) throw badRequest('That project does not exist.');
  const next = { ...raw, propertyId, ...(propertyId === null && by ? { ownerId: by } : {}) };
  await writeFileWhole(sceneFile(id), JSON.stringify(next, null, 2));
  return { id, propertyId };
});

/** A space's embed settings (routes/embed.js): `version` is bumped to retire
 *  every snippet handed out before; `sites` limits which websites may frame
 *  it (empty: any). Patched on the draft directly, like the project. */
export async function getEmbed(id) {
  const raw = await readRaw(sceneFile(id));
  return raw ? { version: 0, sites: [], ...(raw.embed ?? {}) } : null;
}

export const setEmbed = serialized('documents', async (id, patch) => {
  const raw = await readRaw(sceneFile(id));
  if (!raw) return null;
  const embed = { version: 0, sites: [], ...(raw.embed ?? {}), ...patch };
  await writeFileWhole(sceneFile(id), JSON.stringify({ ...raw, embed }, null, 2));
  return embed;
});

/* ------------------------------------------------------------------ */
/* Properties (§5.1) — one per client: a hotel, a college, a campus.   */
/* The studio groups spaces by them. Membership lives on the scene     */
/* (`propertyId`), not in a list here, so there is one source of truth. */
/* ------------------------------------------------------------------ */

function propertyFile(id) {
  if (!/^[a-z0-9-]+$/.test(id)) throw badRequest('invalid property id');
  return path.join(PROPERTIES_DIR, `${id}.json`);
}

/** "Basera Boutique Hotel" -> "basera-boutique-hotel". */
export function propertyIdFor(title) {
  return String(title).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/**
 * A project's folder in the asset bucket (2026-11-27): its whole name as a URL-safe slug,
 * "Hotel Yak & Yeti" -> "hotel-yak-yeti". Unlike the id it isn't cut at 40 characters.
 */
export function storageSlug(title) {
  return String(title).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
/** `base`, or `base-2`, `base-3`… whichever no one holds. "assets" is the bucket's legacy folder. */
export function uniqueSlug(base, taken) {
  const held = (s) => taken.has(s) || s === 'assets';
  if (!held(base)) return base;
  let n = 2;
  while (held(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}
/** Every prefix in use: by a project, or by an upload of a project since deleted (its files stay). */
async function takenPrefixes() {
  const taken = new Set((await listProperties()).map((p) => p.storagePrefix).filter(Boolean));
  for (const r of (await allAssetRecords()).values()) if (r.storagePrefix) taken.add(r.storagePrefix);
  return taken;
}
/**
 * The project's bucket prefix, set once and never changed (a rename keeps it). Projects made
 * before 2026-11-27 have none; theirs is set from the title the first time something is uploaded
 * to them. Call inside the 'documents' queue only.
 */
async function claimPrefix(p) {
  if (p.storagePrefix) return p;
  const next = { ...p, storagePrefix: uniqueSlug(storageSlug(p.title) || p.id, await takenPrefixes()) };
  await writeFileWhole(propertyFile(p.id), JSON.stringify(next, null, 2));
  return next;
}
export const ensureStoragePrefix = serialized('documents', async (id) => {
  const p = await getProperty(id);
  return p ? (await claimPrefix(p)).storagePrefix : null;
});

/** `ownerId`/`members` arrived 2026-09-24; a property saved before then has
 *  neither. `ownerId: null` means "no owner yet": nobody's work to see, only
 *  to claim (propertyIsClaimable, POST /api/properties/:id/claim). */
const fillPropertyDefaults = (doc) => (doc ? { ownerId: null, members: [], staff: [], status: 'in-progress', ...doc, features: featuresOf(doc) } : doc);

/** The parts of the platform a project uses (2026-10-06): a café takes no room
 *  bookings, a heritage site or a college no bookings at all. Each is on unless
 *  switched off, so every project from before keeps all of them. Off hides it
 *  in the studio; the public ones (enquiries, reservations, website) are also
 *  refused by the API, so a page published earlier can't still send them. */
export const FEATURES = ['enquiries', 'reservations', 'website', 'report', 'activity'];
export const featuresOf = (p) => Object.fromEntries(FEATURES.map((k) => [k, p?.features?.[k] !== false]));
/** Booleans for known features only; anything else is ignored. */
export const setPropertyFeatures = serialized('documents', async (id, patch) => {
  const p = await getProperty(id);
  if (!p) return null;
  const features = { ...p.features };
  for (const k of FEATURES) if (typeof patch?.[k] === 'boolean') features[k] = patch[k];
  const next = { ...p, features };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

/** Where a project stands (2026-10-13), so the studio keeps a record of every
 *  client: in progress, delivered, or archived (finished or dropped; kept with
 *  its spaces, website and history, and restorable). Nothing public changes:
 *  an archived project's published tours and website stay up. A project from
 *  before has none, so it is in progress; `statusAt` is when it last changed. */
export const PROJECT_STATUSES = ['in-progress', 'delivered', 'archived'];
/** What kind of place a project is (2026-11-03), as the studio's starter templates name
 *  them (src/features/studio/siteTemplates.ts). Only a label: changing it never removes
 *  anything; the studio adds the new kind's missing website sections itself. Older
 *  projects have none. */
export const PLACE_KINDS = ['hotel', 'restaurant', 'venue', 'college', 'heritage', 'other'];
export const setPropertyKind = serialized('documents', async (id, kind) => {
  if (!PLACE_KINDS.includes(kind)) throw badRequest('Unknown kind of place.');
  const p = await getProperty(id);
  if (!p) return null;
  const next = { ...p, kind };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

export const setPropertyStatus = serialized('documents', async (id, status) => {
  if (!PROJECT_STATUSES.includes(status)) throw badRequest('Unknown status.');
  const p = await getProperty(id);
  if (!p) return null;
  const next = { ...p, status, statusAt: new Date().toISOString() };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

/**
 * Can this session see the project in a list, or open it directly? Its owner
 * and the people it's shared with — nobody else. Being an admin doesn't show
 * you other people's work (2026-09-27): admin is for running the team's
 * accounts. The legacy shared-password session (no account) still sees all.
 */
export function propertyIsVisible(property, session) {
  if (!session?.sub) return true; // the legacy full-access session
  return property.ownerId === session.sub || (property.members ?? []).includes(session.sub);
}

/**
 * A client's staff (2026-09-28): a restaurant's host or a hotel's front desk,
 * added to one project to answer its guests. They see its enquiries, its
 * reservations and its monthly report, and nothing else: none of its spaces,
 * its website or its settings, which stay behind propertyIsVisible.
 */
export function propertyStaffSees(property, session) {
  return propertyIsVisible(property, session) || (property.staff ?? []).includes(session?.sub);
}

/** Can this session rename/delete it, or manage who else can see it? The
 *  owner only — being a member you were added to isn't being in charge of it. */
export function propertyIsManageable(property, session) {
  if (!session?.sub) return true;
  return property.ownerId === session.sub;
}

/** A project from before accounts, with no owner: any account may claim it,
 *  after which it's that account's alone. */
export const propertyIsClaimable = (property, session) => !!session?.sub && property.ownerId === null;

export const claimProperty = serialized('documents', async (id, userId) => {
  const doc = await getProperty(id);
  if (!doc || doc.ownerId !== null) return null;
  const next = { ...doc, ownerId: userId };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

export async function listProperties() {
  let files;
  try {
    files = await fs.readdir(PROPERTIES_DIR);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const list = await Promise.all(
    files.filter((f) => f.endsWith('.json')).map(async (f) => fillPropertyDefaults(JSON.parse(await fs.readFile(path.join(PROPERTIES_DIR, f), 'utf8'))))
  );
  return list.sort((a, b) => a.title.localeCompare(b.title));
}

export async function getProperty(id) {
  if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id)) return null;
  return fillPropertyDefaults(await readRaw(propertyFile(id)));
}

/** Trimmed, non-empty, at most 80 characters — or a 400. */
function cleanTitle(title) {
  const clean = typeof title === 'string' ? title.trim() : '';
  if (!clean) throw badRequest('Give the project a name.');
  if (clean.length > 80) throw badRequest('Keep the name under 80 characters.');
  return clean;
}

/** Throws 400 on a bad title, 409 if a property with the same id exists.
 *  `ownerId` is null for the legacy passwordless session, which has no
 *  account to own it — same as an old project's default, visible to all. */
export const createProperty = serialized('documents', async (title, ownerId = null, kind = null) => {
  const clean = cleanTitle(title);
  const base = propertyIdFor(clean);
  if (!base) throw badRequest('Use at least one letter or number in the name.');
  // Two projects may share a name (2026-12-03): the second "Mantra" gets the id mantra-2, its
  // own storage folder, and is still called "Mantra" everywhere a person reads it.
  // not another project's tour address either (setPropertyAddress), or /t/<id> would find that one
  const id = uniqueSlug(base, namesHeld(await listProperties(), null));
  const storagePrefix = uniqueSlug(storageSlug(clean) || id, await takenPrefixes());
  const doc = { id, version: 1, title: clean, storagePrefix, ownerId, members: [], staff: [], createdAt: new Date().toISOString(), ...(PLACE_KINDS.includes(kind) ? { kind } : {}) };
  await fs.mkdir(PROPERTIES_DIR, { recursive: true });
  try {
    // 'wx': never overwrite a property that already has this id.
    await writeFileWhole(propertyFile(id), JSON.stringify(doc, null, 2), { flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') {
      throw Object.assign(new Error(`There is already a project called "${clean}".`), { status: 409 });
    }
    throw err;
  }
  return doc;
});

/**
 * Rename keeps the id: it is what every space's `propertyId` and every studio
 * URL point at, so only the title a person reads changes (same rule as
 * renameScene on the client).
 */
export const renameProperty = serialized('documents', async (id, title) => {
  const p = await getProperty(id);
  if (!p) return null;
  const next = { ...p, title: cleanTitle(title) };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

/**
 * A project's tour address (2026-12-10): tours.rcaas.tech/<address>. The id never changes (every
 * store is filed under it), so the address is kept beside it, and every address the project had
 * before still finds it (`formerAddresses`), so old links and QR codes redirect. No address: the id.
 */
export const addressOf = (p) => p.address || p.id;
// first path segments the tours host and the main site keep for themselves
const RESERVED_ADDRESSES = new Set(['t', 's', 'tour', 'gallery', 'api', 'studio', 'login', 'assets', 'media', 'images', 'blog', 'work']);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Every id and address other projects hold, now or before. */
const namesHeld = (props, exceptId) => new Set(props.filter((p) => p.id !== exceptId)
  .flatMap((p) => [p.id, p.address, ...(p.formerAddresses ?? [])].filter(Boolean)));

/** The project an id or a tour address (current or former) names, or null. */
export async function findProperty(name) {
  if (typeof name !== 'string' || !SLUG.test(name)) return null;
  return (await getProperty(name)) ?? (await listProperties()).find((p) => p.address === name || p.formerAddresses?.includes(name)) ?? null;
}

/** Throws 400 on a bad address, 409 on one another project holds (or held). */
export const setPropertyAddress = serialized('documents', async (id, raw) => {
  const p = await getProperty(id);
  if (!p) return null;
  const address = storageSlug(String(raw ?? '')).slice(0, 60).replace(/-+$/, '');
  if (address.length < 2) throw badRequest('Use at least two letters or numbers in the address.');
  if (RESERVED_ADDRESSES.has(address)) throw badRequest(`“${address}” is kept for the site itself. Pick another address.`);
  if (namesHeld(await listProperties(), id).has(address)) {
    throw Object.assign(new Error(`Another project uses “${address}”. Pick another address.`), { status: 409 });
  }
  const current = addressOf(p);
  if (address === current) return p;
  // the id always finds the project, so it is never kept as a former address
  const formerAddresses = [...new Set([...(p.formerAddresses ?? []), current])].filter((a) => a !== address && a !== id).slice(-20);
  const { address: _was, ...rest } = p;
  const next = { ...rest, ...(address === id ? {} : { address }), formerAddresses };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

/**
 * Deleting a property never deletes a space: its spaces go back to "not in a
 * property yet" (propertyId null) and published tours keep working, since a
 * tour doesn't read the property. Returns how many spaces were released.
 */
/** Its spaces are kept, out of any project, as the deleter's (`by`): they
 *  stay private to whoever had them. */
export const deleteProperty = serialized('documents', async (id, by = null) => {
  const p = await getProperty(id);
  if (!p) return null;
  let released = 0;
  for (const f of (await sceneFiles()).filter(isDraftFile)) {
    const raw = await readRaw(path.join(SCENES_DIR, f));
    if (raw?.propertyId !== id) continue;
    const ownerId = by ?? raw.ownerId ?? p.ownerId ?? null;
    await writeFileWhole(path.join(SCENES_DIR, f), JSON.stringify({ ...raw, propertyId: null, ownerId }, null, 2));
    released += 1;
  }
  await fs.rm(propertyFile(id), { force: true });
  assetsChanged();
  return { id, released };
});

/** Add a teammate (by user id) to a project: as a member (full access), or
 *  as the client's staff (enquiries, reservations, report). Adding someone
 *  already on it moves them to the access asked for. */
export const addPropertyMember = serialized('documents', async (id, userId, as = 'member') => {
  const p = await getProperty(id);
  if (!p) return null;
  if (p.ownerId === userId) return p; // the owner already sees it
  const members = p.members.filter((m) => m !== userId);
  const staff = p.staff.filter((m) => m !== userId);
  const next = { ...p, members: as === 'staff' ? members : [...members, userId], staff: as === 'staff' ? [...staff, userId] : staff };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

/** A project's branding on its tours (2026-09-25): the name shown over the
 *  place, one accent colour, a heading font, and a logo (an asset path, see
 *  routes/properties.js). Live, not per publish: a new logo shows on every
 *  published tour of the project at once. */
// src/lib/brandFonts.ts: the ten (2026-10-07), then older projects' system faces
export const BRAND_FONTS = ['inter', 'roboto', 'open-sans', 'poppins', 'montserrat', 'lato', 'nunito', 'playfair', 'merriweather', 'dm-sans', 'serif', 'sans', 'classic'];

export const setPropertyTheme = serialized('documents', async (id, patch) => {
  const p = await getProperty(id);
  if (!p) return null;
  const theme = { ...(p.theme ?? {}) };
  if ('brand' in patch) {
    const b = typeof patch.brand === 'string' ? patch.brand.trim().slice(0, 80) : '';
    if (b) theme.brand = b; else delete theme.brand;
  }
  if ('accent' in patch) {
    if (patch.accent === null) delete theme.accent;
    else if (typeof patch.accent === 'string' && /^#[0-9a-f]{6}$/i.test(patch.accent)) theme.accent = patch.accent.toLowerCase();
    else throw badRequest('The accent must be a colour like #b08d57.');
  }
  if ('font' in patch) {
    if (!BRAND_FONTS.includes(patch.font)) throw badRequest(`The font must be one of: ${BRAND_FONTS.join(', ')}.`);
    theme.font = patch.font;
  }
  for (const k of ['logo', 'favicon']) {
    if (k in patch) { if (patch[k]) theme[k] = patch[k]; else delete theme[k]; }
  }
  const next = { ...p, theme };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

/** What a project says about its brand (2026-09-27): a tagline, a short
 *  "about", and how to reach it. Public by nature — its website shows it — so
 *  checked here: lengths capped, a real email, and web addresses only. An
 *  empty field removes it. */
export const INFO_FIELDS = { tagline: 120, about: 1200, phone: 40, whatsapp: 40, email: 200, address: 300, website: 300, facebook: 300, instagram: 300 };
const URL_FIELDS = ['website', 'facebook', 'instagram'];
export const setPropertyInfo = serialized('documents', async (id, patch) => {
  const p = await getProperty(id);
  if (!p) return null;
  const info = { ...(p.info ?? {}) };
  for (const [k, max] of Object.entries(INFO_FIELDS)) {
    if (!(k in (patch ?? {}))) continue;
    const v = typeof patch[k] === 'string' ? patch[k].replace(/[<>]/g, '').trim() : '';
    if (!v) { delete info[k]; continue; }
    if (v.length > max) throw badRequest(`${k} is too long — keep it under ${max} characters.`);
    if (k === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw badRequest('That email address doesn’t look right.');
    if (k === 'whatsapp') {
      // stored as wa.me wants it: country code and digits, no +
      const p = phoneOf(v);
      if (!p) throw badRequest('That WhatsApp number doesn’t look right. Include the country code, like +977 98…');
      info[k] = p.intl;
      continue;
    }
    if (URL_FIELDS.includes(k)) {
      const url = /^https?:\/\//i.test(v) ? v : `https://${v}`;
      let ok = false;
      try { const u = new URL(url); ok = /^https?:$/.test(u.protocol) && u.hostname.includes('.'); } catch { /* not an address */ }
      if (!ok || !isWebUrl(url)) throw badRequest(`The ${k} link must be a web address, like example.com.`);
      info[k] = url;
      continue;
    }
    info[k] = v;
  }
  const next = { ...p, info };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

/** Who a project's enquiries are emailed to (routes/leads.js). Up to 10. */
export const setLeadEmails = serialized('documents', async (id, emails) => {
  const p = await getProperty(id);
  if (!p) return null;
  const clean = [...new Set((Array.isArray(emails) ? emails : []).map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
  const bad = clean.find((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 200);
  if (bad) throw badRequest(`“${bad}” isn’t an email address.`);
  if (clean.length > 10) throw badRequest('Ten addresses at most.');
  const next = { ...p, leadEmails: clean };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

/** A removed account: the projects it owned pass to `toId` (the admin who
 *  removed it; null for the legacy session: open to all), and it leaves every
 *  member list. Returns how many projects changed owner. */
export const reassignProjects = serialized('documents', async (userId, toId) => {
  let moved = 0;
  for (const p of await listProperties()) {
    const owned = p.ownerId === userId;
    if (!owned && !p.members.includes(userId) && !p.staff.includes(userId)) continue;
    if (owned) moved += 1;
    const next = {
      ...p, ownerId: owned ? toId : p.ownerId,
      members: p.members.filter((m) => m !== userId && m !== (owned ? toId : null)),
      staff: p.staff.filter((m) => m !== userId && m !== (owned ? toId : null))
    };
    await writeFileWhole(propertyFile(p.id), JSON.stringify(next, null, 2));
  }
  return moved;
});

export const removePropertyMember = serialized('documents', async (id, userId) => {
  const p = await getProperty(id);
  if (!p) return null;
  const next = { ...p, members: p.members.filter((m) => m !== userId), staff: p.staff.filter((m) => m !== userId) };
  await writeFileWhole(propertyFile(id), JSON.stringify(next, null, 2));
  return next;
});

/** Everything the public gallery shows, newest first. */
export async function listPublished() {
  const files = (await sceneFiles()).filter(isDraftFile);
  const out = [];
  for (const f of files) {
    const id = f.slice(0, -5);
    const snap = await getPublishedScene(id);
    if (!snap) continue;
    out.push({
      id,
      title: snap.title,
      tagline: snap.tagline ?? null,
      publishedAt: snap.publishedAt,
      version: snap.publishedVersion,
      trackCount: snap.tracks?.length ?? 0,
      // A link, not the data URL: lists stay small, and link previews need a real image.
      thumb: snap.tracks?.some((t) => t.thumb) ? `/api/gallery/${id}/thumb.jpg?v=${snap.publishedVersion}` : null,
      propertyId: snap.propertyId ?? null,
      night: snap.night ?? null,
      // what kind of space (lcc2 splat, glb model, video360, image360) and which scan it shows
      format: snap.splat?.format ?? 'lcc2',
      scan: snap.splat?.variants?.high?.assetId ?? null,
      scanFile: snap.splat?.variants?.high?.meta ?? null
    });
  }
  return out.sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : -1));
}
