// The gallery comparison used before and after a deploy (scripts/compare-gallery.js): structure, not
// formatting, and a PowerShell-cut file is named instead of read as lost spaces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGallery, compare } from '../scripts/compare-gallery.js';

const projects = (spaces) => JSON.stringify([
  { id: 'hotel', cover: '/api/gallery/hotel-a/thumb.jpg?v=2', spaces },
  { id: 'stupa', cover: null, spaces: [{ id: 'stupa-main', thumb: '/api/gallery/stupa-main/thumb.jpg?v=1', pending: false }] }
]);
const a = { id: 'hotel-a', thumb: '/api/gallery/hotel-a/thumb.jpg?v=2', pending: false };
const b = { id: 'hotel-b', thumb: '/api/gallery/hotel-b/thumb.jpg?v=3', pending: true };

test('the same gallery, reformatted and with new ?v= links, is no change', () => {
  const before = readGallery(projects([a, b]));
  const after = readGallery(JSON.stringify(JSON.parse(projects([{ ...a, thumb: a.thumb.replace('v=2', 'v=5') }, b])), null, 2));
  assert.deepEqual(compare(before, after), { lines: [], lost: false });
});

test('a missing space, a lost picture and a pending change are each named', () => {
  const r = compare(readGallery(projects([a, b])), readGallery(projects([{ ...b, pending: false, thumb: null }])));
  assert.equal(r.lost, true);
  assert.deepEqual(r.lines, ['- space hotel/hotel-a is missing', '~ space hotel/hotel-b: picture yes -> no', '~ space hotel/hotel-b: pending true -> false']);
});

test("PowerShell's wrapper is unwrapped, and a depth-cut file is flagged, not read as data loss", () => {
  const wrapped = readGallery(JSON.stringify({ value: JSON.parse(projects([a, b])), Count: 2 }));
  assert.equal(wrapped.projects.get('hotel').spaces.size, 2);
  const cut = readGallery(JSON.stringify({ value: [{ id: 'hotel', cover: null, spaces: ['@{id=hotel-a; thumb=…}', '@{id=hotel-b}'] }], Count: 1 }));
  assert.equal(cut.cut, true);
  // the flat /api/gallery list compares too, with versions
  const flat = (v) => readGallery(JSON.stringify([{ id: 'hotel-a', propertyId: 'hotel', version: v, thumb: `/api/gallery/hotel-a/thumb.jpg?v=${v}` }]));
  assert.deepEqual(compare(flat(2), flat(3)).lines, ['~ space hotel/hotel-a: version 2 -> 3']);
});
