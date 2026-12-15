// The command line refuses bad input with one plain sentence, before it touches the network or a key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/fleet.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, T: `0x${'11'.repeat(32)}` } });

test('bad input gives a clear message and no stack trace', () => {
  const cases = [
    [['quote', '--gas', '0'], /whole number above 0/], [['quote', '--gas', 'abc'], /whole number above 0/], [['quote', '--gas', '-5'], /Error: /],
    [['open', '--key-env', 'T', '--amount', 'abc'], /USDC amount/], [['open', '--key-env', 'T', '--amount', '0.0000001'], /at most 6 decimals/],
    [['open', '--key-env', 'T', '--amount', '1', '--helper-fee', '2'], /cannot be more than/],
    [['send', '--key-env', 'NOT_SET_ANYWHERE', '--to', '0x1'], /is not set/], [['send', '--private-key', '0xabc'], /never accepted/], [['bogus'], /Unknown command/],
  ];
  for (const [args, want] of cases) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(' ')); assert.match(r.stderr, want); assert.doesNotMatch(r.stderr, /\n\s+at /, args.join(' '));
  }
});

test('--help exits cleanly', () => assert.equal(run('--help').status, 0));
