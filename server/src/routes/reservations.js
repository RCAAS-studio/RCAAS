/**
 * Table and room bookings (reservations.js and stays.js have the rules).
 * Public: what's free, and asking for a table or a room — no auth, so the
 * enquiry form's defences: a rate limit, a honeypot, a fill-time check,
 * capped fields, no HTML. Studio: the project's bookings of both kinds, and
 * confirming or declining them (the guest is emailed either way, if they
 * left an address).
 *
 *   GET   /api/sites/:id/booking                        public: the live table setup, or null (the tour asks)
 *   (every table route takes ?outlet= / { outlet }: one of the site's other dining places; none, the main one)
 *   GET   /api/sites/:id/availability?date=YYYY-MM-DD   public
 *   POST  /api/sites/:id/reservations                   public: { table | 'any', date, time, party, name, phone, email?, notes? }
 *   GET   /api/sites/:id/stays                          public: the live room setup, or null (the tour asks)
 *   GET   /api/sites/:id/stays/availability             public: the room calendar
 *   POST  /api/sites/:id/stays                          public: { room, checkin, checkout, guests, name, phone, email?, notes? }
 *   GET   /api/sites/:id/events                         public: the live halls, or null (the tour asks)
 *   GET   /api/sites/:id/events/availability            public: which halls are taken when
 *   POST  /api/sites/:id/events                         public: { hall, date, session, guests, occasion, name, phone, email?, notes? }
 *   POST  /api/sites/:id/requests                       public: Book now on a room, hall or table hotspot in the tour:
 *                                                        { space, hotspot, guests, date, checkout? | session?, occasion? | time?, name, phone, email?, notes? }
 *   GET   /api/sites/:id/requests/tables?space=&date=   public: when each table hotspot in a space is free that day
 *   GET   /api/sites/:id/requests/halls/calendar?space=&hotspot=   public: the parts of each day a hall hotspot is held, a year ahead
 *   POST  /api/sites/:id/waitlist                       public: { of: 'table', date, time?, party } or
 *                                                        { of: 'room', checkin, checkout, room?, party } or { of: 'hall', date, session,
 *                                                        hall? | space + hotspot, party }, and name, phone, email?
 *   GET   /api/sites/:id/reservations                   studio, and the client's staff: both kinds, and the waitlist
 *   PATCH /api/sites/:id/reservations/:rid              studio, and the client's staff: { status }
 *                                                        (a waitlist entry's: 'notified' tells them now, 'removed')
 *
 * Guests hear back by email and, where set up, by SMS or WhatsApp (notify.js).
 */
import express, { Router } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getProperty, getPublishedScene, listPublished } from '../store.js';
import { DATA_DIR, writeFileWhole } from '../dataDir.js';
import { engineBooked } from '../engine.js';
import { requireEditorSession } from '../middleware/auth.js';
import { visibleProject, staffProject } from './properties.js';
import { readSite, liveBooking, liveStays, publicStays, liveEvents, publicEvents, cleanSite } from './sites.js';
import { sendMail, teamRecipients, venueMail } from '../mailer.js';
import { record } from '../activity.js';
import {
  LIVE, STATUSES, addDays, atOutlet, availability, bestTable, bookableDates, readReservations, newReservation, nowIn, slotsFor, tableFree, withReservations
} from '../reservations.js';
import { hotspotRooms, nightsOf, roomHotspotBooked, roomsFree, roomsNeeded, stayCalendar, stayProblem } from '../stays.js';
import { SESSIONS, SESSION_LABEL, eventCalendar, eventProblem, hallFree, hallHotspotFree } from '../events.js';
import { WAIT_STATUSES, waitersWithSpace } from '../waitlist.js';
import { textGuest, validPhone, validEmail, PHONE_WRONG } from '../notify.js';
import { queueRetry, queueTexts } from '../outbox.js';
import { rateLimiter } from '../rateLimit.js';
import { siteLink, tourLink } from '../publicUrls.js';

export const reservationsRouter = Router();
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

const NO_BOOKING = { error: 'This place doesn’t take table bookings online.' };
const NO_STAYS = { error: 'This place doesn’t take room bookings online.' };
const NO_EVENTS = { error: 'This place doesn’t take event bookings online.' };

/** The project and its live booking setup (the published site's), or null. */
/** Which dining place a request is about: one of site.dining's ids, or '' (the main one). */
const outletOf = (v) => (typeof v === 'string' && /^[a-z0-9-]{1,24}$/i.test(v) ? v : '');

async function bookingOf(pid, outlet = '') {
  const p = await getProperty(pid);
  const cfg = p ? liveBooking((await readSite(p.id))?.published, outlet) : null;
  return cfg ? { p, cfg, outlet } : null;
}
async function staysOf(pid) {
  const p = await getProperty(pid);
  const cfg = p ? liveStays((await readSite(p.id))?.published) : null;
  return cfg ? { p, cfg } : null;
}
async function eventsOf(pid) {
  const p = await getProperty(pid);
  const cfg = p ? liveEvents((await readSite(p.id))?.published) : null;
  return cfg ? { p, cfg } : null;
}

// A project that switched reservations off (store.js FEATURES) takes none,
// whatever its website or hotspots still say: the reads every tour makes
// answer "none" as usual, and everything else a guest could send is refused.
// The studio's own list and status changes still work, for what came before.
const BOOKING_PATH = /^\/(booking|availability|stays|events|requests|waitlist|preview\/(availability|stays|events))(\/|$)/;
const NONE = { '/booking': { booking: null, places: [] }, '/stays': { stays: null }, '/events': { events: null } };
reservationsRouter.use('/:id', (req, res, next) => {
  // this router shares /api/sites with the website's: only booking paths are gated
  const guest = BOOKING_PATH.test(req.path) || (req.path === '/reservations' && req.method === 'POST');
  if (!guest) return next();
  getProperty(req.params.id).then((p) => {
    if (!p || p.features.reservations) return next();
    if (req.method === 'GET' && NONE[req.path]) return res.json(NONE[req.path]);
    res.status(404).json({ error: 'This place doesn’t take bookings online. Send an enquiry instead.' });
  }, next);
});

// Every tour asks whether its project takes table bookings, so "no" is an
// ordinary answer here, not a 404 that each visitor's browser logs as an error.
// With it, `places`: every dining place taking bookings (the main one first), for the tour's choice.
reservationsRouter.get('/:id/booking', wrap(async (req, res) => {
  const p = await getProperty(req.params.id);
  const published = p ? (await readSite(p.id))?.published : null;
  const places = [liveBooking(published), ...(published?.dining ?? []).map((o) => liveBooking(published, o.id))].filter(Boolean);
  res.json({ booking: liveBooking(published, outletOf(req.query.outlet)), places });
}));

// Free table times on a day, at the main or another dining place (?outlet=).
reservationsRouter.get('/:id/availability', wrap(async (req, res) => {
  await sendAvailability(req, res, await bookingOf(req.params.id, outletOf(req.query.outlet)));
}));

/** Studio preview: the draft's tables and hours, against the real bookings. Never books. */
reservationsRouter.get('/:id/preview/availability', requireEditorSession, wrap(async (req, res) => {
  const p = await visibleProject(req, res);
  if (!p) return;
  const outlet = outletOf(req.query.outlet);
  const cfg = liveBooking(cleanSite((await readSite(p.id))?.draft, p.id), outlet);
  await sendAvailability(req, res, cfg ? { p, cfg, outlet } : null);
}));

/** `b.list`: the bookings that hold these tables, when they aren't the place's own (the tour's table hotspots).
 *  `extra`: more to answer with. */
