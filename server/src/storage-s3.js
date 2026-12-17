/**
 * The S3-compatible storage driver (2026-09-28): uploaded splats live in one
 * cloud bucket instead of on the PC that uploaded them, so every PC — and the
 * hosted API — serves the same files. Works with Cloudflare R2, Backblaze B2,
 * AWS S3, MinIO, Wasabi, Supabase Storage: anything that speaks S3.
 *
 * No SDK: requests are signed with AWS Signature V4 using node:crypto and
 * sent with node:http(s). Path-style addressing (<endpoint>/<bucket>/<key>).
 * Keys are `${S3_PREFIX}${assetId}/${relPath}` (prefix defaults to assets/), or, for an upload
 * made for a project since 2026-11-27, `<project prefix>/assets/${assetId}/${relPath}`
 * (store.js storagePrefix, read from the asset's record through `folderOf`).
 *
 * Switched on in server/.env (see .env.example):
 *   ASSET_DRIVER=s3
 *   S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
 *   S3_BUCKET=rcaas-assets      S3_REGION=auto (R2) or e.g. us-east-1
 *   S3_ACCESS_KEY_ID=…          S3_SECRET_ACCESS_KEY=…
 */
import { createHash, createHmac } from 'crypto';
import { createReadStream, createWriteStream, promises as fs } from 'fs';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { pipeline } from 'stream/promises';
import { randomUUID } from 'crypto';

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** RFC 3986 encoding, as S3's canonical request wants it. */
export const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const hmac = (key, s) => createHmac('sha256', key).update(s).digest();

/**
 * AWS Signature V4 for one request: returns the Authorization header value.
 * Pure (the clock and credentials come in), so it's checked against AWS's own
 * published example in the tests.
 */
export function signV4({ method, path: uriPath, query = {}, headers, payloadHash, amzDate, region, accessKeyId, secretAccessKey }) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const names = Object.keys(h).sort();
  const canonicalQuery = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
  const canonicalRequest = [
    method, uriPath, canonicalQuery,
    names.map((k) => `${k}:${h[k]}\n`).join(''), names.join(';'), payloadHash
  ].join('\n');
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
}

