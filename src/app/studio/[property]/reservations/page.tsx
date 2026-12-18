'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import {
  getProperty, getReservations, setReservationStatus, markBooked, bookingPlanUrl, getHereTables,
  ApiError, type BookableHotspot, type DiningPlace, type EventSession, type Reservation, type ReservationStatus, type SiteBooking, type SiteEvents, type SiteStays
} from '../../../../lib/api';
import { useStudioSession } from '../../../../features/auth/useStudioSession';
import { StudioAccount } from '../../../../features/studio/StudioAccount';
import '../../../../features/studio/editor.css';
import '../site/site-editor.css';

type Tab = 'reply' | 'upcoming' | 'past' | 'all' | 'waitlist';
const LABEL: Record<ReservationStatus, string> = {
  requested: 'Waiting for you', confirmed: 'Confirmed', declined: 'Declined', cancelled: 'Cancelled',
  waiting: 'On the waitlist', notified: 'Told it may be free', removed: 'Removed'
};

const dayName = (date: string, today: string) => {
  const diff = Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000);
  const long = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return diff === 0 ? `Today · ${long}` : diff === 1 ? `Tomorrow · ${long}` : long;
};
const shortDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const isStay = (r: Reservation) => r.kind === 'stay';
const isEvent = (r: Reservation) => r.kind === 'event';
/** Tables, rooms or events: the inbox's filter. */
type Kind = 'tables' | 'rooms' | 'events';
/** Book now on a hotspot in the tour (kind 'request'): a room, a hall or a table, with nothing else set up. */
const asked = (r: Reservation, of: 'room' | 'hall' | 'table') => r.kind === 'request' && r.of === of;
/** Held by the night (a stay, or a room asked for from the tour); by the part of a day (an event, or a hall asked for). */
const nightly = (r: Reservation) => isStay(r) || asked(r, 'room');
const eventish = (r: Reservation) => isEvent(r) || asked(r, 'hall');
const kindOf = (r: Reservation): Kind => (nightly(r) ? 'rooms' : eventish(r) ? 'events' : 'tables');
const SESSION: Record<string, string> = { day: 'Daytime', evening: 'Evening', full: 'Whole day' };

/**
 * Mark a room, hall or table booked (2026-10-26; tables 2026-10-27): visitors then see it
 * taken in the tour and on the website. Cancel on its row frees it again.
 */