async function sendAvailability(req, res, b, extra = {}) {
  if (!b) return res.status(404).json(NO_BOOKING);
  const now = nowIn(b.cfg.timezone);
  const dates = bookableDates(b.cfg, now);
  const asked = typeof req.query.date === 'string' && dates.some((d) => d.date === req.query.date) ? req.query.date : null;
  // Unasked, the first day that still has a time left.
  const date = asked ?? dates.find((d) => slotsFor(b.cfg, d.date, now).length)?.date ?? now.date;
  const list = b.list ?? atOutlet(await readReservations(b.p.id), b.outlet);
  res.json({ today: now.date, dates, date, slots: availability(list, b.cfg, date, now), ...extra });
}

// Same as /booking: every tour asks, and "no rooms online" is an ordinary answer.
reservationsRouter.get('/:id/stays', wrap(async (req, res) => {
  const p = await getProperty(req.params.id);
  res.json({ stays: p ? await publicStays(p.id, (await readSite(p.id))?.published) : null });
}));

// Rooms left per night: the room booking calendar.
reservationsRouter.get('/:id/stays/availability', wrap(async (req, res) => {
  await sendCalendar(res, await staysOf(req.params.id));
}));

/** Studio preview: the draft's rooms, against the real bookings. Never books. */
reservationsRouter.get('/:id/preview/stays/availability', requireEditorSession, wrap(async (req, res) => {
  const p = await visibleProject(req, res);
  if (!p) return;
  const cfg = liveStays(cleanSite((await readSite(p.id))?.draft, p.id));
  await sendCalendar(res, cfg ? { p, cfg } : null);
}));

async function sendCalendar(res, b) {
  if (!b) return res.status(404).json(NO_STAYS);
  res.json(stayCalendar(await readReservations(b.p.id), b.cfg, nowIn(b.cfg.timezone).date));
}

// Same as /booking and /stays: every tour asks, and "no events online" is an ordinary answer.
reservationsRouter.get('/:id/events', wrap(async (req, res) => {
  const p = await getProperty(req.params.id);
  res.json({ events: p ? await publicEvents(p.id, (await readSite(p.id))?.published) : null });
}));

// Which halls are taken, and for which part of each day.
reservationsRouter.get('/:id/events/availability', wrap(async (req, res) => {
  const b = await eventsOf(req.params.id);
  if (!b) return res.status(404).json(NO_EVENTS);
  res.json(eventCalendar(await readReservations(b.p.id), b.cfg, nowIn(b.cfg.timezone).date));
}));

reservationsRouter.get('/:id/preview/events/availability', requireEditorSession, wrap(async (req, res) => {
  const p = await visibleProject(req, res);
  if (!p) return;
  const cfg = liveEvents(cleanSite((await readSite(p.id))?.draft, p.id));
  if (!cfg) return res.status(404).json(NO_EVENTS);
  res.json(eventCalendar(await readReservations(p.id), cfg, nowIn(cfg.timezone).date));
}));

const rateLimited = rateLimiter(Number(process.env.RESERVE_RATE_MAX) || 5); // per IP; tests raise it
const MIN_FILL_TIME_MS = 1200;
const LIMITS = { name: 100, phone: 30, email: 200, notes: 500 };
const text = (v) => String(v ?? '').replace(/[<>]/g, '').trim();

/**
 * Both booking forms' defences, then the guest's details. Answers the
 * request itself and returns null when it goes no further: too many from
 * this connection, a bot (answered as if it worked), or a field that's wrong.
 */
function guestFrom(req, res) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (rateLimited(ip)) { res.status(429).json({ error: 'Too many bookings from this connection. Try again shortly, or call us.' }); return null; }
  const body = req.body || {};
  const renderedAt = Number(body.formRenderedAt);
  if (text(body.website) || !renderedAt || Date.now() - renderedAt < MIN_FILL_TIME_MS) { res.json({ ok: true }); return null; }
  for (const [f, max] of Object.entries(LIMITS)) {
    if (text(body[f]).length > max) { res.status(400).json({ error: `${f} is too long — keep it under ${max} characters.` }); return null; }
  }
  const guest = { name: text(body.name), phone: text(body.phone), email: text(body.email), notes: text(body.notes), ip };
  if (!guest.name || !guest.phone) { res.status(400).json({ error: 'Add your name and phone, so we can confirm.' }); return null; }
  if (!validPhone(guest.phone)) { res.status(400).json({ error: PHONE_WRONG }); return null; }
  if (guest.email && !validEmail(guest.email)) { res.status(400).json({ error: 'That email address doesn’t look right.' }); return null; }
  if (typeof body.submissionId === 'string' && /^[a-f0-9]{32}$/.test(body.submissionId)) {
    // The random browser ID plus the exact request distinguish retries from later bookings.
    const fields = Object.fromEntries(Object.keys(body).sort().map(k => [k, body[k]]));
    guest.submissionKey = createHash('sha256').update(req.path).update(JSON.stringify(fields)).digest('hex');
  }
  return { body, guest };
}

function rejectDuplicate(list, guest) {
  if (guest.submissionKey && list.some(r => r.submissionKey === guest.submissionKey)) {
    throw Object.assign(new Error('This request has already been received. Please wait for the venue to respond.'), { status: 409 });
  }
}

/** Tell the project's people about a new request, after the guest has their answer; the result is kept on the booking. */
function tellTheTeam(p, r, subject, heading, rows) {
  (async () => {
    const lines = rows.filter(([, v]) => v).map(([k, v]) => `${`${k}:`.padEnd(10)}${v}`);
    const mail = {
      to: teamRecipients(p.leadEmails ?? []),
      subject: subject.slice(0, 180),
      text: [heading, '', ...lines, '', 'Confirm or decline it in the studio: the project’s Reservations.'].join('\n'),
      replyTo: r.email || undefined
    };
    const sent = await sendMail(mail);
    await withReservations(p.id, (list) => { const x = list.find((y) => y.id === r.id); if (x) x.delivery = { ...sent, at: new Date().toISOString() }; });
    await queueRetry('email', mail, sent, { pid: p.id, rid: r.id, field: 'delivery', key: null });
  })().catch((err) => console.warn('[reservations] email:', err.message));
}

const dayName = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const shortDay = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const venueOf = (p) => p.theme?.brand || p.title;

// A guest's table booking request from the website.
reservationsRouter.post('/:id/reservations', wrap(async (req, res) => {
  const g = guestFrom(req, res);
  if (!g) return;
  const { body, guest } = g;
  const b = await bookingOf(req.params.id, outletOf(body.outlet));
  if (!b) return res.status(404).json(NO_BOOKING);
  const { p, cfg, outlet } = b;
  const party = Number(body.party);
  if (!Number.isInteger(party) || party < 1) return res.status(400).json({ error: 'How many of you?' });
  if (party > cfg.maxParty) return res.status(400).json({ error: `For more than ${cfg.maxParty}, please call us.` });
  const date = String(body.date ?? ''), time = String(body.time ?? '');
  if (!slotsFor(cfg, date, nowIn(cfg.timezone)).includes(time)) return res.status(400).json({ error: 'That time can’t be booked. Pick another.' });
  const any = body.table === 'any';
  const chosen = any ? null : cfg.tables.find((t) => t.id === body.table);
  if (!any && !chosen) return res.status(400).json({ error: 'Pick a table on the plan.' });
  if (chosen && chosen.seats < party) return res.status(400).json({ error: `${chosen.label || 'That table'} seats ${chosen.seats}. Pick a bigger one.` });

  const r = await withReservations(p.id, (list) => {
    rejectDuplicate(list, guest);
    const here = atOutlet(list, outlet);
    const table = any ? bestTable(here, cfg, party, date, time) : tableFree(here, cfg, chosen.id, date, time) ? chosen : null;
    if (!table) return null;
    const made = newReservation({ table: table.id, tableLabel: table.label, date, time, party, ...(outlet ? { outlet, outletName: cfg.name } : {}), ...guest });
    list.push(made);
    return made;
  });
  if (!r) {
    return res.status(409).json({ error: any ? `No table for ${party} is free at ${time}. Try another time.` : 'Someone has just booked that table for then. Pick another table or time.' });
  }
  res.status(201).json({ ok: true, id: r.id, table: r.table, tableLabel: r.tableLabel, date, time, party });
  tellTheTeam(p, r, `Table request${outlet ? ` (${cfg.name})` : ''}: ${party} at ${time}, ${dayName(date)} — ${r.name}`, `New table request for ${venueOf(p)}${outlet ? `, ${cfg.name}` : ''}`,
    [['Name', r.name], ['Phone', r.phone], ['Email', r.email], ['Guests', party], ['Table', r.tableLabel || r.table],
      ['Day', dayName(date)], ['Time', time], ['Notes', r.notes]]);
}));

