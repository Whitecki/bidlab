import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { admin, call, measurementsOf, newSensor, newSeries, onlyLocal, seriesBody, seriesWithSensor, store, unlessFirewalled, type Id } from './lab.ts';

const SYNTAX = [400, 422];
const RULE = [422];
const MINUTE = 60_000;

const fromNow = (milliseconds: number): string => new Date(Date.now() + milliseconds).toISOString();

describe('sending a value to a series with the range -5..5', async () => {
  const { series, sensor } = await seriesWithSensor();
  const send = (body: unknown) => call('POST', '/api/measurements', { key: sensor.apiKey, body });

  for (const value of [-5, -4.999999999999999, 0, 1e-300, 0.30000000000000004, 3, 4.999999999999999, 5]) {
    test(`stores ${value} without losing digits`, async () => {
      // when
      const reply = await send({ value });
      // then
      assert.equal(reply.status, 201, reply.text);
      assert.deepEqual([reply.body.value, reply.body.seriesId, reply.body.sensorId], [value, series.id, sensor.id]);
      const location = reply.headers.get('location')!;
      assert.equal(new URL(location, 'http://any').pathname, `/api/measurements/${reply.body.id}`);
      assert.deepEqual((await call('GET', location)).body, reply.body);
    });
  }

  const refused: [string, unknown, number[]][] = [
    ['the first double above max', { value: 5.000000000000001 }, RULE],
    ['the first double below min', { value: -5.000000000000001 }, RULE],
    ['a value far away', { value: 1e300 }, RULE],
    ['a number as text', { value: '1' }, SYNTAX],
    ['true', { value: true }, SYNTAX],
    ['null', { value: null }, SYNTAX],
    ['an array', { value: [1] }, SYNTAX],
    ['no value', { timestamp: fromNow(0) }, SYNTAX],
    ['an empty object', {}, SYNTAX],
    ['a list of measurements', [{ value: 1 }], SYNTAX],
  ];
  for (const [name, body, statuses] of refused) {
    test(`refuses ${name} and stores nothing`, async () => {
      const before = (await measurementsOf(series.id)).length;
      const reply = await send(body);
      assert.ok(statuses.includes(reply.status), `${reply.status} ${reply.text}`);
      assert.equal((await measurementsOf(series.id)).length, before);
    });
  }

  test('refuses a number that does not fit in a double', async () => {
    assert.ok(SYNTAX.includes((await call('POST', '/api/measurements', { key: sensor.apiKey, raw: '{"value":1e999}' })).status));
  });
});

describe('the time of a measurement', async () => {
  const { series, sensor } = await seriesWithSensor();
  const send = (timestamp: unknown) => call('POST', '/api/measurements', { key: sensor.apiKey, body: { value: 1, timestamp } });

  for (const [name, timestamp, instant] of [
    ['UTC', '2026-01-10T10:00:00Z', '2026-01-10T10:00:00.000Z'],
    ['an offset to the east', '2026-01-10T12:00:00+02:00', '2026-01-10T10:00:00.000Z'],
    ['an offset that changes the day', '2026-01-10T23:30:00-05:00', '2026-01-11T04:30:00.000Z'],
    ['milliseconds', '2026-01-10T10:00:00.123Z', '2026-01-10T10:00:00.123Z'],
    ['29 February of a leap year', '2024-02-29T10:00:00Z', '2024-02-29T10:00:00.000Z'],
    ['a time before 1970', '1969-07-20T20:17:40Z', '1969-07-20T20:17:40.000Z'],
  ] as const) {
    test(`accepts ${name}`, async () => {
      const reply = await send(timestamp);
      assert.equal(reply.status, 201, reply.text);
      assert.equal(new Date(reply.body.timestamp).toISOString(), instant);
    });
  }

  for (const [name, timestamp] of [
    ['no time zone', '2026-01-10T10:00:00'],
    ['a date without time', '2026-01-10'],
    ['a word', 'yesterday'],
    ['an empty text', ''],
    ['seconds since 1970', 1768039200],
    ['null', null],
    ['month 13', '2026-13-10T10:00:00Z'],
    ['30 February', '2026-02-30T10:00:00Z'],
    ['29 February of a common year', '2026-02-29T10:00:00Z'],
    ['31 April', '2026-04-31T10:00:00Z'],
    ['hour 25', '2026-01-10T25:00:00Z'],
    ['minute 60', '2026-01-10T10:60:00Z'],
  ] as const) {
    test(`refuses ${name} and stores nothing`, async () => {
      const before = (await measurementsOf(series.id)).length;
      const reply = await send(timestamp);
      assert.ok(SYNTAX.includes(reply.status), `${reply.status} ${reply.text}`);
      assert.equal((await measurementsOf(series.id)).length, before);
    });
  }

  test('takes the server time when the sensor sends none', async () => {
    const before = Date.now();
    const { timestamp } = await store(sensor.apiKey, 1);
    assert.ok(Date.parse(timestamp) > before - MINUTE && Date.parse(timestamp) < Date.now() + MINUTE, timestamp);
  });

  test('allows a clock that is 4.5 minutes ahead and refuses one that is 5.5 minutes ahead', async () => {
    assert.equal((await send(fromNow(4.5 * MINUTE))).status, 201);
    assert.equal((await send(fromNow(5.5 * MINUTE))).status, 422);
  });
});

