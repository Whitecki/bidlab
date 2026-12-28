import { buildApp } from './app.ts';
import { ensureAdmin } from './auth.ts';
import { loadConfig } from './config.ts';
import { createPool, migrate } from './database.ts';

const config = loadConfig(process.env);
const pool = createPool(config.databaseUrl);
await migrate(pool);
await ensureAdmin(pool, config.adminUsername, config.adminPassword);

const app = await buildApp(pool, true);
pool.on('error', (error) => app.log.error({ err: error }, 'idle database connection failed'));
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => void app.close().then(() => pool.end()));
}
await app.listen({ port: config.port, host: '0.0.0.0' });