// A guest's room booking request from the website.
reservationsRouter.post('/:id/stays', wrap(async (req, res) => {
  const g = guestFrom(req, res);
  if (!g) return;
  const { body, guest } = g;
  const b = await staysOf(req.params.id);
  if (!b) return res.status(404).json(NO_STAYS);
  const { p, cfg } = b;
  const room = cfg.rooms.find((x) => x.id === body.room);
  if (!room) return res.status(400).json({ error: 'Pick a room.' });
  const stay = { checkin: String(body.checkin ?? ''), checkout: String(body.checkout ?? ''), guests: Number(body.guests) };
  const problem = stayProblem(cfg, room, stay, nowIn(cfg.timezone).date);
  if (problem) return res.status(400).json({ error: problem });
  const rooms = roomsNeeded(room, stay.guests);
  const nights = nightsOf(stay.checkin, stay.checkout).length;

  const r = await withReservations(p.id, (list) => {
    rejectDuplicate(list, guest);
    if (roomsFree(list, room, stay.checkin, stay.checkout) < rooms) return null;
    const made = newReservation({
      kind: 'stay', room: room.id, roomLabel: room.label, rooms, checkin: stay.checkin, checkout: stay.checkout, nights,
      party: stay.guests, date: stay.checkin, time: cfg.checkin, ...guest
    });
    list.push(made);
    return made;
  });
  if (!r) {
    return res.status(409).json({ error: rooms > 1 ? `There aren’t ${rooms} ${room.label} rooms free for all those nights. Try other dates or another room.` : `${room.label} isn’t free for all those nights. Try other dates or another room.` });
  }
  res.status(201).json({ ok: true, id: r.id, room: room.id, roomLabel: room.label, rooms, checkin: r.checkin, checkout: r.checkout, nights, guests: r.party });
  tellTheTeam(p, r, `Room request: ${room.label}, ${nights} night${nights === 1 ? '' : 's'} from ${shortDay(r.checkin)} — ${r.name}`,
    `New room request for ${venueOf(p)}`,
    [['Name', r.name], ['Phone', r.phone], ['Email', r.email], ['Room', rooms > 1 ? `${room.label} × ${rooms}` : room.label], ['Guests', r.party],
      ['Check-in', `${dayName(r.checkin)}, from ${cfg.checkin}`], ['Check-out', `${dayName(r.checkout)}, by ${cfg.checkout}`], ['Nights', nights], ['Notes', r.notes]]);
}));

// A guest's hall (event) booking request from the website.
reservationsRouter.post('/:id/events', wrap(async (req, res) => {
  const g = guestFrom(req, res);
  if (!g) return;
  const { body, guest } = g;
  const b = await eventsOf(req.params.id);
  if (!b) return res.status(404).json(NO_EVENTS);
  const { p, cfg } = b;
  const hall = cfg.halls.find((h) => h.id === body.hall);
  if (!hall) return res.status(400).json({ error: 'Pick a hall.' });
  const ask = { date: String(body.date ?? ''), session: String(body.session ?? ''), guests: Number(body.guests), occasion: text(body.occasion) };
  const problem = eventProblem(cfg, hall, ask, nowIn(cfg.timezone).date);
  if (problem) return res.status(400).json({ error: problem });

  const r = await withReservations(p.id, (list) => {
    rejectDuplicate(list, guest);
    if (!hallFree(list, hall.id, ask.date, ask.session)) return null;
    const made = newReservation(withUploadKey({
      kind: 'event', hall: hall.id, hallLabel: hall.label, date: ask.date, time: '', session: ask.session,
      party: ask.guests, occasion: ask.occasion, ...guest
    }));
    list.push(made);
    return made;
  });
  if (!r) return res.status(409).json({ error: `${hall.label} is already taken then (${SESSION_LABEL[ask.session].toLowerCase()}, ${shortDay(ask.date)}). Try another day or hall.` });
  // uploadKey: the guest may send their event plan for this booking (PUT …/attachment)
  res.status(201).json({ ok: true, id: r.id, uploadKey: r.uploadKey, hall: hall.id, hallLabel: hall.label, date: r.date, session: r.session, guests: r.party, occasion: r.occasion });
  tellTheTeam(p, r, `Event request: ${r.occasion}, ${r.party} guests, ${shortDay(r.date)} — ${r.name}`, `New event request for ${venueOf(p)}`,
    [['Name', r.name], ['Phone', r.phone], ['Email', r.email], ['Event', r.occasion], ['Guests', r.party], ['Hall', hall.label],
      ['Day', dayName(r.date)], ['When', SESSION_LABEL[r.session]], ['Notes', r.notes]]);
}));

/**
 * Book now on a room, hall or table hotspot (2026-09-30), with nothing else
 * set up: no website booking, no floor plan, no calendar. What the visitor
 * is booking comes from the published hotspot itself (its name, price,
 * deposit), never from the request. It lands with the other bookings, kind
 * 'request', for the team to confirm or decline. A room or hall request holds
 * nothing (the team knows their calendar). A table does: a dining room has
 * many tables, each its own hotspot, booked by the sitting like the website's
 * floor plan, on the hours under Website → Table booking (defaults if unset,
 * on or off), so one table is never asked for twice at one time.
 */
const BOOKABLE = ['room', 'hall', 'table'];
/** The table requests holding a space's tables, keyed like the floor plan's (`table`: the hotspot). */
const heldTables = (list, space) => list.filter((r) => r.kind === 'request' && r.of === 'table' && r.space === space && r.hotspot)
  .map((r) => ({ ...r, table: r.hotspot }));
/** A space's published tables (its table hotspots) on the table-booking hours. Not published yet
 *  (the studio trying its draft): the hours alone, no tables. Another project's space: null. */
async function tablesOf(pid, space) {
  const p = await getProperty(pid);
  if (!p || typeof space !== 'string' || !/^[a-z0-9-]+$/i.test(space)) return null;
  const snap = await getPublishedScene(space).catch(() => null);
  if (snap && snap.propertyId !== p.id) return null;
  const tables = (snap?.hotspots ?? []).filter((h) => h.type === 'table').map((h) => ({ id: h.id, seats: h.payload?.capacity ?? 0 }));
  return { p, space, cfg: { ...cleanSite((await readSite(p.id))?.published, p.id).booking, tables } };
}

