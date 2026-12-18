/**
 * A website draft for Basera Boutique Hotel (project "baseras", 2026-12-11), written from what the
 * project already holds: its published spaces (names, table hotspots and their seats), each scan's
 * floor plan (area, and the tables placed on it where they stand in 3D) and the spaces' view
 * pictures (the site's photos). Run it where the scans are (the VPS) and every part is real; the
 * website's tour windows play there too.
 *
 *   cd server && npm run seed:basera            (stop the API first; DATA_DIR/ASSET_DIR as the API uses them)
 *
 * It writes only the DRAFT (`sites/baseras.json`; a published copy, if any, is kept), switches the
 * Website feature on, and fills the address if it's empty. Look at it in the studio (Website, then
 * Preview) and publish from there. Run it again to start the draft over.
 *
 * Guessed, to be replaced with the hotel's own before publishing: the room types, menus, check-in
 * times and opening hours (no prices are given anywhere), and the halls' capacities (estimated from
 * floor area: 1.4 m² a seated guest, 0.9 m² standing).
 */
import 'dotenv/config';
import fs from 'fs/promises';
import path from 'path';
import { Readable } from 'stream';
import { DATA_DIR } from '../src/dataDir.js';
import * as storage from '../src/storage.js';
import { getProperty, getPublishedScene, setPropertyFeatures, setPropertyInfo } from '../src/store.js';
import { cleanSite, readSite } from '../src/routes/sites.js';
import { imageKind, imageSize } from '../src/routes/assets.js';

const PID = 'baseras';
const project = await getProperty(PID);
if (!project) { console.error(`[basera] No project "${PID}" in ${DATA_DIR}.`); process.exit(1); }

// Its published spaces, by the part they play (ids as the studio made them).
const ids = { lobby: 'baseras-lobby', hall1: 'baseras-banquet-hall', hall2: 'baseras-banquet-hall-2', bhansa: 'baseras-bhansa', mantra: 'baseras-mantra', cafe: 'baseras-basecamp-cafe' };
const sp = {};
for (const [k, id] of Object.entries(ids)) {
  const snap = await getPublishedScene(id);
  if (snap?.propertyId === PID) sp[k] = snap;
  else console.warn(`[basera] ${id} isn't published in this project: left out.`);
}
if (!sp.lobby) { console.error('[basera] The lobby must be published: it opens the website.'); process.exit(1); }

// ----------------------------------------------------------------- photos
// Each space's view pictures (data URLs in the doc), stored as the studio stores a site photo.
const now = Date.now();
let n = 0;
const photos = {};
for (const [k, doc] of Object.entries(sp)) {
  photos[k] = [];
  for (const t of doc.tracks ?? []) {
    const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(t.thumb ?? '');
    if (!m) continue;
    const buf = Buffer.from(m[2], 'base64');
    const kind = imageKind(buf), size = kind && imageSize(buf, kind);
    if (!size) continue;
    const rel = `img-${now + n++}-${size[0]}x${size[1]}.${kind}`;
    await storage.put(`site_${PID}`, rel, Readable.from([buf]));
    photos[k].push({ img: `site_${PID}/${rel}`, view: t.id });
  }
}
const photo = (k, i = 0) => photos[k]?.[i]?.img ?? '';
const view = (k, i = 0) => photos[k]?.[i]?.view ?? '';

// ------------------------------------------------------------ floor plans
const planOf = async (doc) => {
  const asset = doc?.splat?.variants?.high?.assetId;
  if (!asset) return null;
  try { return { asset, json: JSON.parse((await storage.readAll(asset, 'floorplan/plan.json')).toString('utf8')) }; } catch { return null; }
};
const plans = {};
for (const [k, doc] of Object.entries(sp)) plans[k] = await planOf(doc);
const area = (k) => (plans[k]?.json?.floorArea ? `${plans[k].json.floorArea} m² (${Math.round(plans[k].json.floorArea * 10.7639).toLocaleString('en')} sq ft)` : '');

/** Where a 3D point sits on the drawn plan, as fractions of the picture (floorplan.js planSvg):
 *  world to the scan's frame by the SDK's Z-up matrix (useSceneManager LCC_MODEL_MATRIX:
 *  scan x = −world x, scan y = world z; doc transforms here are identity), then the plan's turn. */
