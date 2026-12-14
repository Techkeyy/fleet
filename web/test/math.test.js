import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/math.js';

const P = 620_000n;
const E18 = 10n ** 18n;

test('quote matches the contract formula and rounds up', () => {
  assert.equal(M.quoteUsdc(100_000n, M.GWEI, P), 69n); // 0.0001 PROS x 0.62 x 1.1 = 68.2 units
  assert.equal(M.quoteUsdc(0n, M.GWEI, P), 0n);
  assert.equal(M.quoteUsdc(5_000_000_000n, M.GWEI, P), 3_410_000n);
});

test('calls drain both tanks the same, but only Fleet collects', () => {
  const s = M.simSend(M.newSim(), P);
  assert.equal(s.plain, 45n * E18);
  assert.equal(s.fleet, s.plain);
  assert.equal(s.till, 3_410_000n);
});

test('refilling from the till puts back more PROS than was spent', () => {
  const s = M.simRefill(M.simSend(M.newSim(), P), P);
  assert.equal(s.till, 0n);
  assert.ok(s.fleet > M.TANK && s.fleet < 51n * E18);
});

test('an empty tank stops paying and Fleet stops charging', () => {
  let s = M.newSim();
  for (let i = 0; i < 12; i++) s = M.simSend(s, P);
  assert.equal(s.plain, 0n);
  assert.equal(s.fleet, 0n);
  assert.equal(s.till, 34_100_000n);
});