// When each table in a space is free on a day (no names, nothing personal): the tour's Book now for tables.
// `tables`: the ones it knows; a table not among them (a draft's) has only the hours to go on.
reservationsRouter.get('/:id/requests/tables', wrap(async (req, res) => {
  const t = await tablesOf(req.params.id, req.query.space);
  await sendAvailability(req, res, t && { ...t, list: heldTables(await readReservations(t.p.id), t.space) },
    { tables: t?.cfg.tables.map((x) => x.id) ?? [] });
}));

// Which parts of a day a hall hotspot is already asked for (nothing personal): the tour's Book now
// strikes them out, the way the website's hall booking does.
reservationsRouter.get('/:id/requests/halls', wrap(async (req, res) => {
  const p = await getProperty(req.params.id);
  const { space, hotspot, date } = req.query;
  if (!p || typeof space !== 'string' || !/^[a-z0-9-]+$/i.test(space) || typeof hotspot !== 'string' || !DATE.test(String(date ?? ''))) {
    return res.status(400).json({ error: 'Which hall, and which day?' });
  }
  const list = await readReservations(p.id);
  res.json({ date, taken: SESSIONS.filter((s) => !hallHotspotFree(list, space, hotspot, date, s)) });
}));

// A hall hotspot's next year at a glance (2026-11-01), for its card's calendar: the parts of each day
// held (as the website's event calendar gives them), nothing personal.
reservationsRouter.get('/:id/requests/halls/calendar', wrap(async (req, res) => {
  const p = await getProperty(req.params.id);
  const { space, hotspot } = req.query;
  if (!p || typeof space !== 'string' || !/^[a-z0-9-]+$/i.test(space) || typeof hotspot !== 'string') {
    return res.status(400).json({ error: 'Which hall?' });
  }
  const today = nowIn(cleanSite((await readSite(p.id))?.published, p.id).booking.timezone).date;
  const first = addDays(today, 1), last = addDays(today, 365);
  const taken = {};
  for (const r of await readReservations(p.id)) {
    if (r.kind !== 'request' || r.of !== 'hall' || r.space !== space || r.hotspot !== hotspot || !LIVE.includes(r.status)) continue;
    if (r.date < first || r.date > last) continue;
    const day = (taken[r.date] ??= []);
    if (!day.includes(r.session)) day.push(r.session);
  }
  res.json({ first, last, taken });
}));
/** A project's published room hotspot, or null. */
async function roomHotspot(p, space, hotspot) {
  if (!p || typeof space !== 'string' || !/^[a-z0-9-]+$/i.test(space) || typeof hotspot !== 'string') return null;
  const snap = await getPublishedScene(space).catch(() => null);
  return snap && snap.propertyId === p.id ? (snap.hotspots ?? []).find((h) => h.id === hotspot && h.type === 'room') ?? null : null;
}
/** The nights of a stay a room hotspot can't be had (sorted): booked here (stays.js roomHotspotBooked),
 *  or taken in the hotel's own engine when the hotspot names one (engine.js). `engine` false: it couldn't say. */
async function roomBooked(p, space, hs, stay) {
  const nights = nightsOf(stay.checkin, stay.checkout);
  const here = roomHotspotBooked(await readReservations(p.id), space, hs.id, hotspotRooms(hs));
  const there = hs.payload?.availabilityUrl ? await engineBooked(hs.payload.availabilityUrl, stay) : [];
  return { booked: nights.filter((n) => here.has(n) || there?.includes(n)), engine: there !== null };
}

// Which nights of a stay a room hotspot is booked (nothing personal): the tour's Book now strikes them out.
reservationsRouter.get('/:id/requests/rooms', wrap(async (req, res) => {
  const p = await getProperty(req.params.id);
  const { space, hotspot, checkin, checkout } = req.query;
  if (!DATE.test(String(checkin ?? '')) || !DATE.test(String(checkout ?? '')) || nightsOf(checkin, checkout).length > 60) {
    return res.status(400).json({ error: 'Which room, and which nights?' });
  }
  const hs = await roomHotspot(p, space, hotspot);
  if (!hs) return res.status(404).json({ error: 'This room can’t be booked here.' });
  res.json(await roomBooked(p, space, hs, { checkin, checkout, guests: Number(req.query.guests) || 1 }));
}));

