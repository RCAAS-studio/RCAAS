/**
 * A DATA_DIR shaped like production's, written as the API writes it (indented or compact per
 * store), for the documents migration tests: Basera Boutique Hotel (published spaces, website,
 * every kind of booking), Chilancho Stupa (delivered, a 360 space), a project with a moved tour
 * address, an orphan published version, enquiries with Nepali, emoji, NUL and a lone surrogate,
 * and what must stay on disk (scans, unfinished uploads, attachments) or be refused (a torn file).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const OWNER = '11111111-1111-4111-8111-111111111111';
export const MEMBER = '22222222-2222-4222-8222-222222222222';
export const STAFF = '33333333-3333-4333-8333-333333333333';
export const FILE_ONLY = '44444444-4444-4444-8444-444444444444';
const HASH = `${'a'.repeat(32)}:${'b'.repeat(128)}`;
const thumb = `data:image/jpeg;base64,${Buffer.alloc(300, 7).toString('base64')}`;

const scene = (id, propertyId, extra = {}) => ({
  id, version: 3, title: extra.title ?? id, tagline: 'A space', propertyId, ownerId: OWNER, status: 'draft',
  splat: { format: 'lcc2', variants: { high: { assetId: 'ast_lobby', meta: 'lobby.lcc2', bytes: 123456 } } },
  spawn: { position: [1.5, 1.7, -2], target: [0, 1.6, 0] },
  hotspots: [{ id: 'h1', type: 'table', label: 'Table 1', position: [1, 0.8, 2], payload: { capacity: 4 } }],
  tracks: [{ id: 'vp-1', label: 'Entrance', thumb, waypoints: [] }],
  ...extra
});

export function writeFixture(dir) {
  const put = (rel, value, pretty = true) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), typeof value === 'string' ? value : pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value));
  };
  put('properties/basera-boutique-hotel.json', {
    id: 'basera-boutique-hotel', version: 1, title: 'Basera Boutique Hotel', storagePrefix: 'basera-boutique-hotel', ownerId: OWNER,
    members: [MEMBER], staff: [STAFF], createdAt: '2026-09-24T08:00:00.000Z', kind: 'hotel', status: 'in-progress',
    address: 'basera', formerAddresses: ['basera-hotel'], features: { report: true },
    theme: { brand: 'Basera', accent: '#b08d57', font: 'playfair', logo: 'brand_basera-boutique-hotel/logo.png' },
    info: { tagline: 'बाबर महल, काठमाडौं', whatsapp: '9779810789487', email: 'stay@example.test' }, leadEmails: ['front@example.test']
  });
  put('properties/chilancho-stupa.json', {
    id: 'chilancho-stupa', version: 1, title: 'Chilancho Stupa', storagePrefix: 'chilancho-stupa', ownerId: MEMBER, members: [], staff: [],
    createdAt: '2025-10-01T08:00:00.000Z', kind: 'heritage', status: 'delivered', statusAt: '2026-11-01T00:00:00.000Z',
    features: { reservations: false, website: false }
  });
  put('properties/office-chyasal.json', { id: 'office-chyasal', version: 1, title: 'Office Chyasal', ownerId: null, members: [], staff: [], createdAt: '2026-09-20T00:00:00.000Z' });

  const lobby = scene('basera-boutique-hotel-lobby', 'basera-boutique-hotel', { title: 'Lobby', status: 'published', publishedVersion: 2, publishedAt: '2026-12-01T10:00:00.000Z', embed: { version: 1, sites: ['basera.example.test'] } });
  put('scenes/basera-boutique-hotel-lobby.json', lobby);
  put('scenes/basera-boutique-hotel-lobby@1.json', { ...lobby, title: 'Lobby (first)', publishedVersion: 1, publishedAt: '2026-11-20T10:00:00.000Z' });
  put('scenes/basera-boutique-hotel-lobby@2.json', { ...lobby, publishedVersion: 2 });
  put('scenes/basera-boutique-hotel-banquet.json', scene('basera-boutique-hotel-banquet', 'basera-boutique-hotel', { title: 'Banquet Hall', hotspots: [{ id: 'hall', type: 'hall', label: 'Hall', position: [0, 1, 0], payload: { capacity: 120 } }] }));
  const dome = scene('chilancho-stupa-dome', 'chilancho-stupa', { title: 'स्तूप', splat: { format: 'image360', variants: { high: { assetId: 'ast_dome', meta: 'dome.jpg' } } }, status: 'published', publishedVersion: 1, publishedAt: '2026-11-02T00:00:00.000Z' });
  put('scenes/chilancho-stupa-dome.json', dome);
  put('scenes/chilancho-stupa-dome@1.json', dome);
  put('scenes/Office-Loft.json', scene('Office-Loft', null, { title: 'Loft (capital id, no project)' }));
  put('scenes/gone-space@1.json', scene('gone-space', 'basera-boutique-hotel', { status: 'published', publishedVersion: 1 })); // its draft was deleted

  put('sites/basera-boutique-hotel.json', {
    draft: { style: 'heritage', hero: { title: 'Basera', lede: 'स्वागत छ 🙏' }, booking: { on: true, tables: [{ id: 'T1', seats: 4 }] } },
    published: { style: 'heritage', hero: { title: 'Basera' } }, publishedAt: '2026-12-01T10:00:00.000Z',
    scheduled: { at: '2027-01-01T00:00:00.000Z', site: { style: 'modern' }, by: { id: OWNER, name: 'Owner' } }
  });
  put('reservations/basera-boutique-hotel.json', [
    { id: 'r-table', status: 'confirmed', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', table: 'T1', date: '2026-12-20', time: '19:00', party: 4, name: 'राम', phone: '+9779800000000' },
    { id: 'r-stay', kind: 'stay', status: 'requested', createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', checkin: '2026-12-24', nights: 2, room: 'deluxe', guestDelivery: { sms: { sent: false, retry: true, attempts: 1 } } },
    { id: 'r-event', kind: 'event', status: 'requested', createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z', date: '2027-01-15', session: 'evening', hall: 'hall', party: 80, attachment: { type: 'pdf' } },
    { id: 'r-wait', kind: 'wait', status: 'requested', createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z', of: 'hall', date: '2027-01-15', session: 'evening' },
    { id: 'r-mark', kind: 'request', of: 'room', status: 'confirmed', blocked: true, createdAt: '2026-12-05T00:00:00.000Z', updatedAt: '2026-12-05T00:00:00.000Z', checkin: '2026-12-31', nights: 1 }
  ]);
  put('leads/9d2f6a52-0000-4000-8000-000000000001.json', { id: '9d2f6a52-0000-4000-8000-000000000001', createdAt: '2026-12-10T00:00:00.000Z', propertyId: 'basera-boutique-hotel', name: 'सीता 😀', phone: '+9779811111111', message: 'Hello\u0000there \ud800 lone', delivery: { sent: true } });
  put('leads/9d2f6a52-0000-4000-8000-000000000002.json', { id: '9d2f6a52-0000-4000-8000-000000000002', createdAt: '2026-12-11T00:00:00.000Z', propertyId: 'chilancho-stupa', name: 'Visitor', email: 'v@example.test', message: 'Tours?' });
  put('stats/basera-boutique-hotel/2026-11.json', { visits: 40, seconds: 1200, days: { '2026-11-02': 40 }, spaces: {}, engaged: 3, intent: { book: 2 }, hotspots: {}, sources: { qr: 10 }, looked: {}, conversions: 1, conversionRefs: ['BK1'] }, false);
  put('stats/basera-boutique-hotel/2026-12.json', { visits: 5, seconds: 60, days: {}, spaces: {}, engaged: 0, intent: {}, hotspots: {}, sources: {}, looked: {}, conversions: 0, conversionRefs: [] }, false);
  put('activity/basera-boutique-hotel.jsonl', [
    { at: '2026-12-01T00:00:00.000Z', who: { id: OWNER, name: 'Owner' }, action: 'published a space', target: 'Lobby' },
    { at: '2026-12-02T00:00:00.000Z', who: { id: MEMBER, name: 'मित्र' }, action: 'saved changes', target: 'Lobby' }
  ].map((e) => `${JSON.stringify(e)}\n`).join('') + '{"at":"2026-12-03T00:00:00.000Z","who":{"id":nu');
  put('activity/_unfiled.jsonl', `${JSON.stringify({ at: '2026-12-01T00:00:00.000Z', who: { id: OWNER, name: 'Owner' }, action: 'uploaded', target: 'ast_lobby' })}\n`);
  put('outbox/7c1e0000-0000-4000-8000-000000000001.json', { id: '7c1e0000-0000-4000-8000-000000000001', channel: 'sms', args: { phone: '+9779800000000', text: 'Confirmed' }, ref: { pid: 'basera-boutique-hotel', rid: 'r-stay', field: 'guestDelivery', key: 'sms' }, attempts: 1, createdAt: '2026-12-02T00:00:00.000Z', nextAt: '2026-12-02T00:05:00.000Z' }, false);
  put('asset-records/ast_lobby.json', { version: 1, assetId: 'ast_lobby', ownerId: OWNER, storagePrefix: 'basera-boutique-hotel', createdAt: '2026-11-01T00:00:00.000Z', status: 'ready', completedAt: '2026-11-01T00:01:00.000Z', files: [{ relPath: 'lobby.lcc2', bytes: 1000, sha256: 'c'.repeat(64) }] }, false);
  put('asset-records/ast_pending.json', { version: 1, assetId: 'ast_pending', ownerId: MEMBER, createdAt: '2026-12-16T00:00:00.000Z', status: 'staging' }, false);
  put('ai-usage.json', { month: '2026-12', calls: 3, inputTokens: 1200, outputTokens: 300 }, false);
  put(`users/${'f'.repeat(64)}.json`, { id: OWNER, name: 'Owner', email: 'owner@example.test', passwordHash: HASH, role: 'admin', createdAt: '2026-09-01T00:00:00.000Z' });
  put(`users/${'e'.repeat(64)}.json`, { id: FILE_ONLY, name: 'Old account', email: 'old@example.test', passwordHash: HASH, role: 'editor', createdAt: '2026-09-02T00:00:00.000Z' });
  // what stays on disk, and what is no document
  put('assets/ast_lobby/lobby.lcc2', '{"not":"a document"}');
  put('uploads-staging/ast_pending/part.bin', 'x');
  put('upload-owners/ast_pending.json', '{"owner":"x"}');
  put('attachments/basera-boutique-hotel/r-event.pdf', '%PDF-1.4');
  put('leads/9d2f6a52-0000-4000-8000-000000000003.json.5f1c.tmp', '{"half":');
  put('.health-1234', 'ok');
}

/** The same DATA_DIR with one torn document, which an import must refuse. */
export const breakFixture = (dir) => writeFileSync(path.join(dir, 'properties', 'torn.json'), '{"id":"torn","title":');
