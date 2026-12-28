import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { admin, call, measurementsOf, newSensor, newSeries, seriesBody, seriesWithSensor, store, unlessFirewalled, without } from './lab.ts';

const SYNTAX = [400, 422];
const RULE = [422];
const MISSING = '999999999';

const accepted: [string, Record<string, unknown>][] = [
  ['a name of 1 character', { name: 'x' }],
  ['a name of 100 characters', { name: 'n'.repeat(100) }],
  ['a name of 100 emoji, which are 200 UTF-16 units', { name: '😀'.repeat(100) }],
  ['a name with quotes and SQL', { name: `'); DROP TABLE series; -- "ąć"` }],
  ['a name with HTML', { name: '<script>alert(1)</script>' }],
  ['a colour in lower case', { color: '#abcdef' }],
  ['a colour in upper case', { color: '#ABCDEF' }],
  ['a range below zero', { minValue: -10, maxValue: -1 }],
  ['a range as narrow as a double allows', { minValue: 1, maxValue: 1.0000000000000002 }],
  ['a very wide range', { minValue: -1e300, maxValue: 1e300 }],
  ['null as the unit and the icon', { unit: null, icon: null }],
  ['an empty unit and an empty icon', { unit: '', icon: '' }],
  ['a unit of 20 characters', { unit: 'u'.repeat(20) }],
  ['an own field that the contract does not know', { comment: 'x' }],
];

const refused: [string, unknown, number[]][] = [
  ['an empty name', seriesBody({ name: '' }), RULE],
  ['a name of 101 characters', seriesBody({ name: 'n'.repeat(101) }), RULE],
  ['a colour of 3 digits', seriesBody({ color: '#fff' }), RULE],
  ['a colour of 7 digits', seriesBody({ color: '#1234567' }), RULE],
  ['a colour with a letter outside hex', seriesBody({ color: '#12345g' }), RULE],
  ['a colour by name', seriesBody({ color: 'red' }), RULE],
  ['a unit of 21 characters', seriesBody({ unit: 'u'.repeat(21) }), RULE],
  ['min equal to max', seriesBody({ minValue: 1, maxValue: 1 }), RULE],
  ['min above max', seriesBody({ minValue: 2, maxValue: 1 }), RULE],
  ['a number as the name', seriesBody({ name: 5 }), SYNTAX],
  ['null as the name', seriesBody({ name: null }), SYNTAX],
  ['text as min', seriesBody({ minValue: '-5' }), SYNTAX],
  ['true as max', seriesBody({ maxValue: true }), SYNTAX],
  ['a number as the colour', seriesBody({ color: 123456 }), SYNTAX],
  ['a number as the unit', seriesBody({ unit: 5 }), SYNTAX],
  ...['name', 'minValue', 'maxValue', 'color'].map((field): [string, unknown, number[]] => [`no ${field}`, without(field), SYNTAX]),
  ['an array', [seriesBody()], SYNTAX],
  ['null', null, SYNTAX],
];

describe('creating a series', () => {
  for (const [name, change] of accepted) {
    test(`accepts ${name}`, unlessFirewalled(change), async () => {
      // given
      const input = seriesBody(change);
      // when
      const created = await call('POST', '/api/series', { token: admin, body: input });
      // then
      assert.equal(created.status, 201, created.text);
      const location = created.headers.get('location')!;
      assert.equal(new URL(location, 'http://any').pathname, `/api/series/${created.body.id}`);
      const read = await call('GET', location);
      assert.deepEqual(read.body, created.body);
      for (const field of ['name', 'minValue', 'maxValue', 'color', ...Object.keys(change).filter((key) => key !== 'comment')]) {
        assert.equal(read.body[field] ?? null, input[field], field);
      }
    });
  }

  for (const [name, body, statuses] of refused) {
    test(`refuses ${name}`, async () => {
      const before = (await call('GET', '/api/series')).body.length;
      const reply = await call('POST', '/api/series', { token: admin, body });
      assert.ok(statuses.includes(reply.status), `${reply.status} ${reply.text}`);
      assert.equal((await call('GET', '/api/series')).body.length, before);
    });
  }

  test('the list shows every series exactly once', async () => {
    const [first, second] = [await newSeries(), await newSeries()];
    const list = (await call('GET', '/api/series')).body;
    for (const series of [first, second]) {
      assert.deepEqual(list.filter((one: { id: unknown }) => one.id === series.id), [series]);
    }
  });
});

