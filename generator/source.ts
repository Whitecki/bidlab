import { simulateWindow, type Bidder, type Metric } from './auction.ts';
import { createRandom } from './random.ts';

export type Source = (at: Date) => number | undefined;

export interface SourceOptions {
  source: string;
  bidder: string;
  metric: string;
  min: number;
  max: number;
  periodMs: number;
  seed: number;
}

const BIDDERS: readonly string[] = ['base', 'shaded'] satisfies Bidder[];
const METRICS: readonly string[] = ['cpm', 'win-rate', 'p99'] satisfies Metric[];

function oneOf<T extends string>(name: string, value: string, allowed: readonly string[]): T {
  if (!allowed.includes(value)) throw new Error(`--${name} must be one of: ${allowed.join(', ')}`);
  return value as T;
}

export function createSource(options: SourceOptions): Source {
  const { min, max, periodMs, seed } = options;
  const kind = oneOf<'auction' | 'uniform' | 'sine'>('source', options.source, ['auction', 'uniform', 'sine']);
  if (kind === 'auction') {
    const bidder = oneOf<Bidder>('bidder', options.bidder, BIDDERS);
    const metric = oneOf<Metric>('metric', options.metric, METRICS);
    return (at) => simulateWindow(at, bidder, seed)[metric];
  }
  if (!(min < max)) throw new Error('--min must be lower than --max');
  if (kind === 'uniform') return (at) => min + (max - min) * createRandom(`${seed}:${at.toISOString()}`).uniform();
  return (at) => (min + max) / 2 + ((max - min) / 2) * Math.sin((2 * Math.PI * at.getTime()) / periodMs);
}