function MarkBooked({ id, hotspots, stays, events, today, onMarked }: {
  id: string; hotspots: BookableHotspot[]; stays: SiteStays | null; events: SiteEvents | null; today: string; onMarked: () => void;
}) {
  // every room, hall and table that can be marked: `h:<space>:<hotspot>`, `hall:<id>`, `room:<id>`
  const options = [
    ...hotspots.map((h) => ({ key: `h:${h.space}:${h.hotspot}`, of: h.of, label: `${h.label} (${h.of} in the tour, ${h.spaceTitle})` })),
    ...(events?.halls ?? []).map((h) => ({ key: `hall:${h.id}`, of: 'hall' as const, label: `${h.label} (hall on the website)` })),
    ...(stays?.rooms ?? []).map((r) => ({ key: `room:${r.id}`, of: 'room' as const, label: `${r.label} (room type on the website)` }))
  ];
  const [key, setKey] = useState('');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState('');
  const [session, setSession] = useState<EventSession>('full');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const pick = options.find((o) => o.key === key) ?? options[0];
  // a table: the sittings it is still free at that day, from the tour's own table times
  const [space, spot] = pick?.of === 'table' ? pick.key.split(':').slice(1) : [];
  const [times, setTimes] = useState<string[]>([]);
  const [time, setTime] = useState('');
  useEffect(() => {
    if (!space || !spot || !from) return;
    let live = true;
    getHereTables(id, space, from).then((a) => {
      if (!live) return;
      const t = a?.date === from ? a.slots.filter((s) => s.free.includes(spot)).map((s) => s.time) : [];
      setTimes(t);
      setTime((x) => (t.includes(x) ? x : t[0] ?? ''));
    }).catch(() => { if (live) setTimes([]); });
    return () => { live = false; };
  }, [id, space, spot, from]);
  if (!pick) return null;
  const send = async () => {
    const [k, a, b] = pick.key.split(':');
    const where = k === 'h' ? { space: a, hotspot: b } : k === 'hall' ? { hall: a } : { room: a };
    const when = pick.of === 'room' ? { checkin: from, checkout: to } : pick.of === 'table' ? { date: from, time } : { date: from, session };
    setBusy(true);
    setMsg('');
    try {
      await markBooked(id, { ...where, ...when, note });
      setMsg(`Marked: visitors now see ${pick.of === 'room' ? 'those nights' : pick.of === 'table' ? 'that table at that time' : 'that day'} taken.`);
      if (pick.of === 'table') setTimes((t) => t.filter((x) => x !== time));
      setNote('');
      onMarked();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="se-card">
      <h2>Mark as booked</h2>
      <p className="se-hint">Booked by phone, at the desk or in your own engine? Mark it here, and visitors see it taken in the tour and on the website.</p>
      <label className="se-field"><span>Room, hall or table</span>
        <select value={pick.key} onChange={(e) => setKey(e.target.value)}>{options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select>
      </label>
      <div className="se-row">
        <label className="se-field"><span>{pick.of === 'room' ? 'First night' : 'Day'}</span>
          <input type="date" value={from} min={today} onChange={(e) => setFrom(e.target.value)} /></label>
        {pick.of === 'room' ? (
          <label className="se-field"><span>Free again on</span><input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        ) : pick.of === 'table' ? (
          <label className="se-field"><span>Time</span>
            <select value={time} disabled={!times.length} onChange={(e) => setTime(e.target.value)}>
              {times.length ? times.map((t) => <option key={t} value={t}>{t}</option>) : <option value="">No free times that day</option>}
            </select>
          </label>
        ) : (
          <label className="se-field"><span>Part of the day</span>
            <select value={session} onChange={(e) => setSession(e.target.value as EventSession)}>
              {Object.entries(SESSION).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
        )}
      </div>
      <label className="se-field"><span>Note <em>only you see it</em></span><input value={note} maxLength={120} placeholder="e.g. Sharma wedding, booked by phone" onChange={(e) => setNote(e.target.value)} /></label>
      <button className="se-main" disabled={busy || !from || (pick.of === 'room' && !(to > from)) || (pick.of === 'table' && !time)} onClick={send}>Mark booked</button>
      {msg && <p className="se-hint" role="status">{msg}</p>}
    </section>
  );
}

/**
 * A place's bookings (/studio/<project>/reservations): tables, picked on
 * its website's floor plan, rooms, listed on the day guests arrive, and
 * events, listed on their day. New
 * ones wait for a reply: Confirm or Decline (the guest is emailed, if they
 * left an address). Checks for new ones every 30 seconds while it's open.
 */
export default function ReservationsPage({ params }: { params: Promise<{ property: string }> }) {
  const { property: id } = use(params);
  const ok = useStudioSession(`/studio/${id}/reservations`);
  const [title, setTitle] = useState('');
  const [list, setList] = useState<Reservation[] | null>(null);
  const [booking, setBooking] = useState<SiteBooking | null>(null);
  const [stays, setStays] = useState<SiteStays | null>(null);
  const [events, setEvents] = useState<SiteEvents | null>(null);
  const [hotspots, setHotspots] = useState<BookableHotspot[]>([]);
  const [today, setToday] = useState('');
  const [datesByZone, setDatesByZone] = useState<Record<string, string>>({});
  const [dining, setDining] = useState<DiningPlace[]>([]);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<Tab>('reply');
  const [kind, setKind] = useState<'all' | Kind>('all');
  const [staff, setStaff] = useState(false); // the client's staff: no setup to go to
  const [booksOff, setBooksOff] = useState(false); // the project switched bookings off (its home)
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadGeneration = useRef(0);

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    try {
      const r = await getReservations(id);
      if (!r || generation !== loadGeneration.current) return;
      setList(r.reservations);
      setBooking(r.booking);
      setStays(r.stays);
      setEvents(r.events ?? null);
      setHotspots(r.hotspots ?? []);
      setToday(r.today);
      setDining(r.dining ?? []);
      setDatesByZone(r.datesByZone ?? {});
      setError('');
    } catch (e) {
      if (generation !== loadGeneration.current) return;
      if (e instanceof ApiError && [401, 403, 404].includes(e.status)) setList(null);
      setError((e as Error).message);
    }
  }, [id]);

  useEffect(() => {
    if (!ok) return;
    getProperty(id).then((p) => { if (p) { setTitle(p.theme?.brand || p.title); setStaff(p.access === 'staff'); setBooksOff(p.features?.reservations === false); } }).catch(() => {});
    load();
    const t = setInterval(load, 30000);
    return () => {
      clearInterval(t);
      // Invalidate all pending reads when leaving this project.
      loadGeneration.current++; // eslint-disable-line react-hooks/exhaustive-deps
    };
  }, [ok, id, load]);

  if (!ok) return <div className="ed2-boot">Opening the studio…</div>;
  if (!list) return <div className="ed2-boot">{error || 'Loading reservations…'}</div>;

  // A stay is upcoming until its guests have left.
  const todayOf = (r: Reservation) => {
    const zone = r.kind === 'request' || r.hotspot ? booking?.timezone || 'Asia/Kathmandu'
      : kindOf(r) === 'rooms' || r.of === 'room' ? stays?.timezone
        : kindOf(r) === 'events' || r.of === 'hall' ? events?.timezone
          : r.outlet ? dining.find(o => o.id === r.outlet)?.booking.timezone : booking?.timezone;
    return (zone && datesByZone[zone]) || today;
  };
  const upcoming = (r: Reservation) => (nightly(r) ? (r.checkout ?? r.date) > todayOf(r) : r.date >= todayOf(r));
  // The waitlist has its own tab; the other tabs are bookings.
  const waitlist = list.filter((r) => r.kind === 'wait' && (r.of === 'room' ? (r.checkout ?? r.date) > todayOf(r) : r.date >= todayOf(r)));
  const bookings = list.filter((r) => r.kind !== 'wait');
  const kinds = [...new Set(bookings.map(kindOf))];
  const both = kinds.length > 1;
  const ofKind = bookings.filter((r) => kind === 'all' || kindOf(r) === kind);
  const waiting = ofKind.filter((r) => r.status === 'requested' && upcoming(r));
  const stillWaiting = waitlist.filter((r) => r.status === 'waiting').length;
  const shown = (tab === 'waitlist' ? waitlist.filter((r) => r.status !== 'removed')
    : tab === 'reply' ? waiting
    : tab === 'upcoming' ? ofKind.filter((r) => upcoming(r) && ['requested', 'confirmed'].includes(r.status))
      : tab === 'past' ? ofKind.filter((r) => !upcoming(r)).reverse()
        : ofKind).filter(r => !search.trim() || [r.name, r.phone, r.email, r.id, r.tableLabel, r.roomLabel, r.hallLabel, r.item, r.date].some(value => value?.toLowerCase().includes(search.trim().toLowerCase())));
  const days = [...new Set(shown.map((r) => r.date))];
  const todayForGroup = (date: string) => {
    const dates = new Set(shown.filter(r => r.date === date).map(todayOf));
    return dates.size === 1 ? [...dates][0] : '';
  };

  const set = async (r: Reservation, status: ReservationStatus) => {
    if (busy) return;
    setBusy(r.id);
    setError('');
    setNotice('');
    loadGeneration.current++;
    try {
      const next = await setReservationStatus(id, r.id, status);
      if (next) { loadGeneration.current++; setList((l) => l && l.map((x) => (x.id === r.id ? next : x))); }
      setNotice(next?.waitlistTold ? `Reservation updated. ${next.waitlistTold} waitlist ${next.waitlistTold === 1 ? 'guest' : 'guests'} can now book and will be notified.` : `Reservation updated: ${LABEL[status]}.`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };
  // a table at one of the site's other dining places says which
  const tableName = (r: Reservation) => {
    const table = r.tableLabel || (r.outlet ? '' : booking?.tables.find((t) => t.id === r.table)?.label) || r.table;
    return r.outletName ? `${r.outletName} · ${table}` : table;
  };
  const roomName = (r: Reservation) => {
    const name = r.roomLabel || stays?.rooms.find((x) => x.id === r.room)?.label || r.room || 'Room';
    return (r.rooms ?? 1) > 1 ? `${r.rooms} × ${name}` : name;
  };
  const hallName = (r: Reservation) => r.hallLabel || events?.halls.find((h) => h.id === r.hall)?.label || r.hall || 'Hall';
  // What a day adds up to: guests at tables, rooms for guests arriving, and events.
  const dayTotal = (d: string) => {
    const live = shown.filter((r) => r.date === d && r.status !== 'declined' && r.status !== 'cancelled');
    const guests = live.filter((r) => kindOf(r) === 'tables').reduce((a, r) => a + r.party, 0);
    // the tour's room and hall hotspots too, guests' and the team's marks alike
    const rooms = live.filter(nightly).reduce((a, r) => a + (r.rooms ?? 1), 0);
    const evts = live.filter(eventish).length;
    return [guests && `${guests} ${guests === 1 ? 'guest' : 'guests'} at tables`, rooms && `${rooms} ${rooms === 1 ? 'room' : 'rooms'} for arrivals`,
      evts && `${evts} ${evts === 1 ? 'event' : 'events'}`]
      .filter(Boolean).join(' · ') || 'Nothing booked or waiting';
  };

  return (
    <div className="ed2 se">
      <header className="se-bar">
        {/* plain <a>: the studio holds a page-singleton renderer and wants a full load */}
        <a href={staff ? '/studio' : `/studio/${encodeURIComponent(id)}`} className="se-back">{staff ? '← Projects' : '← Project'}</a>
        <div className="se-title"><b>Reservations</b><span>{title}</span></div>
        {error && <span className="se-err" role="alert">{error}</span>}
        <button onClick={load} disabled={!!busy}>Refresh</button>
        {!staff && <a className="se-open" href={`/studio/${encodeURIComponent(id)}/site`}>Booking setup</a>}
        <StudioAccount />
      </header>

      <main className="se-body">
        {notice && <p className="se-note" role="status">{notice}</p>}
        <p className="se-hint">Dates and times use each booking’s venue time zone.</p>
        {booksOff && (
          <div className="se-note" role="note"><p>Bookings are off for this project: its tours and website take none. Anything asked before is still below.</p></div>
        )}
        {!booksOff && !booking?.on && !stays?.on && !events?.on && !list.some((r) => r.kind === 'request') && (
          <div className="se-note" role="note">
            {staff ? (
              <p>Online booking isn’t switched on for this place yet. Whoever runs its website can turn it on.</p>
            ) : (
              <>
                <p>Website booking is off. Book now on the tour’s room, hall and table hotspots still sends its requests here.</p>
                <p className="se-note-go">
                  To take bookings on the website too, set one up and publish:
                  {([['table-booking', 'Tables'], ['room-booking', 'Rooms'], ['event-booking', 'Events']] as const).map(([k, l]) => (
                    <a key={k} href={`/studio/${encodeURIComponent(id)}/site#se-${k}`}>{l}</a>
                  ))}
                </p>
              </>
            )}
          </div>
        )}
        {!booksOff && <MarkBooked id={id} hotspots={hotspots} stays={stays} events={events} today={today} onMarked={load} />}
        <div className="rs-tabs" role="tablist">
          {([['reply', `Needs a reply${waiting.length ? ` (${waiting.length})` : ''}`], ['upcoming', 'Upcoming'], ['past', 'Past'], ['all', 'All'], ['waitlist', `Waitlist${stillWaiting ? ` (${stillWaiting})` : ''}`]] as [Tab, string][]).map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{label}</button>
          ))}
          {both && tab !== 'waitlist' && (
            <span className="rs-kinds">
              {([['all', 'All'], ['tables', 'Tables'], ['rooms', 'Rooms'], ['events', 'Events']] as const).filter(([k]) => k === 'all' || kinds.includes(k)).map(([k, label]) => (
                <button key={k} aria-pressed={kind === k} className={kind === k ? 'is-on' : ''} onClick={() => setKind(k)}>{label}</button>
              ))}
            </span>
          )}
        </div>
        <label className="se-field"><span>Search reservations</span><input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Guest, date or booking reference" /></label>

        {!shown.length && (
          <p className="se-hint">{search.trim() ? 'No reservations match your search.' : tab === 'reply' ? 'Nothing waiting. New requests from the website and the 3D tour appear here.'
            : tab === 'waitlist' ? 'No one is waiting. When a day or dates are full, guests can join the waitlist; if you decline or cancel a booking, the ones who now fit are told by text and email.'
              : 'No bookings here.'}</p>
        )}

        {days.map((d) => (
          <section key={d} className="se-card">
            <h2>{dayName(d, todayForGroup(d))}</h2>
            <p className="se-hint">{dayTotal(d)}</p>
            {shown.filter((r) => r.date === d).map((r) => r.kind === 'wait' ? (
              <div key={r.id} className={`rs-item is-${r.status}`}>
                <div className="rs-when">
                  <b>{r.of === 'room' ? `${r.nights} ${r.nights === 1 ? 'night' : 'nights'}` : r.of === 'hall' ? SESSION[r.session ?? ''] ?? r.session : r.time || 'Any time'}</b>
                  <span>{r.party} {r.party === 1 ? 'guest' : 'guests'}</span>
                </div>
                <div className="rs-who">
                  <b>{r.name}</b> <span className="rs-table">{r.of === 'room' ? r.roomLabel || 'Any room' : r.of === 'hall' ? r.hallLabel || 'A hall' : 'A table'}</span>
                  {r.of === 'room' && <p className="rs-stay">{shortDay(r.date)} → {shortDay(r.checkout ?? r.date)}</p>}
                  <div className="rs-contact">
                    <a href={`tel:${r.phone}`}>{r.phone}</a>
                    {r.email && <a href={`mailto:${r.email}`}>{r.email}</a>}
                  </div>
                  {r.notifiedAt && <p className="se-hint">Told {new Date(r.notifiedAt).toLocaleString()}</p>}
                </div>
                <div className="rs-act">
                  <span className={`rs-status is-${r.status}`}>{LABEL[r.status]}</span>
                  <button disabled={busy === r.id} onClick={() => set(r, 'notified')}>{r.status === 'notified' ? 'Tell again' : 'Tell them it’s free'}</button>
                  <button disabled={busy === r.id} onClick={() => set(r, 'removed')}>Remove</button>
                </div>
              </div>
            ) : (
              <div key={r.id} className={`rs-item is-${r.status}`}>
                {nightly(r) ? (
                  <div className="rs-when"><b>{r.nights} {r.nights === 1 ? 'night' : 'nights'}</b><span>{r.blocked ? 'marked' : `${r.party} ${r.party === 1 ? 'guest' : 'guests'}`}</span></div>
                ) : eventish(r) ? (
                  <div className="rs-when"><b>{SESSION[r.session ?? ''] ?? r.session}</b><span>{r.blocked ? 'marked' : `${r.party} guests`}</span></div>
                ) : (
                  <div className="rs-when"><b>{r.time}</b><span>{r.blocked ? 'marked' : `${r.party} ${r.party === 1 ? 'guest' : 'guests'}`}</span></div>
                )}
                <div className="rs-who">
                  <b>{r.name}</b> <span className="rs-table">{r.kind === 'request' ? [r.item, r.occasion].filter(Boolean).join(' · ')
                    : isStay(r) ? roomName(r) : isEvent(r) ? `${r.occasion} · ${hallName(r)}` : tableName(r)}</span>
                  {nightly(r) && <p className="rs-stay">{shortDay(r.checkin ?? r.date)} → {shortDay(r.checkout ?? r.date)}</p>}
                  {r.kind === 'request' && !r.blocked && (
                    <p className="se-hint">{[`Book now in the tour (${r.spaceTitle})`, r.price, r.deposit && `deposit ${r.deposit}`].filter(Boolean).join(' · ')}</p>
                  )}
                  {r.blocked ? <p className="se-hint">Marked booked by the team: no guest to reach.</p> : (
                    <div className="rs-contact">
                      {r.phone && <a href={`tel:${r.phone}`}>{r.phone}</a>}
                      {r.email && <a href={`mailto:${r.email}`}>{r.email}</a>}
                    </div>
                  )}
                  {r.notes && <p className="rs-notes">“{r.notes}”</p>}
                  {r.attachment && (
                    <p className="se-hint">
                      Event plan: <a href={bookingPlanUrl(id, r.id)}>{r.attachment.name}</a> ({Math.max(1, Math.round(r.attachment.bytes / 1024))} KB)
                    </p>
                  )}
                  {r.delivery && !r.delivery.sent && <p className="se-hint">Not emailed to you: {r.delivery.reason}</p>}
                </div>
                <div className="rs-act">
                  <span className={`rs-status is-${r.status}`}>{LABEL[r.status]}</span>
                  {r.status === 'requested' && (
                    <>
                      <button className="se-main" disabled={busy === r.id} onClick={() => set(r, 'confirmed')}>Confirm</button>
                      <button disabled={busy === r.id} onClick={() => set(r, 'declined')}>Decline</button>
                    </>
                  )}
                  {r.status === 'confirmed' && <button disabled={busy === r.id} onClick={() => set(r, 'cancelled')}>{r.blocked ? 'Remove the mark' : 'Cancel'}</button>}
                  {(r.status === 'declined' || r.status === 'cancelled') && upcoming(r) && (
                    <button disabled={busy === r.id} onClick={() => set(r, 'requested')}>Reopen</button>
                  )}
                </div>
              </div>
            ))}
          </section>
        ))}
      </main>
    </div>
  );
}
