import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type pg from 'pg';
import { buildApp } from '../server/app.ts';
import { ensureAdmin } from '../server/auth.ts';
import { required } from '../server/config.ts';
import { createPool, migrate } from '../server/database.ts';

const PASSWORD = 'first-test-password';
const SERIES = { name: 'Win rate', minValue: 0, maxValue: 100, color: '#1baf7a' };

let pool: pg.Pool;
let app: FastifyInstance;
let token: string;

type Method = NonNullable<InjectOptions['method']>;

function send(method: Method, url: string, payload?: object, headers: Record<string, string> = {}) {
  return app.inject({ method, url, headers, ...(payload && { payload }) });
}

function asAdmin(method: Method, url: string, payload?: object) {
  return send(method, url, payload, { authorization: `Bearer ${token}` });
}

async function login(password: string): Promise<string> {
  const response = await send('POST', '/api/auth/login', { username: 'admin', password });
  return response.json().accessToken;
}

async function createSensor() {
  const series = (await asAdmin('POST', '/api/series', SERIES)).json();
  const sensor = (await asAdmin('POST', '/api/sensors', { name: 'bidder-a', seriesId: series.id })).json();
  return { series, sensor, key: { 'x-api-key': sensor.apiKey as string } };
}

before(async () => {
  pool = createPool(required(process.env, 'TEST_DATABASE_URL'));
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(pool);
  await migrate(pool);
  await ensureAdmin(pool, 'admin', PASSWORD);
  app = await buildApp(pool, false);
  token = await login(PASSWORD);
});

after(async () => {
  await app.close();
  await pool.end();
});

test('rejects malformed measurement bodies', async () => {
  // given
  const { key } = await createSensor();
  const bodies = [
    { value: '5' },
    { value: null },
    { value: 5, timestamp: '2026-01-10T10:00:00' },
    { value: 5, timestamp: '2026-13-40T10:00:00Z' },
    { value: 5, timestamp: 1768039200 },
  ];
  for (const body of bodies) {
    // when
    const response = await send('POST', '/api/measurements', body, key);
    // then
    assert.equal(response.statusCode, 400, JSON.stringify(body));
    assert.match(String(response.headers['content-type']), /application\/problem\+json/);
  }
});

test('rejects a number too large for a double', async () => {
  // given
  const { key } = await createSensor();
  // when
  const response = await app.inject({
    method: 'POST', url: '/api/measurements', headers: { ...key, 'content-type': 'application/json' }, payload: '{"value":1e999}',
  });
  // then
  assert.equal(response.statusCode, 400);
});

test('rejects invalid query parameters', async () => {
  for (const query of ['limit=0', 'limit=10001', 'limit=ten', 'sort=value', 'series=1;2', 'series=', 'to=2026-01-10', 'series=1&series=2']) {
    // when
    const response = await send('GET', `/api/measurements?${query}`);
    // then
    assert.equal(response.statusCode, 400, query);
  }
});

test('answers 404 for ids that cannot exist', async () => {
  for (const url of ['/api/series/abc', '/api/series/0', '/api/series/99999999999999999999', '/api/measurements/-1', '/api/nothing']) {
    // when
    const response = await send('GET', url);
    // then
    assert.equal(response.statusCode, 404, url);
  }
});

test('rejects unusable series fields', async () => {
  for (const change of [{ name: '   ' }, { name: 'a\u0000b' }, { unit: 'a\nb' }, { minValue: 5, maxValue: 5 }]) {
    // when
    const response = await asAdmin('POST', '/api/series', { ...SERIES, ...change });
    // then
    assert.equal(response.statusCode, 422, JSON.stringify(change));
  }
});

test('rejects a sensor for a series id that is not a number', async () => {
  // when
  const response = await asAdmin('POST', '/api/sensors', { name: 'bidder', seriesId: 'abc' });
  // then
  assert.equal(response.statusCode, 422);
});

test('leaves out the sensor id of a measurement after the sensor is unregistered', async () => {
  // given
  const { series, sensor, key } = await createSensor();
  const { id } = (await send('POST', '/api/measurements', { value: 42 }, key)).json();
  assert.equal((await send('GET', `/api/measurements/${id}`)).json().sensorId, sensor.id);
  // when
  await asAdmin('DELETE', `/api/sensors/${sensor.id}`);
  // then
  const [listed] = (await send('GET', `/api/measurements?series=${series.id}`)).json();
  const single = (await send('GET', `/api/measurements/${id}`)).json();
  for (const measurement of [listed, single]) {
    assert.equal(measurement.value, 42);
    assert.equal('sensorId' in measurement, false);
  }
});

test('keeps the old range when the new one excludes stored measurements', async () => {
  // given
  const { series, key } = await createSensor();
  await send('POST', '/api/measurements', { value: 80 }, key);
  // when
  const response = await asAdmin('PUT', `/api/series/${series.id}`, { ...SERIES, maxValue: 79 });
  // then
  assert.equal(response.statusCode, 409);
  assert.equal((await send('GET', `/api/series/${series.id}`)).json().maxValue, 100);
});

test('never stores a value outside the range when the range changes at the same time', async () => {
  for (let round = 0; round < 20; round++) {
    // given
    const { series, key } = await createSensor();
    // when
    await Promise.all([
      send('POST', '/api/measurements', { value: 80 }, key),
      asAdmin('PUT', `/api/series/${series.id}`, { ...SERIES, maxValue: 50 }),
    ]);
    // then
    const { maxValue } = (await send('GET', `/api/series/${series.id}`)).json();
    const stored = (await send('GET', `/api/measurements?series=${series.id}`)).json();
    assert.ok(stored.every((measurement: { value: number }) => measurement.value <= maxValue));
  }
});

test('refuses an expired session', async () => {
  // given
  const expiring = await login(PASSWORD);
  await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token_hash = sha256($1::bytea)", [
    Buffer.from(expiring),
  ]);
  // when
  const response = await send('GET', '/api/sensors', undefined, { authorization: `Bearer ${expiring}` });
  // then
  assert.equal(response.statusCode, 401);
});

test('a password change closes the other sessions and replaces the password', async () => {
  // given
  const other = await login(PASSWORD);
  // when
  const change = await asAdmin('PUT', '/api/auth/password', { currentPassword: PASSWORD, newPassword: 'second-test-password' });
  // then
  assert.equal(change.statusCode, 204);
  assert.equal((await send('GET', '/api/sensors', undefined, { authorization: `Bearer ${other}` })).statusCode, 401);
  assert.equal((await asAdmin('GET', '/api/sensors')).statusCode, 200);
  assert.equal(await login(PASSWORD), undefined);
  assert.equal(typeof (await login('second-test-password')), 'string');
});

test('stores only hashes of the secrets', async () => {
  // given
  const { sensor } = await createSensor();
  // when
  const { rows } = await pool.query("SELECT encode(key_hash, 'hex') AS hash FROM sensors WHERE id = $1", [sensor.id]);
  const { rows: admins } = await pool.query('SELECT password_hash FROM admins');
  // then
  assert.notEqual(Buffer.from(rows[0].hash, 'hex').toString(), sensor.apiKey);
  assert.match(admins[0].password_hash, /^\$argon2id\$/);
});
