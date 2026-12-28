import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { admin, call, credentials, login, measurementsOf, newSensor, onlyLocal, seriesBody, seriesWithSensor, type Request } from './lab.ts';

const SYNTAX = [400, 422];

describe('login', () => {
  const refused = [
    ['a wrong password', { username: credentials.username, password: 'wrong-password' }],
    ['an unknown user', { username: 'nobody', password: credentials.password }],
    ['an empty password', { username: credentials.username, password: '' }],
    ['the password in another letter case', { username: credentials.username, password: credentials.password.toUpperCase() }],
    ['SQL in the user name', { username: `${credentials.username}' OR '1'='1' --`, password: credentials.password }],
  ] as const;
  for (const [name, body] of refused) {
    test(`${name} gets the same 401`, async () => {
      const reply = await call('POST', '/api/auth/login', { body });
      assert.equal(reply.status, 401);
      assert.equal(reply.body.detail, 'The username or password is incorrect');
    });
  }

  for (const [name, body] of [
    ['no password', { username: 'admin' }],
    ['no user name', { password: 'x' }],
    ['a number as the password', { username: 'admin', password: 12345678 }],
    ['an array instead of an object', ['admin', 'x']],
  ] as const) {
    test(`${name} is a syntax error`, async () => {
      assert.ok(SYNTAX.includes((await call('POST', '/api/auth/login', { body })).status));
    });
  }

  test('every login gets its own token, and a logout closes only that one', async () => {
    // given
    const [first, second] = [await login(), await login()];
    assert.notEqual(first, second);
    // when
    assert.equal((await call('POST', '/api/auth/logout', { token: first })).status, 204);
    // then
    assert.equal((await call('GET', '/api/sensors', { token: first })).status, 401);
    assert.equal((await call('GET', '/api/sensors', { token: second })).status, 200);
    await call('POST', '/api/auth/logout', { token: second });
  });
});

describe('password change', () => {
  const change = (body: unknown, token = admin) => call('PUT', '/api/auth/password', { token, body });

  test('a wrong current password is refused and the old one still works', async () => {
    assert.equal((await change({ currentPassword: 'wrong-password', newPassword: 'another-password' })).status, 403);
    assert.equal(typeof (await login()), 'string');
  });

  test('a new password of 7 characters breaks a rule', async () => {
    assert.equal((await change({ currentPassword: credentials.password, newPassword: '1234567' })).status, 422);
  });

  test('a missing field is a syntax error', async () => {
    assert.ok(SYNTAX.includes((await change({ newPassword: 'another-password' })).status));
    assert.ok(SYNTAX.includes((await change({ currentPassword: credentials.password })).status));
  });

  test('a new password of 8 characters replaces the old one', onlyLocal, async () => {
    // given
    const shortest = '12345678';
    // when
    assert.equal((await change({ currentPassword: credentials.password, newPassword: shortest })).status, 204);
    // then
    const old = await call('POST', '/api/auth/login', { body: credentials });
    assert.equal(old.status, 401);
    assert.equal(typeof (await login(shortest)), 'string');
    assert.equal((await change({ currentPassword: shortest, newPassword: credentials.password })).status, 204);
  });
});

describe('administrator operations', async () => {
  const { series, sensor } = await seriesWithSensor();
  const closed = await login();
  await call('POST', '/api/auth/logout', { token: closed });

  const operations: [string, string, unknown?][] = [
    ['POST', '/api/auth/logout'],
    ['PUT', '/api/auth/password', { currentPassword: 'x', newPassword: 'another-password' }],
    ['POST', '/api/series', seriesBody()],
    ['PUT', `/api/series/${series.id}`, seriesBody({ name: 'changed' })],
    ['DELETE', `/api/series/${series.id}`],
    ['GET', '/api/sensors'],
    ['POST', '/api/sensors', { name: 'sensor', seriesId: series.id }],
    ['GET', `/api/sensors/${sensor.id}`],
    ['DELETE', `/api/sensors/${sensor.id}`],
  ];
  const credentialClasses: [string, Request][] = [
    ['no token', {}],
    ['an empty token', { headers: { Authorization: 'Bearer ' } }],
    ['another scheme', { headers: { Authorization: `Basic ${admin}` } }],
    ['an unknown token', { token: 'A'.repeat(43) }],
    ['a token after logout', { token: closed }],
    ['a sensor key as the token', { token: sensor.apiKey }],
    ['a sensor key in its own header', { key: sensor.apiKey }],
  ];
  for (const [name, credential] of credentialClasses) {
    test(`${name} opens none of the ${operations.length} operations and changes nothing`, async () => {
      for (const [method, path, body] of operations) {
        const reply = await call(method, path, { ...credential, body });
        assert.equal(reply.status, 401, `${method} ${path}`);
      }
      assert.deepEqual((await call('GET', `/api/series/${series.id}`)).body, series);
      assert.equal((await call('GET', `/api/sensors/${sensor.id}`, { token: admin })).status, 200);
    });
  }

  test('a caller without a token learns nothing about the body or the resource', async () => {
    assert.equal((await call('POST', '/api/series', { body: { name: 5 } })).status, 401);
    assert.equal((await call('PUT', '/api/series/999999999', { body: seriesBody() })).status, 401);
    assert.equal((await call('DELETE', '/api/sensors/999999999')).status, 401);
  });
});

describe('sending a measurement', async () => {
  const { series, sensor } = await seriesWithSensor();
  const { apiKey, id } = await newSensor(series.id);
  await call('DELETE', `/api/sensors/${id}`, { token: admin });
  const almost = sensor.apiKey.slice(0, -4) + [...sensor.apiKey.slice(-4)].map((one) => (one === 'A' ? 'B' : 'A')).join('');

  const credentialClasses: [string, Request][] = [
    ['no key', {}],
    ['an empty key', { key: '' }],
    ['an unknown key', { key: 'A'.repeat(43) }],
    ['a key with another ending', { key: almost }],
    ['a key with an extra character', { key: `${sensor.apiKey}A` }],
    ['the key of an unregistered sensor', { key: apiKey }],
    ['the administrator token as the token', { token: admin }],
    ['the administrator token as the key', { key: admin }],
    ['a valid key in the Authorization header', { token: sensor.apiKey }],
    ['a valid key in the query', { headers: {} }],
  ];
  for (const [name, credential] of credentialClasses) {
    test(`${name} stores nothing`, async () => {
      const path = name.includes('query') ? `/api/measurements?X-API-Key=${sensor.apiKey}` : '/api/measurements';
      assert.equal((await call('POST', path, { ...credential, body: { value: 1 } })).status, 401);
      assert.deepEqual(await measurementsOf(series.id), []);
    });
  }
});
