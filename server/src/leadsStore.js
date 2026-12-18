/**
 * Lead storage (CLAUDE.md §6.4). One document per lead (docStore.js 'leads':
 * data/leads/<id>.json, or app.leads). Leads are never edited after intake,
 * only listed, so this is intentionally simpler than store.js (no update path).
 */
import { randomUUID } from 'crypto';
import * as docs from './docStore.js';

export async function saveLead(lead) {
  const id = randomUUID();
  const record = { id, createdAt: new Date().toISOString(), ...lead };
  await docs.create('leads', id, record);
  return record;
}

/** Leads are never edited, but what happened to their email is recorded. */
export async function setLeadDelivery(id, delivery) {
  const lead = await docs.get('leads', id);
  if (!lead) throw Object.assign(new Error(`No lead ${id}.`), { code: 'ENOENT' });
  await docs.put('leads', id, { ...lead, delivery });
}

/** One CSV row, Excel-safe: quoted, and a cell a stranger started with
 *  = + - @ (or a tab/CR) gets a leading ' so Excel shows it instead of
 *  running it as a formula. */
const cell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export function leadsCsv(leads) {
  const head = ['Received', 'Name', 'Phone', 'Email', 'Space', 'Looking for', 'Dates', 'Message', 'Was looking at', 'Emailed'];
  const rows = leads.map((l) => [
    l.createdAt, l.name, l.phone, l.email, l.sceneName || l.sceneId, l.requirement, l.dates, l.message, l.hotspotLabel,
    l.delivery ? (l.delivery.sent ? 'yes' : `no: ${l.delivery.reason}${l.delivery.nextAt ? ' (trying again)' : ''}`) : ''
  ]);
  // BOM so Excel reads it as UTF-8 (Nepali names), CRLF as Excel expects
  return '﻿' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export async function listLeads() {
  const leads = (await docs.list('leads')).map(({ doc }) => doc);
  return leads.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