describe('changing a series', () => {
  for (const [name, body, statuses] of refused) {
    test(`refuses ${name} and keeps the old data`, async () => {
      const series = await newSeries();
      const reply = await call('PUT', `/api/series/${series.id}`, { token: admin, body });
      assert.ok(statuses.includes(reply.status), `${reply.status} ${reply.text}`);
      assert.deepEqual((await call('GET', `/api/series/${series.id}`)).body, series);
    });
  }

  test('replaces every field, also the ones that the new body leaves out', async () => {
    // given
    const series = await newSeries({ unit: 'USD', icon: 'star' });
    const other = await newSeries();
    // when
    const body = { name: 'after', minValue: 1, maxValue: 2, color: '#000000' };
    const reply = await call('PUT', `/api/series/${series.id}`, { token: admin, body });
    // then
    assert.equal(reply.status, 200);
    const read = (await call('GET', `/api/series/${series.id}`)).body;
    assert.deepEqual(read, reply.body);
    assert.deepEqual({ ...read, unit: read.unit ?? null, icon: read.icon ?? null }, { ...body, id: series.id, unit: null, icon: null });
    assert.deepEqual((await call('GET', `/api/series/${other.id}`)).body, other);
  });

  const ranges: [string, number, number, number][] = [
    ['touches the lowest and the highest value', -2, 3, 200],
    ['cuts off the lowest value', -1.9999999999999998, 3, 409],
    ['cuts off the highest value', -2, 2.9999999999999996, 409],
    ['lies next to all values', 4, 5, 409],
  ];
  for (const [name, minValue, maxValue, status] of ranges) {
    test(`answers ${status} when the new range ${name}`, async () => {
      // given
      const { series, sensor } = await seriesWithSensor();
      for (const value of [-2, 0, 3]) await store(sensor.apiKey, value);
      // when
      const reply = await call('PUT', `/api/series/${series.id}`, { token: admin, body: seriesBody({ minValue, maxValue }) });
      // then
      assert.equal(reply.status, status, reply.text);
      const read = (await call('GET', `/api/series/${series.id}`)).body;
      const expected = status === 200 ? { minValue, maxValue } : { minValue: series.minValue, maxValue: series.maxValue };
      assert.deepEqual({ minValue: read.minValue, maxValue: read.maxValue }, expected);
    });
  }
});

describe('deleting a series', () => {
  test('removes its measurements, sensors and keys, and leaves the other series alone', async () => {
    // given
    const [doomed, kept] = [await seriesWithSensor(), await seriesWithSensor()];
    const lost = await store(doomed.sensor.apiKey, 1);
    const left = await store(kept.sensor.apiKey, 2);
    // when
    assert.equal((await call('DELETE', `/api/series/${doomed.series.id}`, { token: admin })).status, 204);
    // then
    assert.equal((await call('GET', `/api/series/${doomed.series.id}`)).status, 404);
    assert.equal((await call('GET', `/api/measurements/${lost.id}`)).status, 404);
    assert.equal((await call('GET', `/api/sensors/${doomed.sensor.id}`, { token: admin })).status, 404);
    assert.equal((await call('POST', '/api/measurements', { key: doomed.sensor.apiKey, body: { value: 1 } })).status, 401);
    assert.equal((await call('DELETE', `/api/series/${doomed.series.id}`, { token: admin })).status, 404);
    assert.deepEqual(await measurementsOf(kept.series.id), [left]);
    await store(kept.sensor.apiKey, 3);
  });
});

