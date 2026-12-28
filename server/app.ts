import accepts from '@fastify/accepts';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authRoutes } from './auth.ts';
import { measurementRoutes } from './measurements.ts';
import { Problem, sendProblem } from './problem.ts';
import { sensorRoutes } from './sensors.ts';
import { seriesRoutes } from './series.ts';

const JSON_TYPES = ['application/json', 'application/problem+json'];
const BODY_LIMIT_BYTES = 16 * 1024;
const HOME_PAGE = `<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>BidLab</title>
<meta name="viewport" content="width=device-width"></head><body><main><h1>BidLab</h1>
<p>Telemetria kontenerowego biddera. Dane: <a href="/api/series">/api/series</a></p></main></body></html>`;

export async function buildApp(pool: pg.Pool, logger: boolean): Promise<FastifyInstance> {
  const app = Fastify({
    logger,
    bodyLimit: BODY_LIMIT_BYTES,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false, allErrors: true } },
  });
  app.removeContentTypeParser('text/plain');
  app.setErrorHandler(sendProblem);
  app.setNotFoundHandler(() => {
    throw new Problem(404, 'The resource does not exist');
  });
  await app.register(helmet);
  await app.register(accepts);
  app.addHook('onRequest', async (request) => {
    if (request.url.startsWith('/api/') && !request.accepts().type(JSON_TYPES)) throw new Problem(406, 'Only application/json is available');
  });

  app.get('/', async (_request, reply) => reply.type('text/html; charset=utf-8').send(HOME_PAGE));
  app.get('/api/health', async () => {
    await pool.query('SELECT 1');
    return { status: 'ok' };
  });
  authRoutes(app, pool);
  seriesRoutes(app, pool);
  sensorRoutes(app, pool);
  measurementRoutes(app, pool);
  return app;
}
