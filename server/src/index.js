import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { scenesRouter, galleryRouter } from './routes/scenes.js';
import { authRouter } from './routes/auth.js';
import { embedRouter } from './routes/embed.js';
import { leadsRouter, retryLeadEmails } from './routes/leads.js';
import { retryOutbox } from './outbox.js';
import { assetsRouter } from './routes/assets.js';
import { propertiesRouter } from './routes/properties.js';
import { teamRouter } from './routes/team.js';
import { storageRouter } from './routes/storage.js';
import { statsRouter } from './routes/stats.js';
import { conciergeRouter } from './routes/concierge.js';
import { sitesRouter, publishDue } from './routes/sites.js';
import { reservationsRouter } from './routes/reservations.js';
import { demoEngineRouter } from './routes/demoEngine.js';
import { originAllowed } from './publicUrls.js';
import { promises as fsp } from 'node:fs';
import { DATA_DIR } from './dataDir.js';
import { openDocumentStore, DOCUMENT_STORE } from './docStore.js';
import { fileURLToPath } from 'url';
import path from 'path';

// Accounts in Postgres when DATABASE_URL is set (usersStore.js): bring its tables up to date first.
// Documents follow DOCUMENT_STORE (docStore.js); openDocumentStore refuses a mode that would read
// a stale copy (deploy/DOCUMENTS.md).
const db = process.env.DATABASE_URL ? await import('./db.js') : null;

const app = express();
const PORT = Number(process.env.PORT) || 4000;
const DEV = process.env.NODE_ENV !== 'production';
const HERE = path.dirname(fileURLToPath(import.meta.url));

// Live on the example secrets, anyone could sign themselves a studio session;
// on a short one, a single session token lets them guess it offline, then do the same.
for (const [k, min] of [['SESSION_SECRET', 32], ['EMBED_TOKEN_SECRET', 32], ['EDITOR_PASSWORD', 12]]) {
  if (!DEV && (!process.env[k] || process.env[k].startsWith('change-me') || process.env[k].length < min)) {
    console.error(`[server] ${k} is unset, the example value or under ${min} characters; set it in server/.env (openssl rand -hex 32)`);
    process.exit(1);
  }
}
let listener;
let stopping = false;
function stopAfterLockLoss() {
  stopping = true;
  console.error('[documents] Lost the PostgreSQL lock connection. Shutting down the API.');
  if (!listener) process.exit(1);
  listener.close(() => process.exit(1));
  setTimeout(() => process.exit(1), 1000).unref();
}
try {
  if (db) await db.migrate();
  await openDocumentStore({ onLockLost: stopAfterLockLoss });
} catch (err) {
  console.error(`[server] ${err.message}`);
  process.exit(1);
}
console.log(`[server] documents: ${DOCUMENT_STORE === 'postgres' ? 'PostgreSQL' : `files in ${DATA_DIR}`}`);
app.use((req, res, next) => {
  if (stopping) return res.status(503).json({ error: 'Service temporarily unavailable.' });
  next();
});
// Which pages may call the API (publicUrls.js originAllowed): the site (CLIENT_ORIGIN), our own
// studio, tours and client-website hosts, the API's own host (each public host hands /api to the
// API, so the studio's cookie stays on the studio's host), and in development any localhost port
// (Next on 3000, API on 4000; Next moves to 3001 by itself when 3000 is taken).
const allowed = (req) => originAllowed(req.headers.origin, req.hostname, DEV);

// req.ip must be the visitor's, or every rate limit is one bucket shared by everybody. Only the
// proxies listed are believed, so it can't be spoofed. Default: one on loopback (nginx, IIS ARR on
// this machine). Behind Cloudflare, ARR passes on Cloudflare's edge address, so TRUST_PROXY lists
// loopback plus Cloudflare's ranges (server/.env.example). /api/health in development shows the
// address the API sees for you.
app.set('trust proxy', process.env.TRUST_PROXY ? process.env.TRUST_PROXY.split(',').map((s) => s.trim()).filter(Boolean) : 'loopback');
app.disable('x-powered-by');
// Every answer: browsers take the declared type as given (no sniffing a
// file into a page), send no full referrer to other sites, and never show
// the API inside a frame. Nothing here is meant to be framed.
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' });
  next();
});
app.use(cors((req, done) => done(null, { origin: allowed(req), credentials: true, exposedHeaders: ['X-Draft-Revision'] })));
// CORS alone only prevents reading a response; refuse cross-origin cookie writes too.
app.use((req, res, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin && !allowed(req)) {
    return res.status(403).json({ error: 'This request origin is not allowed.' });
  }
  next();
});
app.use(cookieParser());
// 2 MB for every JSON body, except a space's save (PUT /api/scenes/:id): its views' pictures are
// data URLs, and a space with many views went past 2 MB ("request entity too large" on publish,
// which saves first). That route reads its own body, larger, after sign-in (routes/scenes.js).
const json = express.json({ limit: '2mb' });
app.use((req, res, next) => (req.method === 'PUT' && /^\/api\/scenes\/[^/]+\/?$/.test(req.path) ? next() : json(req, res, next)));

