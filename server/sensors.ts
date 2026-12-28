import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { adminOnly } from './auth.ts';
import { createSecret, digest } from './credentials.ts';
import { invalidField, Problem } from './problem.ts';
import { parseResourceId, requireText } from './validation.ts';

interface Sensor {
  id: number;
  name: string;
  seriesId: number;
  createdAt: Date;
  lastMeasurementAt: Date | null;
}

interface SensorPath {
  Params: { id: string };
}

const SELECT_SENSORS = `
  SELECT s.id, s.name, s.series_id AS "seriesId", s.created_at AS "createdAt",
         (SELECT max(m.measured_at) FROM measurements m WHERE m.sensor_id = s.id) AS "lastMeasurementAt"
    FROM sensors s`;

const sensorBody = {
  type: 'object',
  required: ['name', 'seriesId'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 100 },
    seriesId: { type: ['integer', 'string'] },
  },
} as const;

async function registerSensor(pool: pg.Pool, name: string, seriesId: string | number, apiKey: string): Promise<Sensor> {
  requireText(name, 'name');
  const { rows } = await pool.query<Sensor>(
    `INSERT INTO sensors (name, series_id, key_hash)
     SELECT $1, id, $3 FROM series WHERE id::text = $2 FOR KEY SHARE
     RETURNING id, name, series_id AS "seriesId", created_at AS "createdAt", NULL AS "lastMeasurementAt"`,
    [name, String(seriesId).replaceAll('\0', ''), digest(apiKey)],
  );
  if (!rows[0]) throw invalidField(422, 'seriesId', 'does not point to an existing series');
  return rows[0];
}

export function sensorRoutes(app: FastifyInstance, pool: pg.Pool): void {
  const onRequest = adminOnly(pool);

  app.get('/api/sensors', { onRequest }, async () => (await pool.query<Sensor>(`${SELECT_SENSORS} ORDER BY s.id`)).rows);

  app.get<SensorPath>('/api/sensors/:id', { onRequest }, async ({ params }) => {
    const { rows } = await pool.query<Sensor>(`${SELECT_SENSORS} WHERE s.id = $1`, [parseResourceId(params.id)]);
    if (!rows[0]) throw new Problem(404, 'The sensor does not exist');
    return rows[0];
  });

  app.post<{ Body: { name: string; seriesId: string | number } }>(
    '/api/sensors',
    { onRequest, schema: { body: sensorBody } },
    async ({ body }, reply) => {
      const apiKey = createSecret();
      const sensor = await registerSensor(pool, body.name, body.seriesId, apiKey);
      return reply
        .code(201)
        .header('Location', `/api/sensors/${sensor.id}`)
        .header('Cache-Control', 'no-store')
        .send({ ...sensor, apiKey });
    },
  );

  app.delete<SensorPath>('/api/sensors/:id', { onRequest }, async ({ params }, reply) => {
    const { rowCount } = await pool.query('DELETE FROM sensors WHERE id = $1', [parseResourceId(params.id)]);
    if (!rowCount) throw new Problem(404, 'The sensor does not exist');
    return reply.code(204).send();
  });
}
