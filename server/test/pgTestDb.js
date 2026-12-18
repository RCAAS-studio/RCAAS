/**
 * A throwaway database on API_TEST_DATABASE_URL's server, made per test run and dropped after, so
 * suites running side by side (disk and fake S3, files and postgres documents) never share
 * accounts or documents. API_TEST_DATABASE_URL's role needs CREATEDB (CI's is the superuser).
 */
import pg from 'pg';
import { randomBytes } from 'node:crypto';

async function onServer(base, sql) {
  const client = new pg.Client({ connectionString: base });
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
}

export async function freshDatabase(base = process.env.API_TEST_DATABASE_URL) {
  if (!base) throw new Error('Set API_TEST_DATABASE_URL to a disposable PostgreSQL server.');
  const name = `rcaas_test_${randomBytes(6).toString('hex')}`;
  await onServer(base, `create database ${name}`);
  const url = new URL(base);
  url.pathname = `/${name}`;
  return { name, url: url.href, drop: () => onServer(base, `drop database if exists ${name} with (force)`) };
}
