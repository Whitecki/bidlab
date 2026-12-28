import { setTimeout as sleep } from 'node:timers/promises';
import { sendMeasurement } from './client.ts';
import type { Source } from './source.ts';

export interface Target {
  api: string;
  apiKey: string;
  label: string;
}

export interface Totals {
  stored: number;
  rejected: number;
}

async function sendPoint(target: Target, source: Source, at: Date, totals: Totals): Promise<void> {
  const value = source(at);
  const prefix = `${at.toISOString()}  ${target.label}`;
  if (value === undefined) {
    console.log(`${prefix}  skipped: no auction was won in this window`);
    return;
  }
  const outcome = await sendMeasurement(target.api, target.apiKey, value, at);
  if (outcome.kind === 'refused') throw new Error(`The sensor key was refused. ${outcome.reason}`);
  if (outcome.kind === 'stored') totals.stored++;
  else totals.rejected++;
  console.log(`${prefix}  ${value.toFixed(2)}  ${outcome.kind === 'stored' ? 'stored' : `REJECTED ${outcome.reason}`}`);
}

export async function backfill(target: Target, source: Source, count: number, everyMs: number): Promise<Totals> {
  const totals = { stored: 0, rejected: 0 };
  const last = Math.floor(Date.now() / everyMs) * everyMs;
  for (let point = count - 1; point >= 0; point--) {
    await sendPoint(target, source, new Date(last - point * everyMs), totals);
  }
  return totals;
}

export async function live(target: Target, source: Source, count: number, everyMs: number): Promise<Totals> {
  const totals = { stored: 0, rejected: 0 };
  for (let point = 0; point < count; point++) {
    if (point > 0) await sleep(everyMs);
    await sendPoint(target, source, new Date(), totals);
  }
  return totals;
}
