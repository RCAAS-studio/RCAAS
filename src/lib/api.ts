/**
 * Client for the Express API in /server. Published tours hydrate their
 * permitted scenes before the renderer mounts; Studio reads authenticated
 * drafts. There is no baked-in demo-scene fallback. Requests preserve draft
 * revisions and report failures to their caller; optional consumers may
 * deliberately handle those failures without blocking the rest of the UI.
 */
import type { ApiScene, ModelFormat, PlaceKind, ProjectCover, ProjectStatus, Property, SceneDoc } from '../@types/scene.types';
import type { AudioUploadResult, UploadResult } from '../@types/upload.types';
import type { BrandFont, ProjectFeatures, ProjectInfo, ProjectTheme } from '../@types/config.types';
import type { Intent } from './stats';

/** The API's public address: pictures, scan files and link previews point here. */
const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/$/, '');
/** The studio, tours and client websites on their own hosts (lib/hosts.ts MULTI_HOST; the same
 *  three names, read here so this file keeps no value imports for the tests that load it). */
const MULTI_HOST = !!(process.env.NEXT_PUBLIC_STUDIO_URL && process.env.NEXT_PUBLIC_TOURS_URL && process.env.NEXT_PUBLIC_SITES_DOMAIN);
/** Where fetch() goes. In a browser on separate hosts, the page's own host, whose /api the proxy
 *  hands to the API: the studio's session cookie then belongs to the studio's host alone. On the
 *  server, the API directly when API_INTERNAL_URL says where (no trip out through the public name). */
// The studio's or the tours' own host (both names written out, so Next inlines them).
const STUDIO_SAME_ORIGIN =
  typeof window !== 'undefined' &&
  [process.env.NEXT_PUBLIC_STUDIO_URL, process.env.NEXT_PUBLIC_TOURS_URL].some(
    (u) => !!u && u.replace(/\/$/, '') === window.location?.origin // read at import: a test's stub window has no location
  );

const FETCH_BASE =
  typeof window === 'undefined'
    ? (process.env.API_INTERNAL_URL || API_BASE).replace(/\/$/, '')
    : (MULTI_HOST || STUDIO_SAME_ORIGIN)
      ? ''
      : API_BASE;

export const SERVER_API_URL =
  (process.env.API_INTERNAL_URL || API_BASE).replace(/\/$/, '');

const SIGNED_IN_BASE =
  MULTI_HOST || STUDIO_SAME_ORIGIN ? '' : API_BASE;

/** fetch() throws a bare "Failed to fetch" for every network-level failure —
 *  server down, wrong port, CORS refusal — which tells a creator nothing.
 *  Name the address we actually tried so the next step is obvious. */
async function send(path: string, options: RequestInit): Promise<Response> {
  try {
    return await fetch(`${FETCH_BASE}${path}`, options);
  } catch {
    options.signal?.throwIfAborted();
    throw new Error(
      `Can't reach the API at ${FETCH_BASE || 'this site\'s /api'}. Start it with "cd server && npm run dev", ` +
      'and open the studio on the same host it allows (CLIENT_ORIGIN in server/.env).'
    );
  }
}

// Each browser tab keeps the revision of the draft it loaded. A rejected save
// must not advance it: the editor still contains the user's unsaved changes.
const draftRevisions = new Map<string, string>();
const sceneKey = (id: string) => `/api/scenes/${encodeURIComponent(id)}`;
const revisionHeaders = (key: string): Record<string, string> => {
  const revision = draftRevisions.get(key);
  return revision ? { 'X-Expected-Revision': revision } : {};
};
const rememberRevision = (key: string | undefined, res: Response) => {
  const revision = res.headers.get('X-Draft-Revision');
  if (key && revision) draftRevisions.set(key, revision);
};

/** Keep HTTP status so the studio can offer recovery without matching prose. */
export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request<T>(path: string, options: RequestInit = {}, draftKey?: string): Promise<T | null> {
  const headers = Object.fromEntries(new Headers(options.headers).entries());
  const res = await send(path, {
    credentials: 'include',
    ...options,
    headers: {
      // lower case, as Headers gives the caller's below: a caller's own type replaces it instead
      // of being joined to it ("application/json, image/jpeg" made the API refuse track pictures)
      'content-type': 'application/json',
      ...(draftKey && options.method && options.method !== 'GET' ? revisionHeaders(draftKey) : {}),
      ...headers
    }
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(body.error || `${res.status} ${res.statusText}`, res.status);
  }
  const body = res.status === 204 ? null : await res.json();
  rememberRevision(draftKey, res);
  return body;
}

/** [{ id, title, tagline, spawn, outdoor, unitScale, neighbours }] */
export const getScenes = () => request<ApiScene[]>('/api/scenes');

/** Full scene document for one scene id, in the CLAUDE.md schema shape. */
export const getScene = (id: string) => request<SceneDoc>(sceneKey(id), {}, sceneKey(id));

/** Editor-only — requires a signed-in session (see login()). */
/** The API's limit for one space's save (server routes/scenes.js SCENE_JSON_MAX). Checked here too:
 *  past ~4 MB the API refuses before reading, and IIS ARR then answers a bare 500 without its sentence. */
export const SCENE_SAVE_MAX_BYTES = 16 * 1024 * 1024;
export async function saveScene(id: string, doc: SceneDoc, { createOnly = false }: { createOnly?: boolean } = {}) {
  let payload = doc;
  const inline = (image: string | null | undefined) => /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image ?? '');
  if (!createOnly && (inline(doc.thumb) || doc.tracks?.some((track) => inline(track.thumb)))) {
    // track pictures and the space's own picture go up as files first (never inline in the doc)
    const uploaded = new Map<string, string>();
    const upload = async (image: string | null | undefined) => {
      const match = inline(image);
      if (!match) return image ?? null;
      let thumb = uploaded.get(image!);
      if (!thumb) {
        const bytes = Uint8Array.from(atob(match[2]), (c) => c.charCodeAt(0));
        const result = await request<{ thumb: string }>(`${sceneKey(id)}/track-preview`, {
          method: 'POST', headers: { 'Content-Type': match[1] }, body: bytes
        });
        if (!result?.thumb) throw new Error('The server did not confirm the preview upload.');
        thumb = result.thumb;
        uploaded.set(image!, thumb);
      }
      return thumb;
    };
    const tracks = [];
    for (const track of doc.tracks ?? []) tracks.push(inline(track.thumb) ? { ...track, thumb: await upload(track.thumb) } : track);
    payload = { ...doc, tracks, ...(inline(doc.thumb) ? { thumb: await upload(doc.thumb) } : {}) };
  }
  const body = JSON.stringify(payload);
  if (new TextEncoder().encode(body).length > SCENE_SAVE_MAX_BYTES) {
    throw new ApiError('This space is over 16 MB to save. Reduce the size of the scene data and try again.', 413);
  }
  return request<SceneDoc>(sceneKey(id), { method: 'PUT', body, ...(createOnly ? { headers: { 'If-None-Match': '*' } } : {}) }, sceneKey(id));
}