describe('the key decides about the series', () => {
  test('two sensors of two series never write to each other, whatever the body says', async () => {
    // given
    const [first, second] = [await seriesWithSensor(), await seriesWithSensor({ minValue: 100, maxValue: 200 })];
    // when
    const inFirst = await call('POST', '/api/measurements', { key: first.sensor.apiKey, body: { value: 1, seriesId: second.series.id } });
    const inSecond = await call('POST', '/api/measurements', { key: second.sensor.apiKey, body: { value: 150, seriesId: first.series.id } });
    const outside = await call('POST', '/api/measurements', { key: first.sensor.apiKey, body: { value: 150, seriesId: second.series.id } });
    // then
    assert.equal(outside.status, 422);
    assert.deepEqual(await measurementsOf(first.series.id), [inFirst.body]);
    assert.deepEqual(await measurementsOf(second.series.id), [inSecond.body]);
  });

  test('a new range of the series counts from the next measurement', async () => {
    const { series, sensor } = await seriesWithSensor();
    await store(sensor.apiKey, 5);
    await call('PUT', `/api/series/${series.id}`, { token: admin, body: seriesBody({ minValue: 5, maxValue: 50 }) });
    await store(sensor.apiKey, 50);
    assert.equal((await call('POST', '/api/measurements', { key: sensor.apiKey, body: { value: 4 } })).status, 422);
  });
});

describe('a stored measurement', async () => {
  const { sensor } = await seriesWithSensor();
  const measurement = await store(sensor.apiKey, 1);
  for (const [name, credential] of [['nobody', {}], ['the administrator', { token: admin }], ['its sensor', { key: sensor.apiKey }]] as const) {
    test(`cannot be changed or deleted by ${name}`, async () => {
      for (const method of ['PUT', 'PATCH', 'DELETE']) {
        const body = method === 'DELETE' ? undefined : { value: 2 };
        for (const path of [`/api/measurements/${measurement.id}`, '/api/measurements']) {
          assert.ok([404, 405].includes((await call(method, path, { ...credential, body })).status));
        }
      }
      assert.deepEqual((await call('GET', `/api/measurements/${measurement.id}`)).body, measurement);
    });
  }
});