describe('ids that point to nothing', () => {
  const ids = [MISSING, '0', '-1', '1.5', 'abc', '99999999999999999999', "1'%20OR%20'1'='1", '%00'];
  for (const id of ids) {
    test(`${id} gets 404 everywhere`, unlessFirewalled(id), async () => {
      const body = seriesBody();
      assert.equal((await call('GET', `/api/series/${id}`)).status, 404);
      assert.equal((await call('PUT', `/api/series/${id}`, { token: admin, body })).status, 404);
      assert.equal((await call('DELETE', `/api/series/${id}`, { token: admin })).status, 404);
      assert.equal((await call('GET', `/api/measurements/${id}`)).status, 404);
      assert.equal((await call('GET', `/api/sensors/${id}`, { token: admin })).status, 404);
      assert.equal((await call('DELETE', `/api/sensors/${id}`, { token: admin })).status, 404);
    });
  }
});

describe('registering a sensor', async () => {
  const series = await newSeries();
  const register = (body: unknown) => call('POST', '/api/sensors', { token: admin, body });

  for (const [name, body] of [
    ['a name of 1 character', { name: 'x', seriesId: series.id }],
    ['a name of 100 characters', { name: 'n'.repeat(100), seriesId: series.id }],
    ['the series id as text', { name: 'text id', seriesId: String(series.id) }],
  ] as const) {
    test(`accepts ${name} and shows the key only once`, async () => {
      // when
      const reply = await register(body);
      // then
      assert.equal(reply.status, 201, reply.text);
      const { apiKey, ...sensor } = reply.body;
      const read = await call('GET', reply.headers.get('location')!, { token: admin });
      const list = await call('GET', '/api/sensors', { token: admin });
      assert.deepEqual(read.body, sensor);
      assert.deepEqual(list.body.filter((one: { id: unknown }) => one.id === sensor.id), [sensor]);
      for (const { text } of [read, list]) assert.ok(!text.includes(apiKey) && !/key|hash/i.test(text));
    });
  }

  for (const [name, body, statuses] of [
    ['an empty name', { name: '', seriesId: series.id }, RULE],
    ['a name of 101 characters', { name: 'n'.repeat(101), seriesId: series.id }, RULE],
    ['a series that does not exist', { name: 'x', seriesId: Number(MISSING) }, RULE],
    ['a series id that is no id', { name: 'x', seriesId: 'abc' }, RULE],
    ['null as the series', { name: 'x', seriesId: null }, SYNTAX],
    ['an object as the series', { name: 'x', seriesId: { id: series.id } }, SYNTAX],
    ['a number as the name', { name: 5, seriesId: series.id }, SYNTAX],
    ['no name', { seriesId: series.id }, SYNTAX],
    ['no series', { name: 'x' }, SYNTAX],
  ] as const) {
    test(`refuses ${name}`, async () => {
      const before = (await call('GET', '/api/sensors', { token: admin })).body.length;
      const reply = await register(body);
      assert.ok((statuses as readonly number[]).includes(reply.status), `${reply.status} ${reply.text}`);
      assert.equal((await call('GET', '/api/sensors', { token: admin })).body.length, before);
    });
  }

  test('every key is different and has at least 32 characters', async () => {
    const keys = await Promise.all(Array.from({ length: 20 }, async () => (await newSensor(series.id)).apiKey as string));
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(keys.every((key) => key.length >= 32));
  });
});

describe('unregistering a sensor', () => {
  test('stops only its own key and keeps its measurements', async () => {
    // given
    const { series, sensor } = await seriesWithSensor();
    const neighbour = await newSensor(series.id);
    const stored = await store(sensor.apiKey, 1.5);
    // when
    assert.equal((await call('DELETE', `/api/sensors/${sensor.id}`, { token: admin })).status, 204);
    // then
    assert.equal((await call('POST', '/api/measurements', { key: sensor.apiKey, body: { value: 1 } })).status, 401);
    assert.equal((await call('GET', `/api/sensors/${sensor.id}`, { token: admin })).status, 404);
    assert.equal((await call('DELETE', `/api/sensors/${sensor.id}`, { token: admin })).status, 404);
    const { sensorId, ...left } = stored;
    assert.deepEqual(await measurementsOf(series.id), [left]);
    assert.equal((await store(neighbour.apiKey, 2)).sensorId, neighbour.id);
  });
});
