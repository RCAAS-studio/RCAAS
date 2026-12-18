#!/usr/bin/env node
/**
 * Compare saved copies of the public gallery, structurally (2026-12-18). Read-only: it opens the
 * files it is given and prints; it never calls the API or touches DATA_DIR.
 *
 *   node server/scripts/compare-gallery.js <before.json> <after.json> [<later.json> …]
 *
 * Each file is the body of GET /api/gallery/projects (projects with their spaces) or of GET
 * /api/gallery (one entry per published space). Saved raw, e.g.
 *   curl.exe -s https://tours.rcaas.tech/api/gallery/projects -o gallery.json
 * PowerShell's `ConvertTo-Json` without -Depth cuts nested objects to "@{id=…}" text and may wrap an
 * array as {"value":[…],"Count":n}; such a file is unwrapped where it can be, and a cut one is named,
 * since its spaces can't be compared (that, not lost data, gives counts that don't add up).
 *
 * Compares project ids, space ids per project, published versions, whether each space has a
 * picture (the link, ignoring its ?v=), pending (scan not on the server) and each project's cover.
 * Exit 1 if a project or space present before is missing after; 2 if a file can't be read.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const CUT = /^@\{.*\}$/s;

/** One saved gallery as { kind, projects: Map<id, { cover, spaces: Map<id, space> }>, cut } */
export function readGallery(text, name = 'file') {
  let body = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  if (body && !Array.isArray(body) && Array.isArray(body.value)) body = body.value; // PowerShell's wrapper
  if (!Array.isArray(body)) throw new Error(`${name}: not a gallery list (an array, or PowerShell's {"value":[…]})`);
  const cut = body.some((x) => typeof x === 'string' && CUT.test(x)) || body.some((x) => Array.isArray(x?.spaces) && x.spaces.some((s) => typeof s === 'string'));
  const kind = body.some((x) => x && typeof x === 'object' && 'spaces' in x) ? 'projects' : 'spaces';
  const pic = (u) => (typeof u === 'string' && u ? u.replace(/\?.*$/, '') : null);
  const projects = new Map();
  const project = (id) => projects.get(id) ?? projects.set(id, { cover: null, spaces: new Map() }).get(id);
  for (const x of body) {
    if (!x || typeof x !== 'object') continue;
    if (kind === 'projects') {
      const p = project(x.id);
      p.cover = pic(x.cover);
      for (const s of Array.isArray(x.spaces) ? x.spaces : []) {
        if (s && typeof s === 'object') p.spaces.set(s.id, { thumb: pic(s.thumb), pending: s.pending ?? null, version: null, format: s.format ?? null });
      }
    } else {
      project(x.propertyId ?? `(no project) ${x.id}`).spaces.set(x.id, { thumb: pic(x.thumb), pending: x.pending ?? null, version: x.version ?? null, format: x.format ?? null });
    }
  }
  return { kind, projects, cut };
}

/** What changed from `a` to `b`, as lines; `lost` when a project or space went missing. */
export function compare(a, b) {
  const lines = [];
  let lost = false;
  for (const [id, pa] of a.projects) {
    const pb = b.projects.get(id);
    if (!pb) { lines.push(`- project ${id} (${pa.spaces.size} spaces) is missing`); lost = true; continue; }
    if (a.kind === 'projects' && b.kind === 'projects' && pa.cover !== pb.cover) lines.push(`~ project ${id}: cover ${pa.cover ?? 'none'} -> ${pb.cover ?? 'none'}`);
    for (const [sid, sa] of pa.spaces) {
      const sb = pb.spaces.get(sid);
      if (!sb) { lines.push(`- space ${id}/${sid} is missing`); lost = true; continue; }
      if (sa.version !== null && sb.version !== null && sa.version !== sb.version) lines.push(`~ space ${id}/${sid}: version ${sa.version} -> ${sb.version}`);
      if (!!sa.thumb !== !!sb.thumb) lines.push(`~ space ${id}/${sid}: picture ${sa.thumb ? 'yes' : 'no'} -> ${sb.thumb ? 'yes' : 'no'}`);
      else if (sa.thumb && sb.thumb && sa.thumb !== sb.thumb) lines.push(`~ space ${id}/${sid}: picture link ${sa.thumb} -> ${sb.thumb}`);
      if (sa.pending !== null && sb.pending !== null && sa.pending !== sb.pending) lines.push(`~ space ${id}/${sid}: pending ${sa.pending} -> ${sb.pending}`);
    }
    for (const sid of pb.spaces.keys()) if (!pa.spaces.has(sid)) lines.push(`+ space ${id}/${sid} is new`);
  }
  for (const [id, pb] of b.projects) if (!a.projects.has(id)) lines.push(`+ project ${id} (${pb.spaces.size} spaces) is new`);
  return { lines, lost };
}

const summary = (g) => [...g.projects].map(([id, p]) => `${id}: ${p.spaces.size} space(s)${g.kind === 'projects' ? `, cover ${p.cover ? 'yes' : 'none'}` : ''}`).join('; ');

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const files = process.argv.slice(2);
  if (files.length < 2) { console.error('Usage: node server/scripts/compare-gallery.js <before.json> <after.json> [<later.json> …]'); process.exit(2); }
  let galleries;
  try {
    galleries = files.map((f) => ({ f, g: readGallery(readFileSync(f, 'utf8'), f) }));
  } catch (err) {
    console.error(`Can't read: ${err.message}`);
    process.exit(2);
  }
  let lost = false;
  for (const { f, g } of galleries) {
    console.log(`${f}\n  ${g.kind === 'projects' ? '/api/gallery/projects' : '/api/gallery'} shape · ${summary(g) || 'empty'}`);
    if (g.cut) console.log('  CUT: nested objects were saved as "@{…}" text (ConvertTo-Json without -Depth); save it raw again to compare its spaces.');
  }
  for (let i = 1; i < galleries.length; i++) {
    const [a, b] = [galleries[i - 1], galleries[i]];
    if (a.g.kind !== b.g.kind) console.log(`\nNote: ${a.f} and ${b.f} are different shapes; versions and covers are compared only where both have them.`);
    const r = compare(a.g, b.g);
    console.log(`\n${a.f} -> ${b.f}: ${r.lines.length ? '' : 'no structural change'}`);
    for (const l of r.lines) console.log(`  ${l}`);
    lost ||= r.lost;
  }
  process.exit(lost ? 1 : 0);
}