/* ---- properties (§5.1) — studio-only ---- */

export const getProperties = () => request<Property[]>('/api/properties');
/** Resolves null when the property doesn't exist. */
export const getProperty = (id: string) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}`).catch((err: Error) => {
    if (/does not exist/i.test(err.message)) return null;
    throw err;
  });
export const createProperty = (title: string, kind?: PlaceKind) =>
  request<Property>('/api/properties', { method: 'POST', body: JSON.stringify({ title, kind }) });
export const setProjectKind = (id: string, kind: PlaceKind) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/kind`, { method: 'PUT', body: JSON.stringify({ kind }) });
/** Title only; the id (and every URL and space pointing at it) stays. */
export const renameProperty = (id: string, title: string) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) });
/** A picture for the project's cover, stored but not chosen yet (owner only): its /api/assets path. */
export const uploadProjectCover = (id: string, image: Blob) =>
  request<{ image: string }>(`/api/properties/${encodeURIComponent(id)}/cover-image`, { method: 'POST', headers: { 'Content-Type': image.type || 'image/jpeg' }, body: image });
/** Choose the cover: an uploaded picture or a space's picture with its focal point, or null for automatic. */
export const setProjectCover = (id: string, cover: ProjectCover | null) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/cover`, { method: 'PUT', body: JSON.stringify(cover ?? {}) });
/** The tour address (tours.rcaas.tech/<address>): the id never changes, and old addresses redirect. */
export const setPropertyAddress = (id: string, address: string) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/address`, { method: 'PUT', body: JSON.stringify({ address }) });
/** Its spaces are kept and become unfiled; published tours are untouched. */
/** Make a project from before accounts yours (then private to you). */
export const claimProperty = (id: string) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/claim`, { method: 'POST' });
export const deleteProperty = (id: string) =>
  request<{ id: string; released: number }>(`/api/properties/${encodeURIComponent(id)}`, { method: 'DELETE' });

/** Share a project with a teammate by the email they sign in with. Owner or admin only. */
/** As a member (full access), or as the client's staff (enquiries, reservations, report). Staff
 *  new to the studio get an account and `invite`: a one-time link to set their password. */
export const addPropertyMember = (id: string, email: string, as: 'member' | 'staff' = 'member', name = '') =>
  request<Property & { invite?: { path: string; expires: string } }>(`/api/properties/${encodeURIComponent(id)}/members`, { method: 'POST', body: JSON.stringify({ email, as, name }) });

export const removePropertyMember = (id: string, userId: string) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' });

/** A project's branding. Public: the tour reads it. */
export const getProjectTheme = (id: string) =>
  request<{ title: string; theme: ProjectTheme; whatsapp?: string | null; features?: { enquiries: boolean; reservations: boolean } }>(`/api/properties/${encodeURIComponent(id)}/theme`);
/** Owner only: in progress, delivered or archived; kept in its activity log. */
export const setProjectStatus = (id: string, status: ProjectStatus) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/status`, { method: 'PUT', body: JSON.stringify({ status }) });
/** Owner only: switch parts of the platform on or off for the project. */
export const setProjectFeatures = (id: string, patch: Partial<ProjectFeatures>) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/features`, { method: 'PUT', body: JSON.stringify(patch) });
/** Owner or admin. `accent: null` goes back to the default. */
export const setProjectTheme = (id: string, patch: { brand?: string; accent?: string | null; font?: BrandFont }) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/theme`, { method: 'PUT', body: JSON.stringify(patch) });
export const setProjectInfo = (id: string, info: ProjectInfo) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/info`, { method: 'PUT', body: JSON.stringify(info) });
export const uploadProjectLogo = (id: string, file: File) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/logo`, {
    method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' }
  });
export const removeProjectLogo = (id: string) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/logo`, { method: 'DELETE' });
/** The browser-tab icon of the project's tours and website (square, e.g. 512×512). */
export const uploadProjectFavicon = (id: string, file: File) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/favicon`, {
    method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' }
  });
export const removeProjectFavicon = (id: string) =>
  request<Property>(`/api/properties/${encodeURIComponent(id)}/favicon`, { method: 'DELETE' });

/** A project's enquiries (server/src/routes/properties.js), for anyone who can see it. */
export interface Lead {
  id: string; createdAt: string; name: string; phone: string; email?: string; requirement?: string; dates?: string;
  message?: string; sceneId: string; sceneName?: string; hotspotLabel?: string;
  delivery?: { sent: boolean; reason?: string; at: string };
}
export interface ProjectLeads { leads: Lead[]; emails: string[]; emailOn: boolean }
export const getProjectLeads = (id: string) => request<ProjectLeads>(`/api/properties/${encodeURIComponent(id)}/leads`);
/** A plain link: the browser sends the studio's cookie with a top-level download. */
export const projectLeadsCsvUrl = (id: string) => `${SIGNED_IN_BASE}/api/properties/${encodeURIComponent(id)}/leads.csv`;
/** A test email to where the project's enquiries go; rejects with the reason it couldn't send. */
export const sendTestEmail = (id: string) =>
  request<{ sent: true; to: string[] }>(`/api/properties/${encodeURIComponent(id)}/lead-emails/test`, { method: 'POST' });
export const setProjectLeadEmails = (id: string, emails: string[]) =>
  request<{ emails: string[] }>(`/api/properties/${encodeURIComponent(id)}/lead-emails`, { method: 'PUT', body: JSON.stringify({ emails }) });

/** One month of a project's tour traffic and enquiries (server/src/stats.js). */
export interface ProjectReport {
  project: { id: string; title: string; theme: ProjectTheme };
  month: string; visits: number; seconds: number; days: Record<string, number>;
  enquiries: number; fromProjectPage: number;
  /** The picture the hotel's booking engine loads on its thank-you page (an API path; add ?ref=). */
  conversionLink?: string;
  spaces: { id: string; title: string; visits: number; seconds: number; enquiries: number }[];
  /** The path to a booking: tour counts (space visits, those that opened a hotspot or a card), then what was saved. */
  funnel: {
    visits: number; engaged: number; intent: Partial<Record<Intent, number>>; intents: number; handoffs?: number; conversions?: number;
    enquiries: number; requests: { tables: number; rooms: number; events?: number }; confirmed: { tables: number; rooms: number; events?: number };
  };
  /** The most-opened hotspots, with the enquiries sent after looking at each. */
  hotspots: { space: string; spaceTitle: string; id: string; label: string; opens: number; looked: number; enquiries: number }[];
  /** Where visitors came from (a link's ?src=, else the site that linked; "direct"), with the enquiries each brought. */
  sources: { name: string; visits: number; enquiries: number }[];
}
export const getProjectReport = (id: string, month: string) =>
  request<ProjectReport>(`/api/properties/${encodeURIComponent(id)}/report?month=${month}`);

