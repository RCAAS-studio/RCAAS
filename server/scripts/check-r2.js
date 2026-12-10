#!/usr/bin/env node
/**
 * Checks the R2 (S3) settings against the real bucket before ASSET_DRIVER=s3 (2026-12-10): writes
 * one small probe object, reads it back whole and as a byte range (the tour streams scan tiles
 * by range), lists it, makes sure the bucket refuses an unsigned read, deletes it, then says what
 * the bucket holds. Touches nothing else and prints no secret. Settings from server/.env;
 * variables already set win, so production runs it with its own api.env values.
 *
 *   cd server && npm run r2:check
 */
import 'dotenv/config';
import { Readable } from 'node:stream';
import { createS3Driver } from '../src/storage-s3.js';

const env = process.env;
const pass = (m) => console.log(`ok   ${m}`);
const fail = (m) => { console.error(`FAIL ${m}`); process.exitCode = 1; };
const check = (good, okText, failText) => (good ? pass(okText) : fail(failText));
const text = async (stream) => { let s = ''; for await (const c of stream) s += c; return s; };

let s3;
try { s3 = createS3Driver(env); } catch (e) { fail(e.message); process.exit(1); }
const endpoint = new URL(env.S3_ENDPOINT);
console.log(`Bucket ${env.S3_BUCKET} at ${endpoint.host}, legacy folder "${env.S3_PREFIX ?? 'assets/'}"\n`);
if (endpoint.protocol !== 'https:') fail('S3_ENDPOINT must start with https://');
if (!/^[0-9a-f]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint.hostname)) console.log('note S3_ENDPOINT is not an R2 account endpoint (https://<account-id>.r2.cloudflarestorage.com)');
if ((env.S3_REGION || 'auto') !== 'auto' && endpoint.hostname.endsWith('.r2.cloudflarestorage.com')) fail('R2 wants S3_REGION=auto');

const id = `ast_r2check_${Date.now()}`; // an asset id no upload has: never served, removed below
const body = `rcaas r2 check ${id}`;
try {
  await s3.put(id, 'probe.txt', Readable.from([body]), 'text/plain');
  pass('write');
  const { bytes } = await s3.stat(id, 'probe.txt');
  check(bytes === body.length, 'size', `size: ${bytes}, expected ${body.length}`);
  check((await text(s3.get(id, 'probe.txt'))) === body, 'read', 'read back differs');
  check((await text(s3.get(id, 'probe.txt', { range: { start: 0, end: 4 } }))) === 'rcaas', 'byte range', 'byte range read differs');
  check((await s3.list(id)).includes('probe.txt'), 'list', 'list misses the probe');
  // the bucket itself must stay private: visitors get scans through the API, which checks access
  const key = `${env.S3_PREFIX ?? 'assets/'}${id}/probe.txt`;
  const anon = await fetch(`${env.S3_ENDPOINT.replace(/\/$/, '')}/${env.S3_BUCKET}/${key}`).catch(() => null);
  check(!anon || anon.status >= 400, 'unsigned read refused', `an unsigned read got ${anon?.status}: make the bucket private`);
} catch (e) {
  fail(e.message);
} finally {
  await s3.remove(id).catch((e) => fail(`clean-up: ${e.message}`));
}
check(!(await s3.exists(id).catch(() => true)), 'delete', 'the probe is still there');

const inv = await s3.inventory();
const total = [...inv.values()].reduce((n, a) => n + a.bytes, 0);
console.log(`\nThe bucket holds ${inv.size} upload(s), ${(total / 1048576).toFixed(1)} MB.`);
console.log(process.exitCode ? '\nNot ready: fix the lines marked FAIL.' : '\nReady: next, npm run assets:push (see deploy/README.md, "Moving scans to R2").');
console.log('Also in the Cloudflare dashboard: the bucket\'s public access (r2.dev and custom domains) stays off.');
