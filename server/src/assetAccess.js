import * as docs from './docStore.js';
import { propertyIsVisible } from './store.js';
import { assetReferences, mergeAssetReferences, referencesFile } from './assetReferences.js';
import { assetRecord } from './assetCatalog.js';
import { assetDataRevision } from './assetChanges.js';
import { withWriteLock } from './writeQueue.js';
import * as storage from './storage.js';

let cached;
/** A collection's documents by name; published versions are named `<space>@<n>`, as their files. */
async function records(...names) {
  const out = new Map();
  for (const name of names) {
    for (const { key, doc } of await docs.list(name)) {
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('Invalid asset reference document.');
      out.set(key.join('@'), doc);
    }
  }
  return out;
}

/** Indexed once per data change, with a short refresh for out-of-process repairs (in postgres,
 * only when a cheap change stamp moved). All in-process document mutations and deletions share
 * the documents queue. */
export const assetGraph = () => withWriteLock('documents', async () => {
  const revision = assetDataRevision();
  if (cached?.revision === revision && Date.now() - cached.at < 1000) return cached;
  const stamp = await docs.changeStamp();
  if (cached?.revision === revision && stamp !== null && cached.stamp === stamp) { cached.at = Date.now(); return cached; }
  const [properties, scenes, sites] = await Promise.all([records('properties'), records('scenes', 'sceneVersions'), records('sites')]);
  const publicFiles = new Map(), references = new Map();
  const add = (type, id, value, scope) => {
    for (const [assetId, ref] of assetReferences(value)) {
      const list = references.get(assetId) ?? [];
      list.push({ type, id, ...scope, ref }); references.set(assetId, list);
    }
  };
  for (const [id, property] of properties) {
    add('project', id, property, { propertyId: id });
    // Branding is already returned by the public /properties/:id/theme endpoint.
    mergeAssetReferences(publicFiles, assetReferences(property.theme));
  }
  const live = new Set(); // projects with a published space
  for (const [key, scene] of scenes) {
    const id = key.split('@')[0], draft = scenes.get(id);
    add('scene', key, scene, { propertyId: draft?.propertyId ?? scene.propertyId ?? null, ownerId: draft?.ownerId ?? scene.ownerId ?? null });
    if (!key.includes('@') && scene.status === 'published' && Number.isInteger(scene.publishedVersion)) {
      const snapshot = scenes.get(`${key}@${scene.publishedVersion}`);
      if (snapshot) { mergeAssetReferences(publicFiles, assetReferences(snapshot)); if (scene.propertyId) live.add(scene.propertyId); }
    }
  }
  // A project's uploaded cover (2026-12-18) is public once the project shows on the public
  // tours page, i.e. has a published space; before that only its team can read it.
  for (const [id, property] of properties) {
    if (live.has(id) && property.cover?.image) mergeAssetReferences(publicFiles, assetReferences(property.cover.image));
  }
  for (const [id, site] of sites) {
    add('website', id, site, { propertyId: id });
    if (!site.published || !properties.has(id) || properties.get(id).features?.website === false) continue;
    for (const [assetId, ref] of assetReferences(site.published)) {
      // A website's image folder is shared with its draft: publish exact files.
      // Scan-derived plans must come from a space of this same project.
      const own = assetId === `site_${id}` || assetId === `brand_${id}` || references.get(assetId)?.some(source => source.type === 'scene' && source.propertyId === id);
      if (own) mergeAssetReferences(publicFiles, new Map([[assetId, ref]]));
    }
  }
  cached = { revision, stamp, at: Date.now(), properties, publicFiles, references };
  return cached;
});

const scopeAllows = (graph, session, source) => {
  if (!session || session.role === 'staff') return false;
  if (!session.sub) return true; // authenticated legacy development mode only
  const property = graph.properties.get(source.propertyId);
  return property ? propertyIsVisible(property, session) : source.ownerId === session.sub;
};
function privatelyAllows(graph, session, id, record) {
  if (!session || session.role === 'staff') return false;
  if (!session.sub) return true;
  const projectId = /^(?:site|brand)_(.+)$/.exec(id)?.[1];
  if (projectId && scopeAllows(graph, session, { propertyId: projectId })) return true;
  const sources = graph.references.get(id) ?? [];
  // Once attached to project content, current project membership controls
  // access; the original uploader cannot retain access after removal.
  return sources.length ? sources.some(source => scopeAllows(graph, session, source)) : record?.ownerId === session.sub;
}

export async function readAssetAccess(session, id, file) {
  const [graph, record] = await Promise.all([assetGraph(), assetRecord(id)]);
  if (record && record.status !== 'ready') return { allowed: false, public: false };
  const published = referencesFile(graph.publicFiles, id, file);
  return { allowed: published || privatelyAllows(graph, session, id, record), public: published };
}

export async function mayManageAsset(session, id) {
  if (!session || session.role === 'staff') return false;
  const [graph, record] = await Promise.all([assetGraph(), assetRecord(id)]);
  const sources = graph.references.get(id) ?? [];
  if (sources.some(source => !scopeAllows(graph, session, source))) return false;
  return privatelyAllows(graph, session, id, record);
}

/** Prevent inserting a guessed private asset ID into one's own scene/site to
 * manufacture access. Missing legacy references keep the existing warning path. */
export async function assertAssetReferences(session, value) {
  const graph = await assetGraph();
  for (const [id, ref] of assetReferences(value)) {
    const record = await assetRecord(id);
    if (!record && !(await storage.exists(id))) continue;
    const publicRef = graph.publicFiles.get(id);
    const publicUse = !!publicRef && (publicRef.all || (!ref.all && [...ref.paths].every(file => publicRef.paths.has(file))));
    if ((record && record.status !== 'ready') || (!publicUse && !privatelyAllows(graph, session, id, record))) {
      throw Object.assign(new Error('An asset in this document is not available to your account. Upload it or ask its project owner to share access.'), { status: 403 });
    }
  }
}

export async function assertAssetUnreferenced(id) {
  const graph = await assetGraph();
  if (graph.references.get(id)?.length) throw Object.assign(new Error('This asset is still used by a draft, retained published version or website. Remove those references before deleting it.'), { status: 409 });
}
