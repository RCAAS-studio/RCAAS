/** Explicit draft actions; never replace local edits after a failed request. */
import { saveScene } from '../../lib/api';
import { docLoaded, loadSceneDoc, markSaved, sceneDocFor } from '../scene/sceneDoc';

/** Copy operations must establish the destination baseline before any local mutation. */
export async function updateDestinationDraft(sceneId: string, change: () => void) {
  await loadSceneDoc(sceneId, 'draft', { strict: true });
  change();
  return saveDraft(sceneId);
}

/** One save at a time per space: two at once carry the same revision, and the second
 *  would read as a conflict (autosave beside Publish or a click on Save, 2026-12-11). */
const queue: Record<string, Promise<unknown>> = {};
export function saveDraft(sceneId: string) {
  const run = (queue[sceneId] ?? Promise.resolve()).catch(() => {}).then(() => sendDraft(sceneId));
  queue[sceneId] = run;
  return run;
}

async function sendDraft(sceneId: string) {
  if (!docLoaded(sceneId)) await loadSceneDoc(sceneId, 'draft', { strict: true });
  // Store setters mutate arrays/objects. Freeze the payload in time so edits
  // made while fetch is pending cannot be incorrectly marked saved.
  const sent = structuredClone(sceneDocFor(sceneId));
  const saved = await saveScene(sceneId, sent);
  markSaved(sceneId, sent, saved?.tracks, saved?.thumb);
  return sent;
}

export const reloadDraft = (sceneId: string) => loadSceneDoc(sceneId, 'draft', { force: true, strict: true });
export const draftBackup = (sceneId: string) => JSON.stringify(sceneDocFor(sceneId), null, 2);

/** All words must match, in any order; Unicode labels are kept intact. */
export const matchesHierarchy = (query: string, ...values: (string | null | undefined)[]) => {
  const text = values.filter(Boolean).join(' ').toLocaleLowerCase();
  return query.trim().toLocaleLowerCase().split(/\s+/).every(word => text.includes(word));
};