// a real day on the calendar: 2027-02-30 or month 13 has the shape but no day, and would break the day sums
const DATE = { test: (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`)) && new Date(`${d}T12:00:00Z`).toISOString().startsWith(d) };
// a hall hotspot holds what the studio typed, seated or standing, whichever is more; unset, any number
const hallTooSmall = (hs, party) => {
  const most = Math.max(Number(hs.payload?.capacity) || 0, Number(hs.payload?.standing) || 0);
  return most && party > most ? `${words(hs.label, 80) || 'This hall'} holds up to ${most}. For more, please call us.` : '';
};
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const words = (v, n) => (typeof v === 'string' ? v.replace(/[<>]/g, '').trim().slice(0, n) : '');
/** A booking request's when, in words: the nights, the part of the day, or the time. */
const requestWhen = (r) => r.of === 'room' ? `${shortDay(r.checkin)} → ${shortDay(r.checkout)} (${r.nights} night${r.nights === 1 ? '' : 's'})`
  : r.of === 'hall' ? `${shortDay(r.date)}, ${SESSION_LABEL[r.session]?.toLowerCase() ?? ''}`
    : `${shortDay(r.date)} at ${r.time}`;

// Book now on a table, room or hall hotspot in the tour. Tables and halls refuse a clash (409).
reservationsRouter.post('/:id/requests', wrap(async (req, res) => {
  const g = guestFrom(req, res);
  if (!g) return;
  const { body, guest } = g;
  const p = await getProperty(req.params.id);
  const space = typeof body.space === 'string' && /^[a-z0-9-]+$/i.test(body.space) ? body.space : '';
  const snap = p && space ? await getPublishedScene(space).catch(() => null) : null;
  const hs = snap && snap.propertyId === p.id ? (snap.hotspots ?? []).find((h) => h.id === body.hotspot && BOOKABLE.includes(h.type)) : null;
  if (!hs) return res.status(404).json({ error: 'This can’t be booked here. Send an enquiry instead.' });

  // the table-booking hours (and the place's clock), set up or not
  const hours = cleanSite((await readSite(p.id))?.published, p.id).booking;
  const now = nowIn(hours.timezone);
  const guests = Number(body.guests);
  if (!Number.isInteger(guests) || guests < 1 || guests > 5000) return res.status(400).json({ error: 'How many guests?' });
  const date = String(body.date ?? '');
  let when;
  if (hs.type === 'room') {
    const checkout = String(body.checkout ?? '');
    if (!DATE.test(date) || !DATE.test(checkout)) return res.status(400).json({ error: 'Pick your check-in and check-out dates.' });
    if (date < now.date) return res.status(400).json({ error: 'Check-in can’t be in the past.' });
    const nights = nightsOf(date, checkout).length;
    if (nights < 1) return res.status(400).json({ error: 'Check-out has to be at least a day after check-in.' });
    if (nights > 60) return res.status(400).json({ error: 'For more than 60 nights, please call us.' });
    const { booked } = await roomBooked(p, snap.id, hs, { checkin: date, checkout, guests });
    if (booked.length) return res.status(409).json({ error: `This room is booked on ${booked.map(shortDay).join(', ')}. Pick other dates.`, booked });
    when = { checkin: date, checkout, nights, time: '' };
  } else if (hs.type === 'hall') {
    if (!DATE.test(date) || date <= now.date) return res.status(400).json({ error: 'Pick a day from tomorrow on. For today, please call us.' });
    if (!SESSIONS.includes(body.session)) return res.status(400).json({ error: 'Daytime, evening or the whole day?' });
    if (hallTooSmall(hs, guests)) return res.status(400).json({ error: hallTooSmall(hs, guests) });
    when ={ session: body.session, occasion: words(body.occasion, 40) || 'Event', time: '' };
  } else {
    const time = String(body.time ?? '');
    if (!DATE.test(date) || date < now.date) return res.status(400).json({ error: 'Pick the day.' });
    if (!HM.test(time)) return res.status(400).json({ error: 'Pick a time.' });
    const slots = slotsFor(hours, date, now);
    if (!slots.length) return res.status(400).json({ error: 'We don’t take bookings for that day. Pick another.' });
    if (!slots.includes(time)) return res.status(400).json({ error: 'Pick one of the times shown.' });
    const seats = hs.payload?.capacity;
    if (seats && guests > seats) return res.status(400).json({ error: `This table seats ${seats}. Pick a bigger one.` });
    when = { time };
  }

  const pl = hs.payload ?? {};
  const r = await withReservations(p.id, (list) => {
    rejectDuplicate(list, guest);
    // checked in the queue: two guests can't both get the same table at the same time, or the same hall for the same part of a day
    if (hs.type === 'table' && !tableFree(heldTables(list, snap.id), hours, hs.id, date, when.time)) return null;
    if (hs.type === 'hall' && !hallHotspotFree(list, snap.id, hs.id, date, when.session)) return null;
    if (hs.type === 'room' && nightsOf(date, when.checkout).some((n) => roomHotspotBooked(list, snap.id, hs.id, hotspotRooms(hs)).has(n))) return null;
    const fields = {
      kind: 'request', of: hs.type, item: words(hs.label, 80) || hs.type, space: snap.id, spaceTitle: words(snap.title, 80), hotspot: hs.id,
      date, party: guests, price: words(pl.price, 40), deposit: words(pl.deposit, 60), ...when, ...guest
    };
    const made = newReservation(hs.type === 'hall' ? withUploadKey(fields) : fields);
    list.push(made);
    return made;
  });
  if (!r) {
    return res.status(409).json({ error: hs.type === 'hall'
      ? 'This hall is already asked for at that time of day. Pick another day, or the other half of the day.'
      : hs.type === 'room' ? 'Someone has just asked for this room on those nights. Pick other dates.'
        : 'Someone has just asked for this table at that time. Pick another time or table.' });
  }
  res.status(201).json({ ok: true, id: r.id, ...(r.uploadKey ? { uploadKey: r.uploadKey } : {}) });
  tellTheTeam(p, r, `Booking request: ${r.item}, ${requestWhen(r)} — ${r.name}`, `New booking request for ${venueOf(p)}, from the 3D tour (${r.spaceTitle})`,
    [['Name', r.name], ['Phone', r.phone], ['Email', r.email], ['Booking', r.item], ['When', requestWhen(r)], ['Guests', r.party],
      ['Event', r.occasion], ['Price', r.price], ['Deposit', r.deposit], ['Notes', r.notes]]);
}));

// Join the waitlist for a full day; the guest is told when a place frees up.
reservationsRouter.post('/:id/waitlist', wrap(async (req, res) => {
  const g = guestFrom(req, res);
  if (!g) return;
  const { body, guest } = g;
  const p = await getProperty(req.params.id);
  const published = p ? (await readSite(p.id))?.published : null;
  const party = Number(body.party);
  let entry;
  if (body.of === 'room') {
    const cfg = liveStays(published);
    if (!cfg) return res.status(404).json(NO_STAYS);
    const room = body.room ? cfg.rooms.find((x) => x.id === body.room) : null;
    if (body.room && !room) return res.status(400).json({ error: 'Pick a room.' });
    const stay = { checkin: String(body.checkin ?? ''), checkout: String(body.checkout ?? ''), guests: party };
    // With no room named, any room will do: only the dates and the party are checked.
    const problem = stayProblem(cfg, room ?? { label: 'A room', sleeps: 40, units: 1 }, stay, nowIn(cfg.timezone).date);
    if (problem) return res.status(400).json({ error: problem });
    entry = { of: 'room', room: room?.id ?? '', roomLabel: room?.label ?? '', date: stay.checkin, checkout: stay.checkout,
      nights: nightsOf(stay.checkin, stay.checkout).length, time: cfg.checkin, party };
  } else if (body.of === 'hall') {
    // a hall's part of a day (2026-11-01): a hall hotspot in the tour (space + hotspot), or the website's hall
    const date = String(body.date ?? ''), session = body.session;
    if (body.space || body.hotspot) {
      const snap = p ? await getPublishedScene(String(body.space ?? '')).catch(() => null) : null;
      const hs = snap && snap.propertyId === p.id ? (snap.hotspots ?? []).find((h) => h.id === body.hotspot && h.type === 'hall') : null;
      if (!hs) return res.status(404).json({ error: 'Pick one of the halls.' });
      const today = nowIn(cleanSite(published, p.id).booking.timezone).date;
      if (!DATE.test(date) || date <= today) return res.status(400).json({ error: 'Pick a day from tomorrow on. For today, please call us.' });
      if (!SESSIONS.includes(session)) return res.status(400).json({ error: 'Daytime, evening or the whole day?' });
      if (!Number.isInteger(party) || party < 1 || party > 5000) return res.status(400).json({ error: 'How many guests?' });
      if (hallTooSmall(hs, party)) return res.status(400).json({ error: hallTooSmall(hs, party) });
      entry = { of: 'hall', space: snap.id, hotspot: hs.id, hallLabel: words(hs.label, 80) || 'The hall', date, session, time: '', party };
    } else {
      const b = await eventsOf(req.params.id);
      if (!b) return res.status(404).json(NO_EVENTS);
      const hall = b.cfg.halls.find((h) => h.id === body.hall);
      if (!hall) return res.status(400).json({ error: 'Pick a hall.' });
      const problem = eventProblem(b.cfg, hall, { date, session, guests: party, occasion: b.cfg.kinds[0] }, nowIn(b.cfg.timezone).date);
      if (problem) return res.status(400).json({ error: problem });
      entry = { of: 'hall', hall: hall.id, hallLabel: hall.label, date, session, time: '', party };
    }
  } else {
    const outlet = outletOf(body.outlet);
    const cfg = liveBooking(published, outlet);
    if (!cfg) return res.status(404).json(NO_BOOKING);
    if (!Number.isInteger(party) || party < 1) return res.status(400).json({ error: 'How many of you?' });
    if (party > cfg.maxParty) return res.status(400).json({ error: `For more than ${cfg.maxParty}, please call us.` });
    const date = String(body.date ?? ''), time = String(body.time ?? '');
    const now = nowIn(cfg.timezone);
    if (!bookableDates(cfg, now).some((d) => d.date === date && !d.closed)) return res.status(400).json({ error: 'That day can’t be booked.' });
    if (time && !slotsFor(cfg, date, now).includes(time)) return res.status(400).json({ error: 'That time can’t be booked.' });
    entry = { of: 'table', date, time, party, ...(outlet ? { outlet, outletName: cfg.name } : {}) };
  }
  const w = await withReservations(p.id, (list) => {
    rejectDuplicate(list, guest);
    const made = newReservation({ kind: 'wait', ...entry, ...guest, status: 'waiting' });
    list.push(made);
    return made;
  });
  res.status(201).json({ ok: true, id: w.id });
}));

const noIp = ({ ip, uploadKey, uploadUntil, submissionKey, ...r }) => r;

/** What a waiting guest is told when a place may have opened up: by text, and by email if they left one. */
function tellWaiter(p, w) {
  const venue = venueOf(p);
  const what = w.of === 'room'
    ? `${w.roomLabel || 'a room'} from ${shortDay(w.date)} to ${shortDay(w.checkout)}`
    : w.of === 'hall' ? `${w.hallLabel || 'the hall'} on ${shortDay(w.date)} (${SESSION_LABEL[w.session]?.toLowerCase() ?? ''})`
      : `a table for ${w.party} on ${shortDay(w.date)}${w.time ? ` at ${w.time}` : ''}`;
  // a hall hotspot's guest goes back to its space in the tour; everyone else to the website's section
  const link = w.of === 'hall' && w.hotspot ? tourLink(p.id, w.space)
    : `${siteLink(p.id)}#${w.of === 'room' ? 'stay' : w.of === 'hall' ? 'events' : `reserve${w.outlet ? `-${w.outlet}` : ''}`}`;
  const text = `${venue}: good news, ${what} may now be free. Book it before someone else does: ${link}`;
  const mail = w.email ? { to: [w.email], subject: `A place may be free at ${venue}`, text: `Hello ${w.name},\n\n${text}\n\n${venue}`, ...venueMail(p) } : null;
  const ref = { pid: p.id, rid: w.id, field: 'noticeDelivery' };
  Promise.all([textGuest(w.phone, text), mail ? sendMail(mail) : null]).then(async ([texted, mailed]) => {
    await withReservations(p.id, (list) => {
      const x = list.find((y) => y.id === w.id);
      if (x) x.noticeDelivery = { ...texted, ...(mailed ? { email: mailed } : {}), at: new Date().toISOString() };
    });
    await queueTexts(texted, w.phone, text, ref);
    if (mail) await queueRetry('email', mail, mailed, { ...ref, key: 'email' });
  }).catch((err) => console.warn('[waitlist] notice:', err.message));
}

// The Reservations inbox: every booking and waitlist entry (the team, or the project's staff).
reservationsRouter.get('/:id/reservations', requireEditorSession, wrap(async (req, res) => {
  const p = await staffProject(req, res);
  if (!p) return;
  const published = (await readSite(p.id))?.published;
  const booking = published?.booking ?? null;
  const stays = published?.stays ?? null;
  const events = published?.events ?? null;
  const dining = published?.dining ?? [];
  const list = (await readReservations(p.id)).map(noIp).sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const timezones = [booking?.timezone, stays?.timezone, events?.timezone, ...dining.map(o => o.booking?.timezone), 'Asia/Kathmandu'].filter(Boolean);
  const datesByZone = Object.fromEntries([...new Set(timezones)].map(zone => [zone, nowIn(zone).date]));
  const timezone = (booking?.on && booking.timezone) || (stays?.on && stays.timezone) || (events?.on && events.timezone) || 'Asia/Kathmandu';
  res.set('Cache-Control', 'private, no-store').json({ reservations: list, booking, stays, events, dining, hotspots: await bookableHotspots(p.id), today: datesByZone[timezone], datesByZone });
}));

/** The project's published room, hall and table hotspots, for "Mark as booked". */
async function bookableHotspots(pid) {
  const out = [];
  for (const s of (await listPublished()).filter((x) => x.propertyId === pid)) {
    const snap = await getPublishedScene(s.id).catch(() => null);
    for (const h of snap?.hotspots ?? []) {
      if (BOOKABLE.includes(h.type)) out.push({ space: s.id, spaceTitle: s.title, hotspot: h.id, label: h.label || h.type, of: h.type });
    }
  }
  return out;
}

/**
 * The team marks a room, hall or table booked (2026-10-26; tables 2026-10-27), so visitors
 * see it taken: a confirmed booking with nobody's details (`blocked`), held
 * like any other, which Cancel frees again. A room, hall or table hotspot in the tour
 * (`space` + `hotspot`), or the website's hall (`hall`) or room type (`room`).
 */
reservationsRouter.post('/:id/reservations/mark', requireEditorSession, wrap(async (req, res) => {
  const p = await staffProject(req, res);
  if (!p) return;
  const b = req.body ?? {};
  const published = (await readSite(p.id))?.published;
  const note = words(b.note, 120);
  const team = { name: 'Booked (marked by the team)', phone: '', email: '', notes: note, blocked: true, status: 'confirmed' };
  let made;
  const nightsOk = DATE.test(String(b.checkin ?? '')) && DATE.test(String(b.checkout ?? '')) && nightsOf(b.checkin, b.checkout).length >= 1 && nightsOf(b.checkin, b.checkout).length <= 366;
  if (b.space && b.hotspot) {
    const snap = await getPublishedScene(String(b.space)).catch(() => null);
    const hs = snap && snap.propertyId === p.id ? (snap.hotspots ?? []).find((h) => h.id === b.hotspot && BOOKABLE.includes(h.type)) : null;
    if (!hs) return res.status(404).json({ error: 'Pick one of the published rooms, halls or tables.' });
    const at = { kind: 'request', of: hs.type, item: words(hs.label, 80) || hs.type, space: snap.id, spaceTitle: words(snap.title, 80), hotspot: hs.id, party: 0, time: '' };
    if (hs.type === 'room') {
      if (!nightsOk) return res.status(400).json({ error: 'Pick the first night and the day it frees up.' });
      made = (list) => (nightsOf(b.checkin, b.checkout).some((n) => roomHotspotBooked(list, snap.id, hs.id, hotspotRooms(hs)).has(n)) ? null
        : { ...at, date: b.checkin, checkin: b.checkin, checkout: b.checkout, nights: nightsOf(b.checkin, b.checkout).length });
    } else if (hs.type === 'table') {
      // a sitting on the table-booking hours, checked as a guest's request is
      const hours = cleanSite(published, p.id).booking;
      if (!DATE.test(String(b.date ?? '')) || !slotsFor(hours, b.date, nowIn(hours.timezone)).includes(b.time)) {
        return res.status(400).json({ error: 'Pick the day and one of the times.' });
      }
      made = (list) => (tableFree(heldTables(list, snap.id), hours, hs.id, b.date, b.time) ? { ...at, date: b.date, time: b.time } : null);
    } else {
      if (!DATE.test(String(b.date ?? '')) || !SESSIONS.includes(b.session)) return res.status(400).json({ error: 'Pick the day and the part of it.' });
      made = (list) => (hallHotspotFree(list, snap.id, hs.id, b.date, b.session) ? { ...at, date: b.date, session: b.session, occasion: 'Booked' } : null);
    }
  } else if (b.hall) {
    const hall = published?.events?.halls?.find((h) => h.id === b.hall);
    if (!hall) return res.status(404).json({ error: 'Pick one of the website’s halls.' });
    if (!DATE.test(String(b.date ?? '')) || !SESSIONS.includes(b.session)) return res.status(400).json({ error: 'Pick the day and the part of it.' });
    made = (list) => (hallFree(list, hall.id, b.date, b.session)
      ? { kind: 'event', hall: hall.id, hallLabel: hall.label, date: b.date, session: b.session, time: '', party: 0, occasion: 'Booked' } : null);
  } else if (b.room) {
    const room = published?.stays?.rooms?.find((r) => r.id === b.room);
    if (!room) return res.status(404).json({ error: 'Pick one of the website’s room types.' });
    if (!nightsOk) return res.status(400).json({ error: 'Pick the first night and the day it frees up.' });
    made = (list) => (roomsFree(list, room, b.checkin, b.checkout) >= 1
      ? { kind: 'stay', room: room.id, roomLabel: room.label, rooms: 1, date: b.checkin, checkin: b.checkin, checkout: b.checkout, nights: nightsOf(b.checkin, b.checkout).length, time: '', party: 0 } : null);
  } else {
    return res.status(400).json({ error: 'Pick a room, hall or table.' });
  }
  const r = await withReservations(p.id, (list) => {
    const fields = made(list);
    if (!fields) return null;
    const x = newReservation({ ...fields, ...team });
    list.push(x);
    return x;
  });
  if (!r) return res.status(409).json({ error: 'Something is already booked then. Look at the list, or pick other dates.' });
  await record(req, p.id, `marked ${r.item || r.hallLabel || r.roomLabel} booked`, r.date);
  res.status(201).json(noIp(r));
}));

/**
 * A guest's plan for an event (2026-10-26): a PDF or Word file sent with a hall
 * booking, so they needn't type it all in the notes. Kept privately, beside the
 * bookings (never with the public assets), for the team to download. The guest
 * can send it only for the booking they just made, with the one-time key that
 * booking answered with, within 30 minutes; one file, 10 MB at most.
 */
const ATTACH_MAX = 10 * 1024 * 1024;
const attachDir = (pid) => path.join(DATA_DIR, 'attachments', pid);
const DOC_TYPES = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword' };
/** What the file is, by its first bytes (not its name): PDF, Word (.docx is a zip) or old Word. */
function docKind(buf) {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) && buf.includes('word/')) return 'docx';
  if (buf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'doc';
  return null;
}
/** A hall booking's one-time upload key, returned to the guest who made it. */
const withUploadKey = (fields) => ({ ...fields, uploadKey: randomBytes(18).toString('base64url'), uploadUntil: Date.now() + 30 * 60 * 1000 });