/** A project folder name: a lowercase slug (store.js storageSlug). */
const FOLDER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function createS3Driver(env = process.env, { folderOf = async () => null } = {}) {
  const endpoint = new URL(env.S3_ENDPOINT);
  const bucket = env.S3_BUCKET;
  const region = env.S3_REGION || 'auto';
  const prefix = env.S3_PREFIX ?? 'assets/';
  const creds = { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY };
  for (const [k, v] of Object.entries({ S3_ENDPOINT: env.S3_ENDPOINT, S3_BUCKET: bucket, S3_ACCESS_KEY_ID: creds.accessKeyId, S3_SECRET_ACCESS_KEY: creds.secretAccessKey })) {
    if (!v) throw new Error(`ASSET_DRIVER=s3 needs ${k} in server/.env`);
  }
  const lib = endpoint.protocol === 'http:' ? http : https;
  const agent = new lib.Agent({ keepAlive: true, maxSockets: 32 }); // tiles come in bursts
  const base = endpoint.pathname.replace(/\/$/, '');

  /** Where an asset's files live: its project's folder, else the legacy prefix. */
  const keyOf = async (assetId, rel = '') => {
    const folder = await folderOf(assetId);
    if (folder && !FOLDER.test(folder)) throw new Error('Invalid storage folder for this asset.');
    return folder ? `${folder}/assets/${assetId}/${rel}` : `${prefix}${assetId}/${rel}`;
  };
  /** The asset id a key belongs to, in either layout ('' for anything else, e.g. backups). */
  const idOf = (key) => {
    const [folder, kind, id, ...rest] = key.split('/');
    if (kind === 'assets' && FOLDER.test(folder) && /^ast_[a-zA-Z0-9_-]+$/.test(id ?? '') && rest.length) return id;
    // legacy; an asset id has no dot, so an empty S3_PREFIX never lists backups.private/ as one
    const legacy = key.startsWith(prefix) ? key.slice(prefix.length).split('/')[0] : '';
    return /^[a-zA-Z0-9_-]+$/.test(legacy) ? legacy : '';
  };
  const uriFor = (key) => `${base}/${enc(bucket)}/${key.split('/').map(enc).join('/')}`;

  /** One signed request. Resolves with the response (body unread) — or rejects on network trouble. */
  function request(method, key, { query = {}, headers = {}, body = null, payloadHash = 'UNSIGNED-PAYLOAD', signal } = {}) {
    const uriPath = key === null ? `${base}/${enc(bucket)}` : uriFor(key);
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const all = { host: endpoint.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash, ...headers };
    const authorization = signV4({ method, path: uriPath, query, headers: all, payloadHash, amzDate, region, ...creds });
    const qs = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
    return new Promise((resolve, reject) => {
      const req = lib.request({
        protocol: endpoint.protocol, hostname: endpoint.hostname, port: endpoint.port || undefined, agent,
        method, path: uriPath + (qs ? `?${qs}` : ''), headers: { ...all, authorization }, signal
      }, resolve);
      req.on('error', reject);
      req.setTimeout(60000, () => req.destroy(new Error('The storage service did not answer in time.')));
      if (body && typeof body.pipe === 'function') body.on('error', (e) => req.destroy(e)).pipe(req);
      else req.end(body ?? undefined);
    });
  }

  const text = async (res) => { let s = ''; for await (const c of res) s += c; return s; };
  const notFound = () => Object.assign(new Error('Asset not found.'), { code: 'ENOENT', status: 404 });
  async function ok(res, what) {
    if (res.statusCode === 404) { res.resume(); throw notFound(); }
    if (res.statusCode >= 300) {
      const detail = (await text(res)).match(/<Code>([^<]+)<\/Code>/)?.[1] ?? res.statusCode;
      throw Object.assign(new Error(`Storage ${what} failed (${detail}). Check the S3 settings in server/.env.`), { status: 502 });
    }
    return res;
  }

  /** Every object under a prefix (ListObjectsV2, page by page): { key, bytes }. */
  async function listObjects(keyPrefix, max = Infinity) {
    const found = [];
    let token;
    do {
      const query = { 'list-type': '2', prefix: keyPrefix, ...(token ? { 'continuation-token': token } : {}), ...(max < 1000 ? { 'max-keys': String(max) } : {}) };
      const xml = await text(await ok(await request('GET', null, { query, payloadHash: EMPTY_SHA256 }), 'list'));
      for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = item.match(/<Key>([^<]*)<\/Key>/)?.[1];
        if (key === undefined) continue;
        found.push({ key: key.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'"), bytes: Number(item.match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0) });
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] : undefined;
    } while (token && found.length < max);
    return found;
  }
  const listKeys = async (keyPrefix, max) => (await listObjects(keyPrefix, max)).map((o) => o.key);

  return {
    name: 's3',

    /** S3 needs the length up front: a file stream says so; anything else is spooled to a temp file first. */
    async put(assetId, rel, readStream, contentType, { createOnly = false, contentMd5 } = {}) {
      let file = typeof readStream.path === 'string' && !readStream.readableFlowing ? readStream.path : null;
      let spooled = null;
      try {
        if (file) readStream.destroy(); // read again below, with its size known
        else {
          spooled = path.join(os.tmpdir(), `rcaas-upload-${randomUUID()}`);
          await pipeline(readStream, createWriteStream(spooled));
          file = spooled;
        }
        const { size } = await fs.stat(file);
        const response = await request('PUT', await keyOf(assetId, rel), {
          headers: {
            'content-length': size,
            'content-type': contentType,
            ...(createOnly && { 'if-none-match': '*' }),
            ...(contentMd5 && { 'content-md5': contentMd5 })
          },
          body: size ? createReadStream(file) : Buffer.alloc(0)
        });
        if (createOnly && response.statusCode === 412) {
          response.resume();
          throw Object.assign(new Error('The destination object already exists.'), { code: 'EEXIST' });
        }
        (await ok(response, 'upload')).resume();
      } finally {
        if (spooled) await fs.rm(spooled, { force: true });
      }
    },

    async stat(assetId, rel) {
      const res = await ok(await request('HEAD', await keyOf(assetId, rel), { payloadHash: EMPTY_SHA256 }), 'read');
      res.resume();
      // etag: the content's MD5 for a single-part PUT (all this driver sends); assets:push compares it
      return { bytes: Number(res.headers['content-length'] ?? 0), etag: String(res.headers.etag ?? '').replace(/"/g, '') };
    },

    /** A stream at once (the interface is synchronous); the bytes follow as they arrive. */
    get(assetId, rel, { range } = {}) {
      const out = new PassThrough();
      const controller = new AbortController();
      let incoming;
      out.once('close', () => { if (!incoming?.complete) controller.abort(); });
      const headers = range ? { range: `bytes=${range.start ?? 0}-${range.end ?? ''}` } : {};
      keyOf(assetId, rel)
        .then((key) => request('GET', key, { headers, payloadHash: EMPTY_SHA256, signal: controller.signal }))
        .then((res) => { incoming = res; return res; })
        .then((res) => ok(res, 'read'))
        .then((res) => res.on('error', (e) => out.destroy(e)).pipe(out))
        .catch((e) => out.destroy(e));
      return out;
    },

    /** Relative paths of every file of an asset (under `under`, if given). */
    async list(assetId, under = '') {
      const base = await keyOf(assetId);
      return (await listKeys(base + under)).map((k) => k.slice(base.length)).filter(Boolean);
    },

    async exists(assetId) {
      return (await listKeys(await keyOf(assetId), 1)).length > 0;
    },

    /** Every asset in the bucket, either layout: id -> { files, bytes }, from one listing. */
    /** Bytes per asset id; objects that are no asset's go into `strays` if given (storage-inventory.js). */
    async inventory(strays) {
      const out = new Map();
      for (const { key, bytes } of await listObjects('')) {
        const id = idOf(key);
        if (!id) { strays?.push({ key, bytes }); continue; }
        const entry = out.get(id) ?? { files: 0, bytes: 0 };
        entry.files += 1; entry.bytes += bytes; out.set(id, entry);
      }
      return out;
    },

    async remove(assetId, rel) {
      const keys = rel ? [await keyOf(assetId, rel)] : await listKeys(await keyOf(assetId));
      // ponytail: one DELETE per file, 8 at a time; DeleteObjects (1,000 per call) if exports grow to thousands of tiles
      for (let i = 0; i < keys.length; i += 8) {
        await Promise.all(keys.slice(i, i + 8).map(async (k) => {
          const res = await request('DELETE', k, { payloadHash: EMPTY_SHA256 });
          res.resume();
          if (res.statusCode >= 300 && res.statusCode !== 404) throw new Error(`Storage delete failed (${res.statusCode}).`);
        }));
      }
    }
  };
}
