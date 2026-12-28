import assert from 'node:assert/strict';
import { test } from 'node:test';
import { observeMarket, shadeBid, simulateWindow } from '../generator/auction.ts';
import { createSource } from '../generator/source.ts';

const AT = new Date('2026-12-27T12:00:00Z');
const OPTIONS = { source: 'auction', bidder: 'base', metric: 'cpm', min: 0, max: 10, periodMs: 86_400_000, seed: 1 };

test('the same seed repeats the same auctions', () => {
  assert.deepEqual(simulateWindow(AT, 'shaded', 7), simulateWindow(AT, 'shaded', 7));
  assert.notDeepEqual(simulateWindow(AT, 'shaded', 7), simulateWindow(AT, 'shaded', 8));
});

test('shading never raises a bid and never goes below the floor', () => {
  // given
  const market = observeMarket(AT, 1);
  for (const bid of [0.5, 1, 1.01, 5, 9, 40]) {
    // when
    const shaded = shadeBid(bid, bid / 0.85, market);
    // then
    assert.ok(shaded <= bid && shaded >= Math.min(bid, 1), `${bid} became ${shaded}`);
  }
});

test('the shaded bidder pays less and wins fewer auctions', () => {
  // when
  const base = simulateWindow(AT, 'base', 1);
  const shaded = simulateWindow(AT, 'shaded', 1);
  // then
  assert.ok(shaded.cpm! < base.cpm!);
  assert.ok(shaded['win-rate'] < base['win-rate']);
});

test('uniform and sine values stay inside the range', () => {
  for (const source of ['uniform', 'sine']) {
    const valueAt = createSource({ ...OPTIONS, source });
    for (let hour = 0; hour < 24; hour++) {
      const value = valueAt(new Date(AT.getTime() + hour * 3_600_000))!;
      assert.ok(value >= 0 && value <= 10, `${source} gave ${value}`);
    }
  }
});

test('refuses unknown options and an empty range', () => {
  for (const change of [{ source: 'noise' }, { bidder: 'c' }, { metric: 'ctr' }, { source: 'uniform', min: 10 }]) {
    assert.throws(() => createSource({ ...OPTIONS, ...change }), JSON.stringify(change));
  }
});