function onPlan(p, [wx, , wz]) {
  const a = (p.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const x = -wx, y = wz;
  const u = x * c + y * s, v = -x * s + y * c;
  const S = 40, [x0, , , y1] = [p.box[0] - 0.5, p.box[1] - 0.5, p.box[2] + 0.5, p.box[3] + 0.5];
  const W = (p.box[2] - p.box[0] + 1) * S, H = (p.box[3] - p.box[1] + 1) * S;
  const k = Math.max(1, Math.max(W, H) / 700), pad = Math.round(70 * k), fs = Math.round(16 * k);
  return [((u - x0) * S + pad) / (W + pad * 2), ((y1 - v) * S + pad) / (H + pad * 2 + fs * 3)];
}

/** A dining place's tables, from its table hotspots, on its scan's plan. */
async function tablesOf(k, areaOf = () => '') {
  const doc = sp[k], plan = plans[k];
  const hs = (doc?.hotspots ?? []).filter((h) => h.type === 'table');
  const files = plan ? ['plan-print.svg', 'plan.svg'] : [];
  let file = '';
  for (const f of files) if (!file && (await storage.stat(plan.asset, `floorplan/${f}`).then(() => true, () => false))) file = `${plan.asset}/floorplan/${f}`;
  const tables = hs.map((h, i) => {
    const seats = Number(h.payload?.capacity) || 4;
    const [x, y] = plan ? onPlan(plan.json, h.position) : [0.5, 0.5];
    return { id: `t${i + 1}`, label: `Table ${i + 1}`, seats, x, y, shape: seats <= 2 ? 'round' : seats <= 4 ? 'square' : 'long', area: areaOf(h), view: '' };
  });
  return { plan: file, tables, seats: tables.reduce((a, t) => a + t.seats, 0) };
}
const mantra = await tablesOf('mantra');
// Basecamp's tables stand on two levels: the mezzanine's are a floor up
const cafe = await tablesOf('cafe', (h) => (h.position[1] > 1 ? 'Mezzanine' : 'Ground floor'));

const hall = (k, id, label, features, image) => {
  const a = plans[k]?.json?.floorArea ?? 0;
  return {
    id, label, seated: a ? Math.round(a / 1.4) : 0, standing: a ? Math.round(a / 0.9) : 0, area: area(k), price: '', deposit: '',
    features, image, space: sp[k] ? ids[k] : '', view: view(k), pin: false, x: 0.5, y: 0.5
  };
};

// ---------------------------------------------------------------- website
const TZ = 'Asia/Kathmandu';
const chapters = [
  sp.lobby && { title: 'The lobby', body: 'Old Kathmandu brick, carved wooden doors and lit niches, deep armchairs and a quiet corridor to the rooms. Every stay begins here.', features: 'Reception, lounge, carved niches', image: photo('lobby'), space: ids.lobby, view: view('lobby') },
  sp.bhansa && { title: 'Bhansa', body: 'Bhansa means kitchen in Nepali. Timber beams, latticed windows and a terracotta floor, long tables for family meals and a low stage for the evenings.', features: 'Nepali dining, a small stage', image: photo('bhansa'), space: ids.bhansa, view: view('bhansa') },
  sp.mantra && { title: 'Mantra', body: 'A backlit bar, lantern pillars and tables that look out to the garden.', features: `${mantra.tables.length} tables, ${mantra.seats} seats`, image: photo('mantra'), space: ids.mantra, view: view('mantra') },
  sp.cafe && { title: 'Basecamp Cafe', body: 'Coffee, cakes from the counter and a mezzanine under timber beams, with the garden beyond the windows.', features: `${cafe.tables.length} tables on two levels, ${cafe.seats} seats`, image: photo('cafe'), space: ids.cafe, view: view('cafe') },
  sp.hall1 && { title: 'Banquet Hall', body: 'Brick walls, a stepped timber ceiling and a patterned carpet, set here for a board meeting.', features: area('hall1'), image: photo('hall1'), space: ids.hall1, view: view('hall1') },
  sp.hall2 && { title: 'Banquet Hall 2', body: 'Round tables, a stage and room to dance, set here for a celebration.', features: area('hall2'), image: photo('hall2'), space: ids.hall2, view: view('hall2') }
].filter(Boolean);

const draft = cleanSite({
  style: 'heritage',
  hero: {
    eyebrow: 'Babar Mahal, Kathmandu', title: 'Brick, carved wood and a warm welcome',
    lede: 'A boutique hotel in Babar Mahal with a Nepali kitchen, a bar, a café and two banquet halls. Walk through every one of them in 3D before you visit.',
    space: ids.lobby, image: photo('lobby')
  },
  facts: [
    { n: String(Object.keys(sp).length), k: 'spaces to walk in 3D' },
    { n: String(['bhansa', 'mantra', 'cafe'].filter((k) => sp[k]).length), k: 'places to eat and drink' },
    { n: String(['hall1', 'hall2'].filter((k) => sp[k]).length), k: 'banquet halls' },
    { n: String(mantra.tables.length + cafe.tables.length), k: 'tables you can book' }
  ].filter((f) => f.n !== '0'),
  story: {
    title: 'A hotel of old Kathmandu materials',
    body: 'Basera Boutique Hotel sits in Babar Mahal, in the middle of Kathmandu. Its walls are the city’s own brick, its doors and windows carved wood, its niches lit like a courtyard shrine.\n\nDownstairs there is somewhere for every hour: coffee and cake at Basecamp Cafe, a long Nepali meal at Bhansa, an evening at the Mantra bar. Two banquet halls take meetings, weddings and celebrations.\n\nEvery space on this page is a 3D capture of the hotel as it is. Step inside any of them before you book.'
  },
  rooms: chapters,
  plan: false,
  gallery: Object.keys(sp).flatMap((k) => [photo(k, 0), photo(k, 1)]).filter(Boolean),
  menu: {
    title: 'Bhansa', note: 'Our Nepali kitchen. Ask the team for today’s menu and prices.',
    items: [
      { name: 'Dal bhat thali', desc: 'Rice, lentils, seasonal vegetables, achar and a curry of the day', price: '', tag: '' },
      { name: 'Newari khaja set', desc: 'Beaten rice, choila, aloo tama, bara and achar', price: '', tag: '' },
      { name: 'Momo', desc: 'Steamed or in jhol, chicken, buff or vegetable', price: '', tag: '' },
      { name: 'Sel roti and aloo', desc: 'Ring bread, fried to order, with spiced potatoes', price: '', tag: 'Vegetarian' },
      { name: 'Yomari', desc: 'Rice dumplings with chaku and sesame', price: '', tag: 'Sweet' }
    ]
  },
  booking: { on: false, name: 'Bhansa', timezone: TZ },
  dining: [
    sp.mantra && {
      id: 'mantra', name: 'Mantra',
      menu: {
        title: 'Mantra', note: 'The bar. Ask the team for today’s list.',
        items: [
          { name: 'Wine by the glass', desc: 'From the shelf behind the bar', price: '', tag: '' },
          { name: 'Local beer', desc: 'Nepali lagers and craft beer', price: '', tag: '' },
          { name: 'Mocktails', desc: 'Fresh lime, mint and seasonal fruit', price: '', tag: 'Alcohol-free' },
          { name: 'Sekuwa', desc: 'Chargrilled skewers with timur', price: '', tag: '' },
          { name: 'Bhatmas sadeko', desc: 'Toasted soybeans, onion, chilli and lemon', price: '', tag: 'Vegetarian' }
        ]
      },
      booking: { on: mantra.tables.length > 0, plan: mantra.plan, tables: mantra.tables, first: '12:00', last: '21:30', slot: 30, stay: 90, days: 30, maxParty: 8, timezone: TZ, note: 'We hold a table for fifteen minutes.' }
    },
    sp.cafe && {
      id: 'basecamp', name: 'Basecamp Cafe',
      menu: {
        title: 'Basecamp Cafe', note: 'Coffee, tea and the cakes in the counter.',
        items: [
          { name: 'Espresso and cappuccino', desc: 'Nepali coffee, pulled at the bar', price: '', tag: '' },
          { name: 'Masala chiya', desc: 'Milk tea with cardamom and ginger', price: '', tag: '' },
          { name: 'Cake of the day', desc: 'From the counter', price: '', tag: '' },
          { name: 'Toasted sandwich', desc: 'Chicken or vegetable, with salad', price: '', tag: '' }
        ]
      },
      booking: { on: cafe.tables.length > 0, plan: cafe.plan, tables: cafe.tables, first: '08:00', last: '20:00', slot: 30, stay: 60, days: 30, maxParty: 8, timezone: TZ, note: 'Tables on the mezzanine are up a flight of stairs.' }
    }
  ].filter(Boolean),
  offers: [
    sp.hall1 && { title: 'A meeting in the Banquet Hall', body: 'The hall set as you need it, with tea breaks and lunch from Bhansa.', price: '', image: photo('hall1', 1) || photo('hall1') },
    sp.hall2 && { title: 'Celebrate in Banquet Hall 2', body: 'Birthdays, engagements and anniversaries: round tables, a stage and a menu from our kitchen.', price: '', image: photo('hall2', 1) || photo('hall2') },
    sp.cafe && { title: 'Coffee at Basecamp', body: 'A table on the mezzanine, a cake from the counter and the garden through the window.', price: '', image: '' }
  ].filter(Boolean),
  faq: [
    { q: 'Where is Basera Boutique Hotel?', a: 'In Babar Mahal, Kathmandu.' },
    { q: 'Can I see the hotel before I book?', a: 'Yes. Every space on this page is a 3D capture of the hotel: open one and walk through it as if you were there.' },
    { q: 'How do I book a table?', a: 'Choose Mantra or Basecamp Cafe in the booking section, pick a day and time, then a free table on the floor plan. In the 3D tour you can also tap a table to book it.' },
    { q: 'Can we hold an event here?', a: 'Yes: two banquet halls take meetings, weddings and celebrations. Pick a hall and a date in the booking section and the team will confirm.' },
    { q: 'When can we check in and out?', a: 'Check in from two in the afternoon, check out by noon. Ask if you need longer.' }
  ],
  contact: { title: 'Plan your visit', body: 'Ask about a stay, a table or a date for your event, and the team will get back to you.' },
  stays: {
    on: true, plan: '',
    rooms: [
      { id: 'deluxe', label: 'Deluxe Room', units: 6, sleeps: 2, price: '', per: '/ night', deposit: '', features: 'Double or twin beds, private bathroom, Wi-Fi', image: '', area: '', space: '', view: '' },
      { id: 'suite', label: 'Suite', units: 2, sleeps: 3, price: '', per: '/ night', deposit: '', features: 'A bedroom and a sitting room, private bathroom, Wi-Fi', image: '', area: '', space: '', view: '' }
    ],
    checkin: '14:00', checkout: '12:00', days: 180, minNights: 1, maxNights: 14, maxGuests: 6, timezone: TZ,
    note: 'Breakfast is served at Basecamp Cafe.'
  },
  events: {
    on: true,
    halls: [
      sp.hall1 && hall('hall1', 'banquet-1', 'Banquet Hall', 'Brick walls, a stepped timber ceiling, sound system', photo('hall1')),
      sp.hall2 && hall('hall2', 'banquet-2', 'Banquet Hall 2', 'Round tables, a stage, sound system', photo('hall2'))
    ].filter(Boolean),
    kinds: ['Wedding', 'Reception', 'Birthday', 'Meeting', 'Conference', 'Private dinner'], days: 365, timezone: TZ,
    note: 'We hold a date for seven days while you decide.'
  }
}, PID);

const saved = (await readSite(PID)) ?? {};
await fs.mkdir(path.join(DATA_DIR, 'sites'), { recursive: true });
await fs.writeFile(path.join(DATA_DIR, 'sites', `${PID}.json`), JSON.stringify({ ...saved, draft }, null, 2));
await setPropertyFeatures(PID, { website: true });
if (!project.info?.address) await setPropertyInfo(PID, { address: 'Babar Mahal, Kathmandu, Nepal' });

console.log(`[basera] Website draft written: ${chapters.length} spaces, ${draft.gallery.length} photos, Mantra ${mantra.tables.length} tables${mantra.plan ? ' on its plan' : ''}, Basecamp ${cafe.tables.length}${cafe.plan ? ' on its plan' : ''}, ${draft.events.halls.length} halls.`);
console.log(`[basera] Studio: /studio/${PID}/site   Preview: /studio/${PID}/site/preview`);
process.exit(0); // the server modules it loads keep timers