describe('filtering', async () => {
  const at = (minute: number, millisecond = 0) => new Date(Date.UTC(2026, 0, 10, 10, minute, 0, millisecond)).toISOString();
  const [a, b, empty] = [await seriesWithSensor(), await seriesWithSensor(), await newSeries()];
  const stored: { id: Id; seriesId: Id; timestamp: string }[] = [];
  for (const [sensor, minute] of [[a, 20], [b, 10], [a, 0], [b, 30], [a, 10], [b, 40], [a, 30]] as const) {
    stored.push(await store(sensor.sensor.apiKey, 1, at(minute)));
  }
  const seriesClasses = [[a.series.id], [b.series.id], [a.series.id, b.series.id], [a.series.id, a.series.id], [a.series.id, 999999999], [empty.id], undefined];
  const orders = [undefined, 'timestamp', '-timestamp'];

  function expected(seriesIds: Id[] | undefined, from = '', to = '9999') {
    return stored.filter((one) => (seriesIds?.includes(one.seriesId) ?? true) && one.timestamp >= from && one.timestamp <= to);
  }

  async function assertMatchesModel(seriesIds: Id[] | undefined, from: string | undefined, to: string | undefined, sort: string | undefined) {
    const query = new URLSearchParams({ limit: '10000', ...(seriesIds && { series: seriesIds.join(',') }), ...(from && { from }), ...(to && { to }), ...(sort && { sort }) });
    const reply = await call('GET', `/api/measurements?${query}`);
    assert.equal(reply.status, 200, `${query} ${reply.text}`);
    const own = reply.body.filter((one: { seriesId: Id }) => [a.series.id, b.series.id].includes(one.seriesId));
    assert.deepEqual(own.map((one: { id: Id }) => one.id).toSorted(), expected(seriesIds, from, to).map((one) => one.id).toSorted(), String(query));
    const times = reply.body.map((one: { timestamp: string }) => Date.parse(one.timestamp));
    const ascending = times.toSorted((left: number, right: number) => left - right);
    assert.deepEqual(times, sort === '-timestamp' ? ascending.toReversed() : ascending, String(query));
  }

  const froms: [string, string | undefined][] = [['no from', undefined], ['from before all', at(-5)], ['from on a point', at(10)], ['from 1 ms after a point', at(10, 1)], ['from after all', at(50)]];
  const tos: [string, string | undefined][] = [['no to', undefined], ['to before all', at(-1)], ['to on a point', at(30)], ['to 1 ms before a point', at(29, 59_999)], ['to after all', at(55)]];
  for (const [fromName, from] of froms) {
    for (const [toName, to] of tos) {
      test(`${fromName}, ${toName}: ${seriesClasses.length} choices of series in ${orders.length} orders`, async () => {
        await Promise.all(seriesClasses.flatMap((ids) => orders.map((sort) => assertMatchesModel(ids, from, to, sort))));
      });
    }
  }

  test('one instant as both ends finds the points of that instant', async () => {
    const found = await call('GET', `/api/measurements?series=${a.series.id},${b.series.id}&from=${at(10)}&to=${at(10)}`);
    assert.equal(found.body.length, 2);
  });

  test('the same instant in another time zone finds the same points', async () => {
    const utc = await call('GET', `/api/measurements?series=${a.series.id}&from=${at(10)}&to=${at(20)}`);
    const zone = `from=${encodeURIComponent('2026-01-10T12:10:00+02:00')}&to=${encodeURIComponent('2026-01-10T05:20:00-05:00')}`;
    const other = await call('GET', `/api/measurements?series=${a.series.id}&${zone}`);
    assert.equal(utc.body.length, 2);
    assert.deepEqual(other.body, utc.body);
  });

  for (const [limit, count] of [[1, 1], [6, 6], [7, 7], [8, 7], [10_000, 7]] as const) {
    test(`limit ${limit} of 7 points gives ${count}, counted from the chosen end`, async () => {
      const read = async (sort: string) => (await call('GET', `/api/measurements?series=${a.series.id},${b.series.id}&limit=${limit}&sort=${sort}`)).body;
      const [oldest, newest] = [await read('timestamp'), await read('-timestamp')];
      assert.deepEqual([oldest.length, newest.length], [count, count]);
      assert.equal(new Date(oldest[0].timestamp).toISOString(), at(0));
      assert.equal(new Date(newest[0].timestamp).toISOString(), at(40));
    });
  }

  for (const query of ['limit=0', 'limit=10001', 'limit=-1', 'limit=1.5', 'limit=ten', 'limit=', 'sort=value', 'sort=TIMESTAMP', 'series=abc', 'series=1;2', "series=1'%20OR%201=1", 'from=yesterday', 'from=2026-01-10', 'from=2026-02-30T10:00:00Z', 'to=2026-01-10T10:00:00', 'to=']) {
    test(`${query} is a bad parameter`, unlessFirewalled(query), async () => {
      assert.equal((await call('GET', `/api/measurements?${query}`)).status, 400);
    });
  }

  test('gives 1000 points when there are more and no limit is set', onlyLocal, async () => {
    // given
    const { series, sensor } = await seriesWithSensor();
    const second = await newSensor(series.id);
    for (let batch = 0; batch < 91; batch++) {
      await Promise.all(Array.from({ length: 11 }, (_, index) => store(index % 2 ? sensor.apiKey : second.apiKey, 1)));
    }
    // when
    const reply = await call('GET', `/api/measurements?series=${series.id}`);
    // then
    assert.equal(reply.body.length, 1000);
    assert.equal((await measurementsOf(series.id)).length, 1001);
  });
});
