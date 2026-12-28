import assert from 'node:assert/strict';
import { after } from 'node:test';
import { buildApp } from '../../server/app.ts';
import { ensureAdmin } from '../../server/auth.ts';
import { required } from '../../server/config.ts';
import { createPool, migrate } from '../../server/database.ts';
import { assertFollowsContract, type Reply } from './openapi.ts';

export type Id = number | string;

export interface Request {
  token?: string;
  key?: string;
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
}

const LOCAL_ADMIN = { username: 'admin', password: 'contract-password' };
const SERIES = { name: 'BIDLAB-TEST', minValue: -5, maxValue: 5, color: '#1f77b4' };
const createdSeries = new Set<Id>();

async function startLocalApp() {
  const address = new URL(required(process.env, 'TEST_DATABASE_URL'));
  const owner = createPool(address.href);
  await owner.query('DROP SCHEMA IF EXISTS contract CASCADE; CREATE SCHEMA contract');
  await owner.end();
  address.searchParams.set('options', '-c search_path=contract');
  const pool = createPool(address.href);
  await migrate(pool);
  await ensureAdmin(pool, LOCAL_ADMIN.username, LOCAL_ADMIN.password);
  const app = await buildApp(pool, false);
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  return { url, close: () => app.close().then(() => pool.end()) };
}

const publicUrl = process.env.CONTRACT_API_URL;
const local = publicUrl ? undefined : await startLocalApp();

export const apiUrl = publicUrl ?? local!.url;
export const onlyLocal = publicUrl ? { skip: 'would change the public application' } : {};
export function unlessFirewalled(input: unknown) {
  const suspicious = /DROP TABLE|%20OR%20|%00/.test(JSON.stringify(input));
  return publicUrl && suspicious ? { skip: 'the firewall of the hosting answers first' } : {};
}

export const credentials = publicUrl
  ? { username: required(process.env, 'ADMIN_USERNAME'), password: required(process.env, 'ADMIN_PASSWORD') }
  : LOCAL_ADMIN;

export async function call(method: string, path: string, { token, key, body, raw, headers }: Request = {}): Promise<Reply> {
  const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  const response = await fetch(new URL(path, apiUrl), {
    method,
    headers: {
      ...(payload !== undefined && { 'Content-Type': 'application/json' }),
      ...(token !== undefined && { Authorization: `Bearer ${token}` }),
      ...(key !== undefined && { 'X-API-Key': key }),
      ...headers,
    },
    ...(payload !== undefined && { body: payload }),
  });
  const text = await response.text();
  const isJson = /json/.test(response.headers.get('content-type') ?? '');
  const reply = { status: response.status, headers: response.headers, text, body: isJson ? JSON.parse(text) : undefined };
  assertFollowsContract(method, path, reply);
  if (method === 'POST' && path === '/api/series' && reply.status === 201) createdSeries.add(reply.body.id);
  return reply;
}

export async function login(password = credentials.password): Promise<string> {
  const reply = await call('POST', '/api/auth/login', { body: { username: credentials.username, password } });
  assert.equal(reply.status, 200);
  return reply.body.accessToken;
}

export const admin = await login();

export async function newSeries(change: object = {}) {
  const reply = await call('POST', '/api/series', { token: admin, body: { ...SERIES, ...change } });
  assert.equal(reply.status, 201, reply.text);
  return reply.body;
}

export async function newSensor(seriesId: Id, name = 'sensor') {
  const reply = await call('POST', '/api/sensors', { token: admin, body: { name, seriesId } });
  assert.equal(reply.status, 201, reply.text);
  return reply.body;
}

export async function seriesWithSensor(change: object = {}) {
  const series = await newSeries(change);
  return { series, sensor: await newSensor(series.id) };
}

export async function store(key: string, value: number, timestamp?: string) {
  const reply = await call('POST', '/api/measurements', { key, body: { value, ...(timestamp && { timestamp }) } });
  assert.equal(reply.status, 201, reply.text);
  return reply.body;
}

export async function measurementsOf(...seriesIds: Id[]) {
  return (await call('GET', `/api/measurements?series=${seriesIds.join(',')}&limit=10000`)).body;
}

export function seriesBody(change: object = {}): Record<string, unknown> {
  return { ...SERIES, ...change };
}

export function without(field: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(SERIES).filter(([name]) => name !== field));
}

after(async () => {
  const headers = { Authorization: `Bearer ${admin}` };
  for (const id of createdSeries) await fetch(new URL(`/api/series/${id}`, apiUrl), { method: 'DELETE', headers });
  await local?.close();
});
