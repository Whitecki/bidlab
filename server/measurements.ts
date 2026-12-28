import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { digest } from './credentials.ts';
import { withTransaction } from './database.ts';
import { invalidField, Problem } from './problem.ts';
import { parseIdList, parseResourceId, parseTimestamp } from './validation.ts';

interface Measurement {
  id: number;
  seriesId: number;
  sensorId: number | null;
  value: number;
  timestamp: Date;
}

interface SensorRange {
  sensorId: number;
  seriesId: number;
  minValue: number;
  maxValue: number;
}

interface MeasurementQuery {
  series?: string;
  from?: string;
  to?: string;
  sort?: string;
  limit?: string;
}

const MAX_CLOCK_SKEW_MS = 5 * 60_000;
const DEFAULT_LIMIT = 1000;
const MAX_LIMIT = 10_000;
const COLUMNS = 'id, series_id AS "seriesId", sensor_id AS "sensorId", value, measured_at AS "timestamp"';

const measurementBody = {
  type: 'object',
  required: ['value'],
  properties: { value: { type: 'number' }, timestamp: { type: 'string' } },
} as const;

function withoutMissingSensor({ sensorId, ...measurement }: Measurement) {
  return sensorId === null ? measurement : { ...measurement, sensorId };
}

function apiKeyDigest(request: FastifyRequest): Buffer {
  const key = request.headers['x-api-key'];
  if (typeof key !== 'string' || key === '') throw new Problem(401, 'A valid sensor API key is required');
  return digest(key);
}

async function findSensorRange(db: pg.Pool | pg.PoolClient, keyHash: Buffer, lock = ''): Promise<SensorRange> {
  const { rows } = await db.query<SensorRange>(
    `SELECT s.id AS "sensorId", r.id AS "seriesId", r.min_value AS "minValue", r.max_value AS "maxValue"
       FROM sensors s JOIN series r ON r.id = s.series_id WHERE s.key_hash = $1 ${lock}`,
    [keyHash],
  );
  if (!rows[0]) throw new Problem(401, 'A valid sensor API key is required');
  return rows[0];
}

function measuredAt(raw: string | undefined): Date {
  if (raw === undefined) return new Date();
  const instant = parseTimestamp(raw, 'timestamp');
  if (instant.getTime() > Date.now() + MAX_CLOCK_SKEW_MS) {
    throw invalidField(422, 'timestamp', 'is more than 5 minutes in the future');
  }
  return instant;
}

function storeMeasurement(pool: pg.Pool, request: FastifyRequest, value: number, timestamp: Date): Promise<Measurement> {
  return withTransaction(pool, async (client) => {
    const range = await findSensorRange(client, apiKeyDigest(request), 'FOR SHARE');
    if (value < range.minValue || value > range.maxValue) {
      request.log.error({ ...range, value }, 'measurement rejected: value outside the series range');
      throw invalidField(422, 'value', `must be between ${range.minValue} and ${range.maxValue}`);
    }
    const { rows } = await client.query<Measurement>(
      `INSERT INTO measurements (series_id, sensor_id, value, measured_at) VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
      [range.seriesId, range.sensorId, value, timestamp],
    );
    return rows[0]!;
  });
}

function parseQuery({ series, from, to, sort = 'timestamp', limit = String(DEFAULT_LIMIT) }: MeasurementQuery) {
  if (sort !== 'timestamp' && sort !== '-timestamp') {
    throw invalidField(400, 'sort', 'must be timestamp or -timestamp');
  }
  if (!/^\d{1,5}$/.test(limit) || Number(limit) < 1 || Number(limit) > MAX_LIMIT) {
    throw invalidField(400, 'limit', `must be an integer from 1 to ${MAX_LIMIT}`);
  }
  return {
    direction: sort === 'timestamp' ? 'ASC' : 'DESC',
    values: [
      series === undefined ? null : parseIdList(series, 'series'),
      from === undefined ? null : parseTimestamp(from, 'from'),
      to === undefined ? null : parseTimestamp(to, 'to'),
      Number(limit),
    ],
  };
}

const singleValues = {
  type: 'object',
  properties: Object.fromEntries(['series', 'from', 'to', 'sort', 'limit'].map((name) => [name, { type: 'string' }])),
};

export function measurementRoutes(app: FastifyInstance, pool: pg.Pool): void {
  app.get<{ Querystring: MeasurementQuery }>(
    '/api/measurements',
    { schema: { querystring: singleValues } },
    async ({ query }) => {
      const { direction, values } = parseQuery(query);
      const { rows } = await pool.query<Measurement>(
        `SELECT ${COLUMNS} FROM measurements
          WHERE ($1::bigint[] IS NULL OR series_id = ANY($1))
            AND ($2::timestamptz IS NULL OR measured_at >= $2)
            AND ($3::timestamptz IS NULL OR measured_at <= $3)
          ORDER BY measured_at ${direction}, id ${direction} LIMIT $4`,
        values,
      );
      return rows.map(withoutMissingSensor);
    },
  );

  app.get<{ Params: { id: string } }>('/api/measurements/:id', async ({ params }) => {
    const { rows } = await pool.query<Measurement>(`SELECT ${COLUMNS} FROM measurements WHERE id = $1`, [
      parseResourceId(params.id),
    ]);
    if (!rows[0]) throw new Problem(404, 'The measurement does not exist');
    return withoutMissingSensor(rows[0]);
  });

  app.post<{ Body: { value: number; timestamp?: string } }>(
    '/api/measurements',
    {
      onRequest: async (request) => void (await findSensorRange(pool, apiKeyDigest(request))),
      schema: { body: measurementBody },
    },
    async (request, reply) => {
      const { value, timestamp } = request.body;
      const measurement = await storeMeasurement(pool, request, value, measuredAt(timestamp));
      return reply.code(201).header('Location', `/api/measurements/${measurement.id}`).send(measurement);
    },
  );
}
