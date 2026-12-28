import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { required } from '../server/config.ts';
import type { Bidder, Metric } from './auction.ts';
import { call, describeFailure } from './client.ts';
import { backfill } from './run.ts';
import { createSource } from './source.ts';

interface DemoSeries {
  sensor: string;
  bidder: Bidder;
  metric: Metric;
  series: { name: string; minValue: number; maxValue: number; color: string; icon: string; unit: string };
}

const KEY_FILE = 'sensors.local.json';
const POINTS = 48;
const EVERY_MS = 30 * 60_000;

const DEMO: DemoSeries[] = [
  { sensor: 'bidder-a/cpm', bidder: 'base', metric: 'cpm', series: { name: 'CPM, bez agenta', minValue: 0, maxValue: 50, color: '#2a78d6', icon: 'circle', unit: 'USD' } },
  { sensor: 'bidder-b/cpm', bidder: 'shaded', metric: 'cpm', series: { name: 'CPM, z agentem', minValue: 0, maxValue: 50, color: '#eb6834', icon: 'square', unit: 'USD' } },
  { sensor: 'bidder-a/win-rate', bidder: 'base', metric: 'win-rate', series: { name: 'Win rate, bez agenta', minValue: 0, maxValue: 100, color: '#1baf7a', icon: 'triangle', unit: '%' } },
  { sensor: 'bidder-b/win-rate', bidder: 'shaded', metric: 'win-rate', series: { name: 'Win rate, z agentem', minValue: 0, maxValue: 100, color: '#4a3aa7', icon: 'diamond', unit: '%' } },
  { sensor: 'bidder-b/p99', bidder: 'shaded', metric: 'p99', series: { name: 'Opóźnienie p99, z agentem', minValue: 0, maxValue: 200, color: '#77776f', icon: 'cross', unit: 'ms' } },
];

async function requestJson<T>(api: string, method: string, path: string, token: string, body?: unknown): Promise<T> {
  const response = await call(api, method, path, token ? { Authorization: `Bearer ${token}` } : {}, body);
  if (!response.ok) throw new Error(`${method} ${path} failed. ${await describeFailure(response)}`);
  return (await response.json()) as T;
}

async function refuseSecondRun(api: string): Promise<void> {
  const existing = await requestJson<{ name: string }[]>(api, 'GET', '/api/series', '');
  const names = new Set(DEMO.map((demo) => demo.series.name));
  const duplicate = existing.find((series) => names.has(series.name));
  if (duplicate) throw new Error(`The demo series "${duplicate.name}" already exists; delete it first`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { api: { type: 'string' } } });
  if (!values.api) throw new Error('Usage: node generator/demo.ts --api <url>');
  const api = values.api;
  await refuseSecondRun(api);
  const credentials = { username: required(process.env, 'ADMIN_USERNAME'), password: required(process.env, 'ADMIN_PASSWORD') };
  const { accessToken } = await requestJson<{ accessToken: string }>(api, 'POST', '/api/auth/login', '', credentials);

  const keys: Record<string, string> = {};
  for (const { sensor, bidder, metric, series } of DEMO) {
    const { id } = await requestJson<{ id: number }>(api, 'POST', '/api/series', accessToken, series);
    const { apiKey } = await requestJson<{ apiKey: string }>(api, 'POST', '/api/sensors', accessToken, { name: sensor, seriesId: id });
    keys[sensor] = apiKey;
    await writeFile(KEY_FILE, JSON.stringify(keys, null, 2), { mode: 0o600 });
    const source = createSource({ source: 'auction', bidder, metric, min: 0, max: 1, periodMs: 1, seed: 1 });
    const totals = await backfill({ api, apiKey, label: sensor }, source, POINTS, EVERY_MS);
    if (totals.rejected > 0) throw new Error(`${totals.rejected} demo points of ${sensor} were rejected`);
  }
  await call(api, 'POST', '/api/auth/logout', { Authorization: `Bearer ${accessToken}` }, {});
  console.log(`Demo data is ready. The sensor keys are in ${KEY_FILE}.`);
}

await main().catch((error: Error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