// In development it says which copy of the API this is, so a new one (or
// scripts/dev.mjs) can recognise and stop a copy an editor left running.
// With a database it is also asked, so an uptime monitor sees the database go down.
// For an uptime monitor: 503 when the database, a writable DATA_DIR or free disk
// (HEALTH_MIN_FREE_MB, default 1024) fails; the reason goes to the log, not the reply.
app.get('/api/health', async (req, res) => {
  const failing = [];
  if (db && !(await db.pool.query('select 1').then(() => true, () => false))) failing.push('database');
  const probe = path.join(DATA_DIR, `.health-${process.pid}`);
  try { await fsp.writeFile(probe, 'ok'); await fsp.rm(probe, { force: true }); } catch { failing.push('data folder not writable'); }
  try {
    const { bavail, bsize } = await fsp.statfs(DATA_DIR);
    const freeMb = Math.floor((bavail * bsize) / 1048576);
    if (freeMb < (Number(process.env.HEALTH_MIN_FREE_MB) || 1024)) failing.push(`disk low: ${freeMb} MB free`);
  } catch { failing.push('disk space unreadable'); }
  const ok = !failing.length;
  if (!ok) console.warn('[health]', failing.join('; '));
  res.status(ok ? 200 : 503).json(DEV ? { ok, failing, service: 'rcaas-api', pid: process.pid, dir: HERE, ip: req.ip } : { ok });
});
app.use('/api/scenes', scenesRouter);
app.use('/api/gallery', galleryRouter);
app.use('/api/auth', authRouter);
app.use('/api/embed', embedRouter);
app.use('/api/leads', leadsRouter);
app.use('/api/assets', assetsRouter);
app.use('/api/properties', propertiesRouter);
app.use('/api/team', teamRouter);
app.use('/api/storage', storageRouter);
app.use('/api/stats', statsRouter);
app.use('/api/concierge', conciergeRouter);
app.use('/api/sites', reservationsRouter);
// a pretend hotel engine, for showing Book now with an engine's availability on this PC
if (DEV || process.env.DEMO_ENGINE === '1') app.use('/api/demo-engine', demoEngineRouter);
app.use('/api/sites', sitesRouter);

// An error we raised on purpose carries a status and says what went wrong;
// anything else (a file or database failure) is logged here and the visitor
// gets a plain sentence, never its message, which can name paths and tables.
// Express knows an error handler by its four arguments, so `next` stays.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong on our side. Try again in a moment.' });
});

/**
 * Listen on PORT. If it's taken by an earlier copy of this same API (VS Code
 * closed without stopping it), stop that copy and take the port back; if
 * something else has it, move up a port (at most ten) and say so, since the
 * site must then be pointed at the new one (scripts/dev.mjs does that itself).
 */
async function sameApiOn(port) {
  try {
    const h = await (await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) })).json();
    return h?.service === 'rcaas-api' && h.dir === HERE && h.pid !== process.pid ? h.pid : null;
  } catch {
    return null;
  }
}

function listen(port, tries = 0) {
  if (stopping) return;
  const server = app.listen(port, process.env.HOST || (DEV ? undefined : '127.0.0.1'), () => {
    console.log(`[server] splatspace API listening on http://localhost:${port}`);
    if (port !== PORT) {
      console.warn(`[server] (not ${PORT}: it was taken). Point the site here: NEXT_PUBLIC_API_URL=http://localhost:${port}\n` +
        '[server] or start both with "npm run dev" at the project root, which does it for you.');
    }
  });
  listener = server;
  server.on('error', async (err) => {
    if (!DEV) { console.error(`[server] ${err.code}: unable to listen on the configured port ${port}`); process.exit(1); }
    if (err.code !== 'EADDRINUSE' || tries >= 10) throw err;
    const stale = !db && tries === 0 ? await sameApiOn(port) : null;
    if (stale) {
      console.warn(`[server] an earlier copy of this API (pid ${stale}) still holds :${port}; stopping it`);
      try { process.kill(stale); } catch { /* already gone */ }
      await new Promise((r) => setTimeout(r, 1000));
      return listen(port, tries + 1);
    }
    console.warn(`[server] port ${port} is in use; trying ${port + 1}`);
    listen(port + 1, tries + 1);
  });
}
listen(PORT);

// Websites scheduled to go live (routes/sites.js) and enquiry emails due a retry (routes/leads.js), checked every 30 s.
const tick = () => {
  if (stopping) return;
  publishDue().then((n) => n && console.log(`[sites] published ${n} scheduled website(s)`)).catch((err) => console.warn('[sites] schedule:', err.message));
  retryLeadEmails().then((n) => n && console.log(`[leads] sent ${n} enquiry email(s) on retry`)).catch((err) => console.warn('[leads] retry:', err.message));
  retryOutbox().then((n) => n && console.log(`[outbox] sent ${n} booking notice(s) on retry`)).catch((err) => console.warn("[outbox] retry:", err.message));
};
setInterval(tick, Number(process.env.SCHEDULE_TICK_MS) || 30000).unref();
tick();
