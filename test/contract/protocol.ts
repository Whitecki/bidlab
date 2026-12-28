import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { admin, apiUrl, call, credentials, onlyLocal, seriesBody, seriesWithSensor, type Id } from './lab.ts';

const run = promisify(execFile);
const DEMO = fileURLToPath(new URL('../../generator/demo.ts', import.meta.url));

describe('formats', async () => {
  const { series, sensor } = await seriesWithSensor();
  const writes: [string, string, object, unknown][] = [
    ['POST', '/api/series', { token: admin }, seriesBody()],
    ['PUT', `/api/series/${series.id}`, { token: admin }, seriesBody()],
    ['POST', '/api/sensors', { token: admin }, { name: 'x', seriesId: series.id }],
    ['POST', '/api/measurements', { key: sensor.apiKey }, { value: 1 }],
  ];

  for (const [accept, status] of [
    ['application/json', 200],
    ['*/*', 200],
    ['application/*', 200],
    ['application/xml, application/json;q=0.5', 200],
    ['application/xml', 406],
    ['text/html', 406],
    ['application/json;q=0', 406],
  ] as const) {
    test(`Accept: ${accept} gets ${status}`, async () => {
      assert.equal((await call('GET', '/api/series', { headers: { Accept: accept } })).status, status);
    });
  }

  for (const type of ['text/plain', 'application/xml', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
    test(`Content-Type: ${type} is refused by every write`, async () => {
      for (const [method, path, credential, body] of writes) {
        const reply = await call(method, path, { ...credential, body, headers: { 'Content-Type': type } });
        assert.equal(reply.status, 415, `${method} ${path} ${reply.text}`);
      }
    });
  }

  test('JSON with a charset is still JSON', async () => {
    const headers = { 'Content-Type': 'application/json; charset=utf-8' };
    assert.equal((await call('POST', '/api/measurements', { key: sensor.apiKey, body: { value: 1 }, headers })).status, 201);
  });

  for (const [name, raw] of [['cut off', '{"name":'], ['empty', ''], ['with a trailing comma', '{"value":1,}'], ['of plain text', 'value=1']] as const) {
    test(`a body ${name} is 400 in every write`, async () => {
      for (const [method, path, credential] of writes) {
        assert.equal((await call(method, path, { ...credential, raw })).status, 400, `${method} ${path}`);
      }
    });
  }

  test('an unknown path is a 404 problem', async () => {
    const reply = await call('GET', '/api/nothing');
    assert.equal(reply.status, 404);
    assert.match(reply.headers.get('content-type')!, /^application\/problem\+json/);
    assert.deepEqual([reply.body.status, reply.body.instance], [404, '/api/nothing']);
  });

  test('health needs no login', async () => {
    assert.deepEqual((await call('GET', '/api/health')).body, { status: 'ok' });
  });
});

describe('example data (F11)', () => {
  test('the generator fills an empty application and refuses to do it twice', onlyLocal, async (context) => {
    // given
    const folder = await mkdtemp(join(tmpdir(), 'bidlab-demo-'));
    context.after(() => rm(folder, { recursive: true }));
    const env = { ...process.env, ADMIN_USERNAME: credentials.username, ADMIN_PASSWORD: credentials.password };
    const fill = () => run(process.execPath, [DEMO, '--api', apiUrl], { cwd: folder, env });
    // when
    await fill();
    // then
    await assert.rejects(fill, /already exists/);
  });

  test('at least 3 series have 15 points in range, all from sensors', async () => {
    const list: { id: Id; name: string; minValue: number; maxValue: number }[] = (await call('GET', '/api/series')).body;
    const examples = list.filter((series) => !/TEST/.test(series.name) && series.name !== 'x');
    let full = 0;
    for (const { id, minValue, maxValue } of examples) {
      const points = (await call('GET', `/api/measurements?series=${id}&limit=10000`)).body;
      if (points.length < 15) continue;
      assert.ok(points.every((point: any) => point.sensorId && point.value >= minValue && point.value <= maxValue));
      assert.equal(new Set(points.map((point: any) => point.timestamp)).size, points.length);
      full++;
    }
    assert.ok(full >= 3, `only ${full} series`);
  });
});
