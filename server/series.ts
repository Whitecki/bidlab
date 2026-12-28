import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { adminOnly } from './auth.ts';
import { withTransaction } from './database.ts';
import { invalidField, Problem } from './problem.ts';
import { parseResourceId, refuseControlCharacters, requireText } from './validation.ts';

interface SeriesInput {
  name: string;
  minValue: number;
  maxValue: number;
  color: string;
  icon?: string | null;
  unit?: string | null;
}

interface Series extends SeriesInput {
  id: number;
}

interface SeriesPath {
  Params: { id: string };
}

const COLUMNS = 'id, name, min_value AS "minValue", max_value AS "maxValue", color, icon, unit';

const seriesBody = {
  type: 'object',
  required: ['name', 'minValue', 'maxValue', 'color'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 100 },
    minValue: { type: 'number' },
    maxValue: { type: 'number' },
    color: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$' },
    icon: { type: ['string', 'null'], maxLength: 50 },
    unit: { type: ['string', 'null'], maxLength: 20 },
  },
} as const;

function columnValues(input: SeriesInput): unknown[] {
  requireText(input.name, 'name');
  refuseControlCharacters(input.icon, 'icon');
  refuseControlCharacters(input.unit, 'unit');
  if (input.minValue >= input.maxValue) throw invalidField(422, 'minValue', 'must be lower than maxValue');
  return [input.name, input.minValue, input.maxValue, input.color, input.icon ?? null, input.unit ?? null];
}

async function updateSeries(pool: pg.Pool, id: number, input: SeriesInput): Promise<Series | undefined> {
  const values = columnValues(input);
  return withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM series WHERE id = $1 FOR UPDATE', [id]);
    const outside = await client.query(
      'SELECT 1 FROM measurements WHERE series_id = $1 AND (value < $2 OR value > $3) LIMIT 1',
      [id, input.minValue, input.maxValue],
    );
    if (outside.rowCount) throw new Problem(409, 'The new range excludes measurements that are already stored');
    const { rows } = await client.query<Series>(
      `UPDATE series SET name = $2, min_value = $3, max_value = $4, color = $5, icon = $6, unit = $7
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, ...values],
    );
    return rows[0];
  });
}

function found(series: Series | undefined): Series {
  if (!series) throw new Problem(404, 'The series does not exist');
  return series;
}

export function seriesRoutes(app: FastifyInstance, pool: pg.Pool): void {
  const onRequest = adminOnly(pool);

  app.get('/api/series', async () => (await pool.query<Series>(`SELECT ${COLUMNS} FROM series ORDER BY id`)).rows);

  app.get<SeriesPath>('/api/series/:id', async ({ params }) => {
    const { rows } = await pool.query<Series>(`SELECT ${COLUMNS} FROM series WHERE id = $1`, [parseResourceId(params.id)]);
    return found(rows[0]);
  });

  app.post<{ Body: SeriesInput }>('/api/series', { onRequest, schema: { body: seriesBody } }, async ({ body }, reply) => {
    const { rows } = await pool.query<Series>(
      `INSERT INTO series (name, min_value, max_value, color, icon, unit)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
      columnValues(body),
    );
    const series = found(rows[0]);
    return reply.code(201).header('Location', `/api/series/${series.id}`).send(series);
  });

  app.put<SeriesPath & { Body: SeriesInput }>(
    '/api/series/:id',
    { onRequest, schema: { body: seriesBody } },
    async ({ params, body }) => found(await updateSeries(pool, parseResourceId(params.id), body)),
  );

  app.delete<SeriesPath>('/api/series/:id', { onRequest }, async ({ params }, reply) => {
    const { rowCount } = await pool.query('DELETE FROM series WHERE id = $1', [parseResourceId(params.id)]);
    if (!rowCount) throw new Problem(404, 'The series does not exist');
    return reply.code(204).send();
  });
}
