import { createRandom, type Random } from './random.ts';

export interface Market {
  medianPrice: number;
  spread: number;
}

export interface BidderMetrics {
  cpm: number | undefined;
  'win-rate': number;
  p99: number;
}

export type Bidder = 'base' | 'shaded';
export type Metric = keyof BidderMetrics;

const AUCTIONS_PER_WINDOW = 2000;
const DAY_MS = 24 * 60 * 60_000;
const FLOOR_PRICE = 1;
const MEDIAN_VALUE = 9;
const BID_SHARE_OF_VALUE = 0.85;
const SHADING_STEPS = 20;
const BASE_LATENCY_MS = 4;
const AGENT_LATENCY_MS = 1.5;

export function marketAt(at: Date): Market {
  const dayShare = (at.getTime() % DAY_MS) / DAY_MS;
  return { medianPrice: 7 + 1.5 * Math.sin(2 * Math.PI * (dayShare - 0.35)), spread: 0.45 };
}

function rivalPrice(market: Market, random: Random): number {
  return Math.max(FLOOR_PRICE, market.medianPrice * Math.exp(market.spread * random.normal()));
}

export function observeMarket(at: Date, seed: number): Market {
  const random = createRandom(`${seed}:${at.toISOString()}:history`);
  const logs = Array.from({ length: AUCTIONS_PER_WINDOW }, () => Math.log(rivalPrice(marketAt(at), random)));
  const mean = logs.reduce((sum, log) => sum + log, 0) / logs.length;
  const variance = logs.reduce((sum, log) => sum + (log - mean) ** 2, 0) / logs.length;
  return { medianPrice: Math.exp(mean), spread: Math.sqrt(variance) };
}

function winProbability(price: number, market: Market): number {
  const score = (Math.log(price) - Math.log(market.medianPrice)) / market.spread;
  return 1 / (1 + Math.exp(-1.7 * score));
}

export function shadeBid(bid: number, value: number, market: Market): number {
  let best = { price: bid, surplus: (value - bid) * winProbability(bid, market) };
  for (let step = 1; step < SHADING_STEPS; step++) {
    const price = FLOOR_PRICE + ((bid - FLOOR_PRICE) * step) / SHADING_STEPS;
    const surplus = (value - price) * winProbability(price, market);
    if (price >= FLOOR_PRICE && price < bid && surplus > best.surplus) best = { price, surplus };
  }
  return best.price;
}

function percentile99(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.99) - 1] ?? 0;
}

export function simulateWindow(at: Date, bidder: Bidder, seed: number): BidderMetrics {
  const random = createRandom(`${seed}:${at.toISOString()}`);
  const market = marketAt(at);
  const observed = observeMarket(at, seed);
  const latencies: number[] = [];
  let wins = 0;
  let spend = 0;
  for (let auction = 0; auction < AUCTIONS_PER_WINDOW; auction++) {
    const rival = rivalPrice(market, random);
    const value = MEDIAN_VALUE * Math.exp(0.25 * random.normal());
    const latency = BASE_LATENCY_MS * Math.exp(0.35 * random.normal());
    const agentLatency = AGENT_LATENCY_MS * Math.exp(0.35 * random.normal());
    const bid = value * BID_SHARE_OF_VALUE;
    const price = bidder === 'shaded' ? shadeBid(bid, value, observed) : bid;
    latencies.push(bidder === 'shaded' ? latency + agentLatency : latency);
    if (price > rival) {
      wins++;
      spend += price;
    }
  }
  return {
    cpm: wins > 0 ? spend / wins : undefined,
    'win-rate': (100 * wins) / AUCTIONS_PER_WINDOW,
    p99: percentile99(latencies),
  };
}