// The guest sends their event plan for the hall booking they just made.
reservationsRouter.put('/:id/reservations/:rid/attachment', express.raw({ type: () => true, limit: ATTACH_MAX }), wrap(async (req, res) => {
  if (rateLimited(req.ip || 'unknown')) return res.status(429).json({ error: 'Too many uploads from this connection. Try again shortly.' });
  const p = await getProperty(req.params.id);
  const key = String(req.query.key ?? '');
  const body = req.body;
  const kind = Buffer.isBuffer(body) && body.length ? docKind(body) : null;
  if (!kind) return res.status(415).json({ error: 'Send a PDF or a Word file.' });
  const name = String(req.get('x-file-name') ?? '').replace(/[^\p{L}\p{N} ._()-]/gu, '').trim().slice(0, 100) || `plan.${kind}`;
  if (!p || !/^[\w-]{1,64}$/.test(req.params.rid)) return res.status(404).json({ error: 'That booking can’t take a file.' });
  const r = await withReservations(p.id, (list) => {
    const x = list.find((y) => y.id === req.params.rid);
    if (!x?.uploadKey || x.uploadKey.length !== key.length || !timingSafeEqual(Buffer.from(x.uploadKey), Buffer.from(key)) || Date.now() > x.uploadUntil) return null;
    delete x.uploadKey;
    delete x.uploadUntil;
    x.attachment = { name, type: kind, bytes: body.length };
    return { ...x };
  });
  if (!r) return res.status(404).json({ error: 'That booking can’t take a file any more. Send it by email instead.' });
  await fs.mkdir(attachDir(p.id), { recursive: true });
  await writeFileWhole(path.join(attachDir(p.id), `${r.id}.${kind}`), body);
  res.json({ ok: true, attachment: r.attachment });
}), (err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That file is over 10 MB. Send a smaller one, or email it.' });
  next(err);
});