/** A project's website (/s/<project>, server/src/routes/sites.js). Photos are asset paths. */
export interface SiteRoom { title: string; body: string; features: string; image: string; space: string; view: string }
export interface SiteMenuItem { name: string; desc: string; price: string; tag: string }
/** The website's look (website.css [data-style]). */
/** The website's five designs (website.css [data-style]); heritage is the editorial one, kept under its old key. */
export type SiteStyle = 'heritage' | 'classic' | 'modern' | 'minimal' | 'night';
/** A photo's [width, height] from its name (`img-<ts>-<w>x<h>.jpg`, sites.js). Photos from before 2026-09-29 have none. */
export const photoSize = (path: string): [number, number] | null => {
  const m = /-(\d+)x(\d+)\.\w+$/.exec(path);
  return m ? [Number(m[1]), Number(m[2])] : null;
};
export interface SiteMenu { title: string; note: string; items: SiteMenuItem[] }
/** Another place to eat or drink (2026-09-29): a café beside the restaurant, a rooftop bar. Its own menu and table booking. */
export interface DiningPlace { id: string; name: string; menu: SiteMenu; booking: SiteBooking }
export interface SiteDoc {
  style: SiteStyle;
  /** Website-specific heading font; older sites inherit their project font. */
  font?: BrandFont;
  /** `image`: a full-width photo behind the opening words; empty = words only. */
  hero: { eyebrow: string; title: string; lede: string; space: string; image: string };
  facts: { n: string; k: string }[];
  story: { title: string; body: string };
  rooms: SiteRoom[];
  plan: boolean;
  gallery: string[];
  menu: SiteMenu;
  /** More dining places; the main one is menu and booking. */
  dining: DiningPlace[];
  /** What guests said, and where to read more (an https link: Google, TripAdvisor). */
  /** Packages and offers; each asks about itself through the enquiry form. */
  offers: { title: string; body: string; price: string; image: string }[];
  faq: { q: string; a: string }[];
  contact: { title: string; body: string };
  booking: SiteBooking;
  stays: SiteStays;
  events: SiteEvents;
}
/** A table on the restaurant's floor plan; x and y are fractions of the plan. */
export interface SiteTable {
  id: string; label: string; seats: number; x: number; y: number;
  shape: 'round' | 'square' | 'long'; area: string; view: string;
}
/** Table booking (server/src/reservations.js): the plan, its tables and the hours. */
export interface SiteBooking {
  on: boolean; plan: string; tables: SiteTable[];
  first: string; last: string; slot: number; stay: number; days: number; maxParty: number;
  closed: number[]; timezone: string; note: string;
  /** The place's name ("The Restaurant"). A dining place's live setup also carries its id, for the booking calls. */
  name?: string; outlet?: string;
}
/** A room type the hotel lets online (or one villa: `units` 1). With `pin`, it sits on the site plan at x, y. */
export interface StayRoom {
  id: string; label: string; units: number; sleeps: number; price: string; per: string; features: string;
  /** What's asked to hold it, in words ("Rs 2,000 when we confirm"). No payment is taken online. */
  deposit?: string;
  image: string; area: string; pin: boolean; x: number; y: number; space: string; view: string;
}
/** Room booking (server/src/stays.js): the rooms, an optional site plan, check-in and check-out, stay lengths. */
export interface SiteStays {
  on: boolean; plan: string; rooms: StayRoom[]; checkin: string; checkout: string;
  days: number; minNights: number; maxNights: number; maxGuests: number; timezone: string; note: string;
}
export interface SiteSpace {
  id: string; title: string; published: boolean; views: { id: string; label: string }[];
  /** Its floor plan files ("<asset>/floorplan/plan.svg"…), usable as a booking plan. */
  plans?: string[];
}
export interface SiteDraft { draft: SiteDoc; publishedAt: string | null; scheduledAt: string | null; spaces: SiteSpace[] }
/** A published space as the client website shows it (sites.js projectSpaces). */
export interface SiteSpaceCard { id: string; title: string; tagline: string | null; thumb: string | null; key: string }
export interface PublicSite {
  project: { id: string; title: string; theme: ProjectTheme; info?: ProjectInfo; features?: { enquiries: boolean; reservations: boolean } };
  site: Omit<SiteDoc, 'booking' | 'stays' | 'events' | 'dining'> & {
    booking: SiteBooking | null; stays: SiteStays | null; events?: SiteEvents | null;
    /** Each with its live table setup, or null when its booking is off. */
    dining?: (Omit<DiningPlace, 'booking'> & { booking: SiteBooking | null })[];
  };
  tour: { space: string; title: string; key: string; thumb?: string | null } | null;
  /** Every published space of the project, with its tour key: the hub's list and the space pages. */
  spaces?: SiteSpaceCard[];
  plan: string | null;
  /** The place's schema.org type, for the page's structured data. */
  kind?: 'Hotel' | 'Restaurant' | 'EventVenue' | 'LocalBusiness';
  publishedAt: string;
}
const sitePath = (id: string) => `/api/sites/${encodeURIComponent(id)}`;
export const getSiteDraft = (id: string) => request<SiteDraft>(`${sitePath(id)}/draft`, {}, sitePath(id));
/** The whole draft from the editor, or part of one (a starter template); the server fills in the rest. */
export const saveSiteDraft = (id: string, draft: Partial<SiteDoc>) =>
  request<{ draft: SiteDoc; publishedAt: string | null }>(`${sitePath(id)}/draft`, { method: 'PUT', body: JSON.stringify(draft) }, sitePath(id));
export const publishSite = (id: string) => request<{ publishedAt: string }>(`${sitePath(id)}/publish`, { method: 'POST' }, sitePath(id));
/** Put the saved draft, as it is now, live at `at` (an ISO time); or cancel that. */
export const scheduleSite = (id: string, at: string) =>
  request<{ scheduledAt: string }>(`${sitePath(id)}/schedule`, { method: 'POST', body: JSON.stringify({ at }) }, sitePath(id));
export const cancelSiteSchedule = (id: string) => request<{ scheduledAt: null }>(`${sitePath(id)}/schedule`, { method: 'DELETE' });
export const uploadSiteImage = (id: string, file: File) =>
  request<{ path: string }>(`${sitePath(id)}/images`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });

/** What's free: the bookable days, and each start time on one of them with its free tables. */
export interface Availability { today: string; dates: { date: string; closed: boolean }[]; date: string; slots: { time: string; free: string[] }[] }
export const getSitePreview = (id: string) => request<PublicSite & { preview: true }>(`${sitePath(id)}/preview`);
/** "?a=b" from a query, or nothing. */
const qs = (q: URLSearchParams) => { const t = q.toString(); return t ? `?${t}` : ''; };
/** `outlet`: a dining place's id (SiteBooking.outlet); none, the main one. */
const withOutlet = (q: URLSearchParams, outlet?: string) => { if (outlet) q.set('outlet', outlet); return q; };
export const getPreviewAvailability = (id: string, date?: string, outlet?: string) =>
  request<Availability>(`${sitePath(id)}/preview/availability${qs(withOutlet(new URLSearchParams(date ? { date } : {}), outlet))}`);
