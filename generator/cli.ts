import { parseArgs } from 'node:util';
import { backfill, live } from './run.ts';
import { createSource } from './source.ts';

const USAGE = `Usage: node generator/cli.ts <backfill|live> --api <url> [options]

  backfill            send --count points with past timestamps, --every apart, ending now
  live                send the current value every --every, --count times (default: until stopped)

  --api <url>         address of the application, without /api
  --key <key>         sensor API key (default: the BIDLAB_API_KEY variable)
  --count <n>         number of points (backfill default: 48)
  --every <time>      for example 5s, 30m or 1h (default: 30m for backfill, 5s for live)
  --source <name>     auction (default), uniform or sine
  --metric <name>     auction only: cpm, win-rate or p99
  --bidder <name>     auction only: base, or shaded with the bid shading agent
  --min, --max <n>    uniform and sine only: range of values
  --period <time>     sine only: length of one wave (default: 24h)
  --seed <n>          the same seed repeats the same auctions (default: 1)`;

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000 };

function duration(name: string, raw: string): number {
  const [, amount, unit] = /^(\d+)([smh])$/.exec(raw) ?? [];
  const milliseconds = Number(amount) * (UNIT_MS[unit ?? ''] ?? NaN);
  if (!(milliseconds > 0)) throw new Error(`--${name} must look like 5s, 30m or 1h`);
  return milliseconds;
}

function number(name: string, raw: string): number {
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(value)) throw new Error(`--${name} must be a number`);
  return value;
}

function pointCount(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const count = number('count', raw);
  if (!Number.isInteger(count) || count < 1) throw new Error('--count must be a whole number above 0');
  return count;
}

async function main(): Promise<void> {
  const text = { type: 'string' } as const;
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      api: text, key: text, count: text, every: text, metric: text, min: text, max: text,
      source: { ...text, default: 'auction' }, bidder: { ...text, default: 'base' },
      period: { ...text, default: '24h' }, seed: { ...text, default: '1' }, help: { type: 'boolean' },
    },
  });
  const [mode] = positionals;
  if (values.help || (mode !== 'backfill' && mode !== 'live')) return console.log(USAGE);
  const apiKey = values.key ?? process.env.BIDLAB_API_KEY;
  if (!values.api || !apiKey) throw new Error('--api and a sensor key (--key or BIDLAB_API_KEY) are required');

  const source = createSource({
    source: values.source, bidder: values.bidder, metric: values.metric ?? 'cpm',
    min: number('min', values.min ?? '0'), max: number('max', values.max ?? '100'),
    periodMs: duration('period', values.period), seed: number('seed', values.seed),
  });
  const label = values.source === 'auction' ? `${values.bidder}/${values.metric ?? 'cpm'}` : values.source;
  const target = { api: values.api, apiKey, label };
  const totals =
    mode === 'backfill'
      ? await backfill(target, source, pointCount(values.count, 48), duration('every', values.every ?? '30m'))
      : await live(target, source, pointCount(values.count, Infinity), duration('every', values.every ?? '5s'));
  console.log(`Done: ${totals.stored} stored, ${totals.rejected} rejected`);
  if (totals.rejected > 0) process.exitCode = 1;
}

await main().catch((error: Error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
