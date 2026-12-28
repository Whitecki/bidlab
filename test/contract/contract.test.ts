import assert from 'node:assert/strict';
import { test } from 'node:test';
import './access.ts';
import './series.ts';
import './measurements.ts';
import './protocol.ts';
import { onlyLocal } from './lab.ts';
import { statusesNeverSeen } from './openapi.ts';

test('the tests above saw every status of every operation in the contract', onlyLocal, () => {
  assert.deepEqual(statusesNeverSeen(), []);
});