/** The published website's dining places taking table bookings (the main one first), for the tour's Reserve a table. */
export const getSiteTables = (id: string) =>
  request<{ places: SiteBooking[] }>(`${sitePath(id)}/booking`).then((r) => r?.places ?? []).catch(() => [] as SiteBooking[]);
export const getAvailability = (id: string, date?: string, outlet?: string) => {
  const q = withOutlet(new URLSearchParams(date ? { date } : {}), outlet).toString();
  return request<Availability>(`${sitePath(id)}/availability${q ? `?${q}` : ''}`);
};
/** When each table in a published space (its table hotspots, by id) is free: the tour's Book now for tables.
 *  `tables`: the ones the server knows (published); a draft's table has only the hours. */
export const getHereTables = (id: string, space: string, date?: string) =>
  request<Availability & { tables: string[] }>(`${sitePath(id)}/requests/tables?${new URLSearchParams({ space, ...(date ? { date } : {}) })}`);
/** Which parts of a day a hall hotspot is already asked for, so its Book now can strike them out. */
export const getHereHall = (id: string, space: string, hotspot: string, date: string) =>
  request<{ date: string; taken: EventSession[] }>(`${sitePath(id)}/requests/halls?${new URLSearchParams({ space, hotspot, date })}`);
/** A hall hotspot's year ahead (2026-11-01): the parts of each day held, for its card's calendar. */
export const getHereHallCalendar = (id: string, space: string, hotspot: string) =>
  request<{ first: string; last: string; taken: Record<string, EventSession[]> }>(`${sitePath(id)}/requests/halls/calendar?${new URLSearchParams({ space, hotspot })}`);
export interface TableRequest {
  table: string; date: string; time: string; party: number; name: string; phone: string; email?: string; notes?: string;
  website?: string; formRenderedAt: number; outlet?: string;
}
// Keep the same submission fingerprint for an identical retry in this page.
// The server checks it inside the reservation write queue before allocating capacity.
let bookingClientId: string | undefined;
async function postBooking<T extends { id?: string }>(path: string, payload: { formRenderedAt: number }) {
  bookingClientId ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const remaining = 1250 - (Date.now() - payload.formRenderedAt);
  if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
  const result = await request<T>(path, { method: 'POST', body: JSON.stringify({ ...payload, submissionId: bookingClientId }) });
  if (!result?.id) throw new Error('The venue did not confirm receipt. Please try again.');
  return result;
}
export const reserveTable = (id: string, r: TableRequest) =>
  postBooking<{ ok: true; id?: string; table?: string; tableLabel?: string }>(`${sitePath(id)}/reservations`, r);

/** Rooms left: `free[room][i]` of that room are free on the night of `dates[i]` (consecutive, from today). */
export interface StayCalendar { today: string; lastCheckin: string; dates: string[]; free: Record<string, number[]> }
/** The published website's room booking, for the tour's Book a room (null when off). */
export const getSiteStays = (id: string) =>
  request<{ stays: SiteStays | null }>(`${sitePath(id)}/stays`).then((r) => r?.stays ?? null).catch(() => null);
export const getStayCalendar = (id: string) => request<StayCalendar>(`${sitePath(id)}/stays/availability`);
export const getPreviewStayCalendar = (id: string) => request<StayCalendar>(`${sitePath(id)}/preview/stays/availability${qs(new URLSearchParams())}`);
export interface StayRequest {
  room: string; checkin: string; checkout: string; guests: number; name: string; phone: string; email?: string; notes?: string;
  website?: string; formRenderedAt: number;
}
/** A hall for events (server/src/events.js): how many it seats and holds standing, its size and photo, its 3D space. */
export interface EventHall {
  id: string; label: string; seated: number; standing: number; area: string; features: string; image: string; space: string; view: string;
  /** In words: "Rs 1,500 per plate", and what holds the date ("Rs 20,000 deposit"). */
  price?: string; deposit?: string;
  /** On the venue's plan (2026-11-01): `pin` at x, y, fractions of the picture. */
  pin?: boolean; x?: number; y?: number;
}
/** Event booking: the halls, the kinds of event the venue hosts, how far ahead it books. */
export interface SiteEvents { on: boolean; halls: EventHall[]; kinds: string[]; days: number; timezone: string; note: string; /** The venue's plan with its halls on it (2026-11-01), optional. */ plan?: string }
export type EventSession = 'day' | 'evening' | 'full';
/** What's taken: hall → date → the sessions held. The first and last day a guest may pick. */
export interface EventCalendar { today: string; first: string; last: string; taken: Record<string, Record<string, EventSession[]>> }
/** The published website's event booking, for the tour's Plan an event (null when off). */
export const getSiteEvents = (id: string) =>
  request<{ events: SiteEvents | null }>(`${sitePath(id)}/events`).then((r) => r?.events ?? null).catch(() => null);
export const getEventCalendar = (id: string) => request<EventCalendar>(`${sitePath(id)}/events/availability`);
export const getPreviewEventCalendar = (id: string) => request<EventCalendar>(`${sitePath(id)}/preview/events/availability`);
export interface EventRequest {
  hall: string; date: string; session: EventSession; guests: number; occasion: string;
  name: string; phone: string; email?: string; notes?: string; formRenderedAt: number; website?: string;
}
export const requestEvent = (id: string, r: EventRequest) =>
  postBooking<{ ok: true; id?: string; uploadKey?: string; hallLabel?: string }>(`${sitePath(id)}/events`, r);
/** A guest's event plan (PDF or Word, 10 MB) for the hall booking they just made, with its one-time key. */
export const sendBookingPlan = (id: string, rid: string, key: string, file: File) =>
  request<{ ok: true }>(`${sitePath(id)}/reservations/${encodeURIComponent(rid)}/attachment?${new URLSearchParams({ key })}`, {
    method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': file.name.replace(/[^\x20-\x7e]/g, '') }
  });
/** The plan files a hall booking takes. */
export const PLAN_FILES = '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** The nights of a stay a room hotspot is booked: marked by the team, confirmed, or taken in the hotel's own engine. */
export const getHereRoom = (id: string, space: string, hotspot: string, checkin: string, checkout: string, guests: number) =>
  request<{ booked: string[]; engine: boolean }>(`${sitePath(id)}/requests/rooms?${new URLSearchParams({ space, hotspot, checkin, checkout, guests: String(guests) })}`);

/** Book now on a room, hall or table hotspot (server: POST /requests). What's booked comes from the published hotspot. */
export interface HereRequest {
  space: string; hotspot: string; guests: number; date: string; checkout?: string; session?: EventSession; occasion?: string; time?: string;
  name: string; phone: string; email?: string; notes?: string; formRenderedAt: number; website?: string;
}
export const requestHere = (id: string, r: HereRequest) =>
  postBooking<{ ok: true; id?: string; uploadKey?: string }>(`${sitePath(id)}/requests`, r);