// The team downloads a guest's event plan.
reservationsRouter.get('/:id/reservations/:rid/attachment', requireEditorSession, wrap(async (req, res) => {
  const p = await staffProject(req, res);
  if (!p) return;
  const r = (await readReservations(p.id)).find((x) => x.id === req.params.rid);
  if (!r?.attachment || !DOC_TYPES[r.attachment.type]) return res.status(404).json({ error: 'No file with that booking.' });
  const buf = await fs.readFile(path.join(attachDir(p.id), `${r.id}.${r.attachment.type}`)).catch(() => null);
  if (!buf) return res.status(404).json({ error: 'No file with that booking.' });
  res.set({
    'Content-Type': DOC_TYPES[r.attachment.type],
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.attachment.name)}`,
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Cache-Control': 'private, no-store'
  }).send(buf);
}));

// Confirm, decline, cancel or reopen a booking, re-checked so it can't double-book; tells the guest.
reservationsRouter.patch('/:id/reservations/:rid', requireEditorSession, wrap(async (req, res) => {
  const p = await staffProject(req, res);
  if (!p) return;
  const status = req.body?.status;
  if (![...STATUSES, ...WAIT_STATUSES].includes(status)) {
    return res.status(400).json({ error: `status must be one of ${STATUSES.join(', ')} (a booking), or ${WAIT_STATUSES.join(', ')} (a waitlist entry).` });
  }
  const published = (await readSite(p.id))?.published;
  // a table booking's own dining place's setup
  const cfgOf = (o) => (o ? published?.dining?.find((d) => d.id === o)?.booking : published?.booking) ?? { stay: 90 };
  // a room hotspot's request: how many rooms its published hotspot stands for
  const pre = (await readReservations(p.id)).find((y) => y.id === req.params.rid);
  const rooms = pre?.kind === 'request' && pre.of === 'room'
    ? hotspotRooms((await getPublishedScene(pre.space).catch(() => null))?.hotspots?.find((h) => h.id === pre.hotspot)) : 1;
  // a hotspot's Book now: its table at that sitting, its hall for that part of the day, its room on nights
  // with a room left (as the requests route checks them)
  const requestFree = (others, x) => x.of === 'table'
    ? tableFree(heldTables(others, x.space), cleanSite(published, p.id).booking, x.hotspot, x.date, x.time)
    : x.of === 'hall' ? hallHotspotFree(others, x.space, x.hotspot, x.date, x.session)
      : !nightsOf(x.checkin, x.checkout).some((n) => roomHotspotBooked(others, x.space, x.hotspot, rooms).has(n));
  let freed = [];
  const r = await withReservations(p.id, (list) => {
    const x = list.find((y) => y.id === req.params.rid);
    if (!x) return null;
    if ((x.kind === 'wait') !== WAIT_STATUSES.includes(status)) return { wrong: true, kind: x.kind };
    // Taking back a declined or cancelled booking must not double-book its table or room.
    // (confirming a room hotspot's request is checked too: requests from before 2026-11-01 held nothing while waiting)
    if ((LIVE.includes(status) && !LIVE.includes(x.status)) || (status === 'confirmed' && x.status !== 'confirmed' && x.kind === 'request' && x.of === 'room')) {
      const others = list.filter((y) => y !== x);
      const room = published?.stays?.rooms?.find((y) => y.id === x.room);
      const free = x.kind === 'request' ? requestFree(others, x)
        : x.kind === 'stay' ? !!room && roomsFree(others, room, x.checkin, x.checkout) >= x.rooms
        : x.kind === 'event' ? hallFree(others, x.hall, x.date, x.session)
          : tableFree(atOutlet(others, x.outlet), cfgOf(x.outlet), x.table, x.date, x.time);
      if (!free) return { taken: x.kind === 'stay' || x.of === 'room' ? 'room' : x.kind === 'event' || x.of === 'hall' ? 'hall' : 'table' };
    }
    const was = x.status;
    x.status = status;
    x.updatedAt = new Date().toISOString();
    // A table or room let go: whoever on the waitlist could now book is told, and marked told.
    if (LIVE.includes(was) && !LIVE.includes(status)) {
      freed = waitersWithSpace(list, (o) => liveBooking(published, o), liveStays(published));
      for (const w of freed) Object.assign(w, { status: 'notified', notifiedAt: x.updatedAt, updatedAt: x.updatedAt });
      freed = freed.map((w) => ({ ...w }));
    }
    if (x.kind === 'wait' && status === 'notified') x.notifiedAt = x.updatedAt;
    return { ...x };
  });
  if (!r) return res.status(404).json({ error: 'That booking does not exist.' });
  if (r.wrong) {
    return res.status(400).json({ error: r.kind === 'wait'
      ? 'A waitlist entry can be notified or removed.' : 'A booking can be confirmed, declined, cancelled or reopened.' });
  }
  if (r.kind === 'wait') {
    await record(req, p.id, status === 'notified' ? 'told a waiting guest a place may be free' : status === 'removed' ? 'took a guest off the waitlist' : 'put a guest back on the waitlist', r.name);
    res.json(noIp(r));
    if (status === 'notified') tellWaiter(p, r);
    return;
  }
  if (r.taken) {
    return res.status(409).json({ error: r.taken === 'room'
      ? 'That room has been booked for some of those nights since. Offer the guest other dates.'
      : r.taken === 'hall' ? 'That hall has been booked for then since. Offer the guest another day or hall.'
        : 'That table has been booked for then since. Offer the guest another time.' });
  }
  const stay = r.kind === 'stay', event = r.kind === 'event', asked = r.kind === 'request';
  const what = stay ? `${r.name}, ${r.roomLabel}, ${dayName(r.checkin)} for ${r.nights} night${r.nights === 1 ? '' : 's'}`
    : event ? `${r.name}, ${r.occasion} in ${r.hallLabel}, ${dayName(r.date)}`
      : asked ? `${r.name}, ${r.item}, ${requestWhen(r)}` : `${r.name}, ${dayName(r.date)} ${r.time}`;
  await record(req, p.id, `${status === 'requested' ? 'reopened' : status} ${asked ? 'a' : event ? 'an event' : stay ? 'a room' : 'a table'} booking${asked ? ' request' : ''}`, what);
  res.json({ ...noIp(r), waitlistTold: freed.length });
  for (const w of freed) tellWaiter(p, w);

  // The guest hears back: by text where set up, and by email if they left one.
  if (!['confirmed', 'declined'].includes(status)) return;
  const venue = venueOf(p);
  let mail;
  if (asked) {
    mail = status === 'confirmed'
      ? { subject: `Your booking at ${venue} is confirmed`, text: `Hello ${r.name},\n\nYour booking is confirmed: ${r.item}, ${requestWhen(r)}, for ${r.party}.${r.deposit ? `\nDeposit: ${r.deposit}. We’ll tell you how to pay it.` : ''}\n\nSee you then,\n${venue}` }
      : { subject: `About your booking at ${venue}`, text: `Hello ${r.name},\n\nSorry, we can’t offer ${r.item} for ${requestWhen(r)}. Reply to this email or call us, and we’ll find you something else.\n\n${venue}` };
  } else if (event) {
    const when = `${dayName(r.date)} (${SESSION_LABEL[r.session].toLowerCase()})`;
    mail = status === 'confirmed'
      ? { subject: `Your event at ${venue} is confirmed`, text: `Hello ${r.name},\n\nYour ${r.occasion.toLowerCase()} for ${r.party} in ${r.hallLabel} on ${when} is confirmed. We’ll be in touch about the details.\n\n${venue}` }
      : { subject: `About your event at ${venue}`, text: `Hello ${r.name},\n\nSorry, ${r.hallLabel} isn’t free on ${when}. Other days or halls may be:\n${siteLink(p.id)}#events\n\n${venue}` };
  } else if (stay) {
    const rooms = r.rooms > 1 ? `${r.rooms} × ${r.roomLabel}` : r.roomLabel;
    const when = `${dayName(r.checkin)} to ${dayName(r.checkout)}`;
    mail = status === 'confirmed'
      ? { subject: `Your stay at ${venue} is confirmed`, text: `Hello ${r.name},\n\nYour stay is confirmed: ${rooms}, ${when} (${r.nights} night${r.nights === 1 ? '' : 's'}) for ${r.party}.\n\nSee you then,\n${venue}` }
      : { subject: `About your stay at ${venue}`, text: `Hello ${r.name},\n\nSorry, we can’t offer ${r.roomLabel} from ${when}. Other dates or rooms may be free:\n${siteLink(p.id)}#stay\n\n${venue}` };
  } else {
    const when = `${dayName(r.date)} at ${r.time}`;
    mail = status === 'confirmed'
      ? { subject: `Your table at ${venue} is confirmed`, text: `Hello ${r.name},\n\nYour table for ${r.party} on ${when} is confirmed${r.tableLabel ? ` (${r.tableLabel})` : ''}.\n\nSee you then,\n${venue}` }
      : { subject: `About your table at ${venue}`, text: `Hello ${r.name},\n\nSorry, we can’t seat you on ${when}. Another time may be free:\n${siteLink(p.id)}#reserve${r.outlet ? `-${r.outlet}` : ''}\n\n${venue}` };
  }
  const short = asked
    ? (status === 'confirmed'
      ? `${venue}: your booking is confirmed, ${r.item}, ${requestWhen(r)}.${r.deposit ? ` Deposit: ${r.deposit}.` : ''} See you then.`
      : `${venue}: sorry, we can’t offer ${r.item} for ${requestWhen(r)}. Call us and we’ll find you something else.`)
    : event
    ? (status === 'confirmed'
      ? `${venue}: your ${r.occasion.toLowerCase()} in ${r.hallLabel} on ${shortDay(r.date)} is confirmed. We’ll be in touch about the details.`
      : `${venue}: sorry, ${r.hallLabel} isn’t free on ${shortDay(r.date)}. Other days may be: ${siteLink(p.id)}#events`)
    : stay
    ? (status === 'confirmed'
      ? `${venue}: your stay is confirmed, ${r.rooms > 1 ? `${r.rooms} × ` : ''}${r.roomLabel}, ${shortDay(r.checkin)} to ${shortDay(r.checkout)}. See you then.`
      : `${venue}: sorry, we can’t offer ${r.roomLabel} from ${shortDay(r.checkin)}. Other dates may be free: ${siteLink(p.id)}#stay`)
    : (status === 'confirmed'
      ? `${venue}: your table for ${r.party} on ${shortDay(r.date)} at ${r.time} is confirmed. See you then.`
      : `${venue}: sorry, we can’t seat you on ${shortDay(r.date)} at ${r.time}. Another time may be free: ${siteLink(p.id)}#reserve${r.outlet ? `-${r.outlet}` : ""}`);
  const guestMail = r.email ? { to: [r.email], ...mail, ...venueMail(p) } : null;
  const ref = { pid: p.id, rid: r.id, field: 'guestDelivery' };
  Promise.all([textGuest(r.phone, short), guestMail ? sendMail(guestMail) : null])
    .then(async ([texted, mailed]) => {
      await withReservations(p.id, (list) => {
        const x = list.find((y) => y.id === r.id);
        if (x) x.guestDelivery = { ...(mailed ?? { sent: false, reason: 'no email address' }), ...texted, at: new Date().toISOString() };
      });
      await queueTexts(texted, r.phone, short, ref);
      if (guestMail) await queueRetry('email', guestMail, mailed, { ...ref, key: null });
    })
    .catch((err) => console.warn('[reservations] guest message:', err.message));
}));