export const requestStay = (id: string, r: StayRequest) =>
  postBooking<{ ok: true; id?: string; roomLabel?: string; rooms?: number; nights?: number }>(`${sitePath(id)}/stays`, r);

/** A full day (tables), full dates (rooms) or a taken part of a day (halls): the guest waits, and is told if a place is let go. */
export type WaitFor = ({ of: 'table'; date: string; time?: string; outlet?: string } | { of: 'room'; checkin: string; checkout: string; room?: string }
  | { of: 'hall'; date: string; session: EventSession; hall?: string; space?: string; hotspot?: string }) & { party: number };
export type WaitRequest = WaitFor & { name: string; phone: string; email?: string; website?: string; formRenderedAt: number };
export const joinWaitlist = (id: string, w: WaitRequest) =>
  postBooking<{ ok: true; id?: string }>(`${sitePath(id)}/waitlist`, w);

/** The AI concierge (server/src/routes/concierge.js): is it on for this project, and a question. */
export interface ConciergeShow { space: string; view?: string; hotspot?: string }
export const conciergeOn = (id: string) =>
  request<{ on: boolean }>(`/api/concierge/${encodeURIComponent(id)}`).then((r) => !!r?.on).catch(() => false);
export const askConcierge = (id: string, q: { question: string; history: { role: 'user' | 'assistant'; text: string }[]; space: string; lang: string }) =>
  request<{ answer: string; show: ConciergeShow | null }>(`/api/concierge/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify(q) });

/** A booking's statuses; a waitlist entry's are 'waiting', 'notified' (told a place may be free) and 'removed'. */
export type ReservationStatus = 'requested' | 'confirmed' | 'declined' | 'cancelled' | 'waiting' | 'notified' | 'removed';
/** A table booking, or with kind 'stay' a room booking (its `date` is the check-in, its `party` the guests). */
export interface Reservation {
  id: string; status: ReservationStatus; table: string; tableLabel: string; date: string; time: string; party: number;
  name: string; phone: string; email: string; notes: string; createdAt: string; updatedAt: string;
  delivery?: { sent: boolean; reason?: string }; guestDelivery?: { sent: boolean; reason?: string };
  kind?: 'stay' | 'wait' | 'event' | 'request';
  /** A Book now request from a hotspot: what it was for, in which space, at what price and deposit. */
  item?: string; spaceTitle?: string; price?: string; deposit?: string;
  /** An event's: its hall, its part of the day, what kind of event. */
  hall?: string; hallLabel?: string; session?: EventSession; occasion?: string; room?: string; roomLabel?: string; rooms?: number; checkin?: string; checkout?: string; nights?: number;
  /** A waitlist entry's: what they wait for, and when they were told. */
  of?: 'table' | 'room' | 'hall'; notifiedAt?: string;
  /** A table booking at one of the site's other dining places. */
  outlet?: string; outletName?: string;
  /** The team's "booked" mark (no guest), and a hotspot booking's place. */
  blocked?: boolean; space?: string; hotspot?: string;
  /** A hall booking's event plan, sent by the guest (download: bookingPlanUrl). */
  attachment?: { name: string; type: string; bytes: number };
}
/** A published room or hall hotspot the team can mark booked. */
export interface BookableHotspot { space: string; spaceTitle: string; hotspot: string; label: string; of: 'room' | 'hall' | 'table' }
export const getReservations = (id: string) =>
  request<{ reservations: Reservation[]; booking: SiteBooking | null; stays: SiteStays | null; events?: SiteEvents | null; dining?: DiningPlace[]; hotspots?: BookableHotspot[]; today: string; datesByZone?: Record<string, string> }>(`${sitePath(id)}/reservations`);
/** Mark a room, hall or table booked: a hotspot (space + hotspot), or the website's hall or room type. */
export type MarkBooked = { space?: string; hotspot?: string; hall?: string; room?: string; date?: string; session?: EventSession; checkin?: string; checkout?: string; time?: string; note?: string };
export const markBooked = (id: string, m: MarkBooked) =>
  request<Reservation>(`${sitePath(id)}/reservations/mark`, { method: 'POST', body: JSON.stringify(m) });
export const bookingPlanUrl = (id: string, rid: string) => `${SIGNED_IN_BASE}${sitePath(id)}/reservations/${encodeURIComponent(rid)}/attachment`;
export const setReservationStatus = (id: string, rid: string, status: ReservationStatus) =>
  request<Reservation & { waitlistTold?: number }>(`${sitePath(id)}/reservations/${encodeURIComponent(rid)}`, { method: 'PATCH', body: JSON.stringify({ status }) });

/** Who did what in a project, newest first (server/src/activity.js). */
export interface ActivityEntry { at: string; who: { id: string | null; name: string }; action: string; target: string; detail?: string }
export const getActivity = (propertyId: string) =>
  request<ActivityEntry[]>(`/api/properties/${encodeURIComponent(propertyId)}/activity`);

/** The team list and role changes. Admin-only — the server refuses anyone else. */
export const getTeam = () => request<SessionUser[]>('/api/team');
/** A one-time, 24-hour password reset link for a teammate; the admin sends it. */
export const makeResetLink = (id: string) =>
  request<{ path: string; expires: string }>(`/api/team/${encodeURIComponent(id)}/reset`, { method: 'POST' });
export const removeTeammate = (id: string) =>
  request<{ projectsReassigned: number }>(`/api/team/${encodeURIComponent(id)}`, { method: 'DELETE' });
/** Admin-only: what's stored per project, finished uploads nothing uses, unfinished uploads. */
export type StorageReport = {
  driver: 'local' | 's3'; totalBytes: number; totalFiles: number;
  projects: { id: string; title: string | null; assets: number; bytes: number }[];
  /** `sameAs`: other uploads with exactly the same files (checksums), i.e. this one is a duplicate. */
  unused: { id: string; files: number; bytes: number; uploadedAt: string | null; uploadedBy: string | null; sameAs?: string[] }[];
  ai: { month: string; calls: number; inputTokens: number; outputTokens: number; limit: number | null };
  unfinished: { id: string; ownerName: string | null; startedAt: string | null; lastActivityAt: string; stagedBytes: number; partialBytes: number; declaredBytes: number | null; finished: boolean }[];
};
export const getStorage = () => request<StorageReport>('/api/storage');
/** Admin-only: remove unfinished uploads idle for at least `idleDays`. */
/** Admin: copy an unused finished upload into the server's archive folder, check it, then remove it from storage. */
export const archiveUnusedUpload = (assetId: string) =>
  request<{ id: string; files: number; bytes: number; archivedTo: string }>('/api/storage/archive-unused', { method: 'POST', body: JSON.stringify({ assetId }) });
export const removeIdleUploads = (idleDays: number) =>
  request<{ removed: { id: string; bytes: number }[]; kept: { id: string; reason: string }[] }>('/api/storage/remove-idle-uploads', { method: 'POST', body: JSON.stringify({ idleDays }) });
/** "Forgot password": the server emails a reset link if the email has an account. */
export const requestPasswordReset = (email: string) =>
  request<{ ok: true }>('/api/auth/forgot', { method: 'POST', body: JSON.stringify({ email }) });
/** Set a new password from a reset link, and sign in with it. */
export const resetPasswordWith = (token: string, password: string) =>
  request<SessionReply>('/api/auth/reset', { method: 'POST', body: JSON.stringify({ token, password }) });
/** Change your own password. This browser stays signed in; every other session ends. */
export const changePassword = (current: string, password: string) =>
  request<SessionReply>('/api/auth/password', { method: 'POST', body: JSON.stringify({ current, password }) });
export const setTeamRole = (id: string, role: 'admin' | 'editor') =>
  request<SessionUser>(`/api/team/${encodeURIComponent(id)}/role`, { method: 'PATCH', body: JSON.stringify({ role }) });

/** The project last opened in this browser, so the list can point back to it. */
export const LAST_PROJECT_KEY = 'threedview.lastProject';

/** `null` takes the space out of every property. */
export const moveSceneToProperty = (sceneId: string, propertyId: string | null) =>
  request(`/api/scenes/${sceneId}/property`, { method: 'POST', body: JSON.stringify({ propertyId }) });

/** Renames one space's draft (its id, links and embeds stay); visitors see it after the next publish. */
export const renameSpace = (sceneId: string, title: string) =>
  request<{ id: string; title: string; was: string }>(`/api/scenes/${encodeURIComponent(sceneId)}`, { method: 'PATCH', body: JSON.stringify({ title }) });
/** Deletes one space: its draft and published versions. The project and its scan file stay. */
export const deleteScene = (sceneId: string) =>
  request(`/api/scenes/${encodeURIComponent(sceneId)}`, { method: 'DELETE' });

/* ---- publishing (§7.5) ---- */

/** What visitors see. Resolves null when the space isn't published. */
export const getPublishedScene = (id: string) =>
  request<SceneDoc>(`/api/scenes/${id}/published`).catch((err: Error) => {
    if (/not published/i.test(err.message)) return null;
    throw err;
  });

export interface PublishState {
  status: 'draft' | 'published';
  publishedVersion: number | null;
  publishedAt: string | null;
  blockers: string[];
  warnings: string[];
  /** The ready checklist (scan on the server, own start view, a track, a hotspot), of the saved draft. */
  ready: { key: string; label: string; done: boolean }[];
}
export interface PublishResult {
  published: boolean;
  version?: number;
  publishedAt?: string;
  blockers?: string[];
  warnings: string[];
}
export interface GalleryItem {
  id: string;
  title: string;
  tagline: string | null;
  publishedAt: string;
  version: number;
  trackCount: number;
  /** A path on the API (`/api/gallery/<id>/thumb.jpg?v=…`): prefix API_BASE_URL. */
  thumb: string | null;
  /** The project it's in (the hub page lists one project's). */
  propertyId?: string | null;
  /** Its night version's id, if it has one. */
  night?: string | null;
  format?: ModelFormat;
  /** Published, but its scan isn't on the server yet: shown as coming soon (one project's list only). */
  pending?: boolean;
}

/** One project in the public gallery (GET /api/gallery/projects), or with `single` a published
 *  space that belongs to no project (its id is the space's). */
export interface GalleryProject {
  id: string;
  /** Its tour address, tours.rcaas.tech/<address> (the id unless changed); a project only. */
  address?: string;
  single?: boolean;
  title: string;
  line: string | null;
  kind: string | null;
  status: 'in-progress' | 'delivered' | 'archived' | null;
  /** A path on the API: prefix API_BASE_URL. */
  cover: string | null;
  /** Its focal point as CSS object-position ("50% 30%"), when the owner chose the cover. */
  coverPos?: string | null;
  /** How many spaces of each kind: { lcc2: 3, image360: 2 }. */
  formats: Partial<Record<ModelFormat, number>>;
  updatedAt: string;
  spaces: { id: string; title: string; thumb: string | null; format: ModelFormat; pending?: boolean }[];
}
export const getGalleryProjects = () => request<GalleryProject[]>('/api/gallery/projects');

/** What each kind of space is called, one and many (the gallery cards). */
export const KIND_WORDS: Record<ModelFormat, [string, string]> = {
  lcc2: ['3D scan', '3D scans'],
  glb: ['3D model', '3D models'],
  video360: ['360° video', '360° videos'],
  image360: ['360° photo', '360° photos']
};
/** { lcc2: 3, image360: 1 } → "3 3D scans · 1 360° photo" */
export const whatsInside = (formats: GalleryProject['formats']) =>
  (Object.entries(formats) as [ModelFormat, number][])
    .map(([f, n]) => `${n} ${(KIND_WORDS[f] ?? ['space', 'spaces'])[n === 1 ? 0 : 1]}`)
    .join(' · ');
/** Lists show each space once: a night version is reached from its day space. */
export const withoutNightVersions = (list: GalleryItem[]) =>
  list.filter((s) => !list.some((d) => d.id !== s.id && d.night === s.id));

export const getPublishState = (id: string) => request<PublishState>(`/api/scenes/${id}/publish`);

/** Resolves with the blockers instead of throwing when publish is refused. */
export async function publishSceneNow(id: string): Promise<PublishResult> {
  const key = sceneKey(id);
  const res = await send(`${key}/publish`, { method: 'POST', credentials: 'include', headers: revisionHeaders(key) });
  const body = await res.json().catch(() => ({}));
  if (res.ok) { rememberRevision(key, res); return body as PublishResult; }
  if (res.status === 422) return body as PublishResult;
  throw new ApiError(body.error || `${res.status} ${res.statusText}`, res.status);
}
export const unpublishScene = (id: string) => request(`/api/scenes/${id}/unpublish`, { method: 'POST' });
export const revertScene = (id: string) => request<SceneDoc>(`${sceneKey(id)}/revert`, { method: 'POST' }, sceneKey(id));
/** Every published version of a space, newest first. */
export interface SceneVersion { version: number; publishedAt: string | null; title: string }
export const getVersions = (id: string) => request<SceneVersion[]>(`/api/scenes/${id}/versions`);
/** Put published version `version` back — as the draft, or live at once with `publish`. */
export const restoreVersion = (id: string, version: number, publish = true) =>
  request<{ doc: SceneDoc; publish?: PublishResult }>(`${sceneKey(id)}/restore`, { method: 'POST', body: JSON.stringify({ version, publish }) }, sceneKey(id));
export const getGallery = () => request<GalleryItem[]>('/api/gallery');
/** Draw (or redraw) a space's floor plan from its scan; stored with the asset. */
export const buildFloorPlan = (assetId: string, title: string) =>
  request<{ size: [number, number]; floorArea: number; walls: number }>(
    `/api/assets/${assetId}/floorplan?title=${encodeURIComponent(title)}`, { method: 'POST' });

/** Your own floor plan image for a space (an architect's drawing): PNG, JPEG
 *  or WebP, 15 MB at most. Replaces any uploaded before; the one drawn from
 *  the scan stays. Resolves the stored path, e.g. `floorplan/uploaded.png`. */
export const uploadFloorPlan = (assetId: string, file: File) =>
  request<{ path: string; bytes: number }>(`/api/assets/${assetId}/floorplan/upload`, {
    method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' }
  });

export const removeFloorPlan = (assetId: string) =>
  request(`/api/assets/${assetId}/floorplan/upload`, { method: 'DELETE' });
/** Name the rooms of a plan drawn from the scan: { r1: 'Lobby' }; '' puts a
 *  room back to its number. The server redraws every copy of the plan. */
export const renameFloorPlanRooms = (assetId: string, names: Record<string, string>) =>
  request<{ rooms: { id: string; name: string; area: number }[] }>(
    `/api/assets/${assetId}/floorplan/rooms`, { method: 'PATCH', body: JSON.stringify({ names }) });
/** The author's marks for a drawn plan, in the scan's own frame (server
 *  floorplan.js cleanMarks): rooms traced corner by corner, doors and windows
 *  side to side. Saved whole; the next redraw follows them. */
export type ScanPoint = [number, number, number];
export interface PlanMarks {
  rooms: { corners: ScanPoint[] }[];
  openings: { kind: 'door' | 'window'; a: ScanPoint; b: ScanPoint }[];
}
export const saveFloorPlanMarks = (assetId: string, marks: PlanMarks) =>
  request<PlanMarks>(`/api/assets/${assetId}/floorplan/marks`, { method: 'PUT', body: JSON.stringify(marks) });
/** For server components, which have no browser cookies or CORS to worry about. */
export const API_BASE_URL = API_BASE;

/** 'staff': a client's staff account, invited to answer a project's guests (no studio editing). */
export interface SessionUser { id: string; name: string; email: string; role: 'admin' | 'editor' | 'staff' }
export const ROLE_NAME: Record<SessionUser['role'], string> = { admin: 'Admin', editor: 'Editor', staff: 'Client staff' };
interface SessionReply { authenticated: boolean; user: SessionUser | null }

/** `email` omitted = the legacy shared editor password (server/.env
 *  EDITOR_PASSWORD), still used by the uploader's inline sign-in. */
export const login = (password: string, email?: string) =>
  request<SessionReply>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });

/** Needs the team access code — see server/src/routes/auth.js for why. */
export const signup = (fields: { name: string; email: string; password: string; accessCode: string }) =>
  request<SessionReply>('/api/auth/signup', { method: 'POST', body: JSON.stringify(fields) });

export const logout = () => request('/api/auth/logout', { method: 'POST' });

export const getSession = () => request<SessionReply>('/api/auth/session');

/** A space's embed key and the websites allowed to frame it (server/src/
 *  routes/embed.js). Studio-only. `rotate` retires every snippet handed out
 *  before; `sites` replaces the list (empty: any website). */
export interface EmbedSettings { key: string; version: number; sites: string[] }
export const getEmbed = (sceneId: string) => request<EmbedSettings>(`/api/embed/${encodeURIComponent(sceneId)}`);
export const setEmbed = (sceneId: string, patch: { rotate?: true; sites?: string[] }) =>
  request<EmbedSettings>(`/api/embed/${encodeURIComponent(sceneId)}`, { method: 'POST', body: JSON.stringify(patch) });

/** Public: may this page show this space in a frame? `from` is the origin of
 *  the page it's inside. `reason`: 'key' (wrong or retired), 'site', 'unknown'. */
export const checkEmbed = (space: string, key: string, from: string) =>
  request<{ ok: boolean; reason?: string }>(
    `/api/embed/check?space=${encodeURIComponent(space)}&key=${encodeURIComponent(key)}&from=${encodeURIComponent(from)}`);

/** Public — no session needed. `payload` must include `sceneId` and
 *  `formRenderedAt` (Date.now() when the form first appeared — the backend's
 *  bot-timing check needs it, see server/src/routes/leads.js). */
/**
 * Where this visitor came from (2026-10-13), for the monthly report's sources:
 * the link's ?src= or utm_source (QR codes and campaign links carry one), else
 * the site that linked here, else null ("direct"). A tour inside one of our own
 * pages (a client website's frame) reads that page's link and referrer instead,
 * so the website's visitors keep their source. The server tidies the name.
 */
let cached: string | null | undefined;

export function visitSource(): string | null {
  if (cached !== undefined || typeof window === 'undefined') return cached ?? null;
  let page: Window = window;
  try { if (window.parent !== window && window.parent.location.host === location.host) page = window.parent; } catch { /* another site's frame */ }
  const q = new URLSearchParams(page.location.search);
  const named = q.get('src') || q.get('utm_source');
  if (named) return (cached = named.slice(0, 40));
  try {
    const ref = page.document.referrer ? new URL(page.document.referrer) : null;
    if (ref && ref.host !== location.host) return (cached = ref.hostname);
    if (ref) return (cached = 'rcaas'); // from our own pages: Live tours, a project page
    return (cached = page !== window ? 'website' : null);
  } catch {
    return (cached = null);
  }
}

/** Every enquiry carries where its visitor came from (visitSource), for the report. */
export const submitLead = (payload: Record<string, unknown>) =>
  request('/api/leads', { method: 'POST', body: JSON.stringify({ source: visitSource(), ...payload }) });

/* ------------------------------------------------------------------ */
/* Asset upload (CLAUDE.md §7.1, §9). Editor-only.                     */
/* ------------------------------------------------------------------ */

/** `property`: the project the upload is for; the server files it in that project's storage folder. */
export const createAsset = (files?: { relPath: string; bytes: number }[], property?: string | null) =>
  request<{ assetId: string }>('/api/assets', { method: 'POST', body: files || property ? JSON.stringify({ files, ...(property ? { property } : {}) }) : undefined });

/** Reports bytes already staged for `relPath` — 0 for a fresh file, more if
 *  resuming a dropped connection. Never throws on a not-yet-started file. */
export const initAssetFile = (assetId: string, relPath: string, signal?: AbortSignal) =>
  request<{ relPath: string; bytesReceived: number }>(`/api/assets/${assetId}/files`, {
    method: 'POST',
    signal,
    body: JSON.stringify({ relPath })
  });

/** A 409 here isn't a failure — it means the server's view of `relPath`
 *  is ahead of the caller's (a retried chunk that actually landed); the
 *  response still carries the real `bytesReceived` to resync to. */
export async function uploadAssetChunk(
  assetId: string,
  relPath: string,
  offset: number,
  chunk: Blob,
  signal?: AbortSignal
): Promise<{ ok: boolean; bytesReceived: number }> {
  const path = `/api/assets/${encodeURIComponent(assetId)}/files/chunk?relPath=${encodeURIComponent(relPath)}&offset=${offset}`;
  const options = { method: 'PUT', credentials: 'include' as const, headers: { 'Content-Type': 'application/octet-stream' }, body: chunk, signal };
  for (let attempt = 0; ; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 200 * 2 ** (attempt - 1)));
    signal?.throwIfAborted();
    let res: Response;
    try {
      // Resend the identical offset and bytes. If the first request arrived but
      // its response was lost, the server returns 409 with the current offset.
      res = await send(path, options);
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt < 3) continue;
      throw error;
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 409) {
      if (attempt < 3 && (res.status === 408 || res.status === 429 || res.status >= 500)) continue;
      throw new Error(body.error || `${res.status} ${res.statusText}`);
    }
    const bytes = body.bytesReceived;
    if (!Number.isSafeInteger(bytes) || bytes < 0 || (res.ok && bytes !== offset + chunk.size)) {
      throw new Error('The upload server returned invalid progress. Try the upload again.');
    }
    return { ok: res.ok, bytesReceived: bytes };
  }
}

/** How a finalize is going (server routes/assets.js jobView). */
interface FinalizeView<T> {
  assetId: string;
  status: 'uploading' | 'processing' | 'validated' | 'ready' | 'failed';
  result?: T;
  error?: string;
  code?: number;
}
export interface FinishOptions {
  /** Check the upload without storing it yet (the New project dialog, before its project exists). */
  hold?: boolean;
  /** Store it in this project's storage folder. */
  property?: string;
  /** Called while the server stores the files (after the bytes are all sent). */
  onProcessing?: () => void;
  signal?: AbortSignal;
}

export const getUploadStatus = (assetId: string, signal?: AbortSignal) =>
  request<FinalizeView<unknown>>(`/api/assets/${encodeURIComponent(assetId)}/finalize`, { signal });

/**
 * Finalize runs on the server in the background (a large scan's copy to storage can outlast a
 * proxy's timeout): start it, then ask how it's going until it's done. A failed job throws an
 * ApiError with its own status (4xx: the upload is refused; 5xx: finishing again can retry).
 */
async function finishUpload<T>(assetId: string, kind: '' | 'audio' | 'video360' | 'image360', { onProcessing, signal, ...body }: FinishOptions = {}): Promise<T | null> {
  const url = `/api/assets/${encodeURIComponent(assetId)}/finalize`;
  let view = await request<FinalizeView<T>>(`${url}?async=1${kind ? `&kind=${kind}` : ''}`, { method: 'POST', signal, body: JSON.stringify(body) });
  // an API from before background finalize answers with the result itself
  if (view && !('status' in view)) return view as unknown as T;
  for (let wait = 500, misses = 0; view?.status === 'processing';) {
    onProcessing?.();
    await new Promise((r) => setTimeout(r, wait));
    signal?.throwIfAborted();
    try {
      view = await request<FinalizeView<T>>(url, { signal });
      misses = 0;
      wait = Math.min(wait * 1.5, 4000);
    } catch (e) {
      signal?.throwIfAborted();
      if (++misses >= 5) throw e; // a few network blips while it works are fine
    }
  }
  if (view?.status === 'failed') throw new ApiError(view.error || 'Processing the upload failed.', view.code ?? 500);
  return view?.result ?? null;
}

export const finalizeAsset = (assetId: string, opts?: FinishOptions) => finishUpload<UploadResult>(assetId, '', opts);

/** One .m4a, at most 2 MB — the server checks it really is one (§6.3). */
export const finalizeAudio = (assetId: string, opts?: FinishOptions) => finishUpload<AudioUploadResult>(assetId, 'audio', opts);
/** A 360 camera video (MP4/MOV/WebM, equirectangular) as a space of its own. */
export const finalizeVideo360 = (assetId: string, opts?: FinishOptions) => finishUpload<UploadResult>(assetId, 'video360', opts);
/** A 360 photo (JPEG/PNG/WebP, equirectangular 2:1) as a space of its own. */
export const finalizeImage360 = (assetId: string, opts?: FinishOptions) => finishUpload<UploadResult>(assetId, 'image360', opts);

export const deleteAsset = (assetId: string) => request(`/api/assets/${assetId}`, { method: 'DELETE' });

/** Private studio media must stay on the studio origin: SDK workers and
 * native images/video then send the host-only cookie without custom SDK flags. */
export function studioAssetContext(): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  const base = process.env.NEXT_PUBLIC_BASE_PATH || '';
  const pathname = base && window.location.pathname.startsWith(`${base}/`) ? window.location.pathname.slice(base.length) : window.location.pathname;
  if (/^\/studio(?:\/|$)/.test(pathname)) return true;
  try { return !!process.env.NEXT_PUBLIC_STUDIO_URL && new URL(process.env.NEXT_PUBLIC_STUDIO_URL).origin === window.location.origin; }
  catch { return false; }
}
export const assetUrl = (assetId: string, relPath: string) =>
  `${studioAssetContext() ? process.env.NEXT_PUBLIC_BASE_PATH || '' : API_BASE}/api/assets/${assetId}/${relPath}`;
export const assetPathUrl = (value: string) => {
  const split = value.indexOf('/');
  return assetUrl(value.slice(0, split), value.slice(split + 1));
};

/** A link that is safe to put in a visitor's page: http(s) only, never
 *  javascript: or data:. Anything else comes back null — don't render it. */
export function safeUrl(u: string | undefined | null): string | null {
  const s = (u ?? '').trim();
  return /^https?:\/\/\S+$/i.test(s) ? s : null;
}

/** A path on the API (a gallery or view picture) as a full URL. Data URLs
 *  (the studio's own thumbnails) and full URLs pass through. */
export const apiUrl = (path: string | null | undefined) => (path ? (path.startsWith('/api/assets/') ? assetPathUrl(path.slice('/api/assets/'.length)) : path.startsWith('/') ? `${API_BASE}${path}` : path) : null);

/** A WhatsApp chat with the visitor's first line already typed. */
export const whatsappHref = (number: string, text: string) =>
  `https://wa.me/${number.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;

/** Scene documents address uploads as `asset://<assetId>/<relPath>` (§9);
 *  this turns one into a URL the browser can fetch. Plain http(s) passes
 *  through (hand-typed image/video links); anything else is null. */
export function resolveAsset(ref: string | undefined | null): string | null {
  const m = /^asset:\/\/([A-Za-z0-9_-]+)\/(.+)$/.exec(ref ?? '');
  if (m) return assetUrl(m[1], m[2].split('/').map(encodeURIComponent).join('/'));
  return safeUrl(ref);
}
