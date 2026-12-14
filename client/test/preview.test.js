import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import * as F from '../src/fleet.js';

const cfg = F.ATLANTIC;
const FROM = ethers.Wallet.createRandom().address;

// A stub chain: answers the calls preview makes, by function name. A value that is an Error is thrown.
function stub(s) {
  const encode = (iface, fn, vals) => iface.encodeFunctionResult(fn, vals);
  return {
    async call({ to, data }) {
      const sel = data.slice(0, 10);
      const pick = (iface, fn, key, vals) => {
        if (sel !== iface.getFunction(fn).selector) return undefined;
        const x = s[key];
        if (x instanceof Error) throw x;
        return encode(iface, fn, vals(x));
      };
      return pick(F.registryIface, 'lockedBalanceOf', 'locked', (x) => [x])
        ?? pick(F.registryIface, 'withdrawalOf', 'exit', (x) => [x, 0n])
        ?? pick(F.registryIface, 'maxGasPriceOf', 'cap', (x) => [x])
        ?? pick(F.fleetIface, 'accounts', 'credit', (x) => [x, 0n])
        ?? pick(F.fleetIface, 'willPay', 'willPay', (x) => [x])
        ?? assert.fail(`unexpected call ${sel} to ${to}`);
    },
    async getBalance() { return s.pros; },
    async getTransactionCount() { return s.nonce; },
  };
}
const good = { locked: 50n * 10n ** 18n, exit: 0n, cap: 2_000_000_000n, credit: 1_000_000n, willPay: true, pros: 1n, nonce: 0 };
const prep = (over = {}) => ({
  cfg, from: FROM, to: cfg.fleet, data: '0x', value: 0n, gasLimit: 100000n, maxFeePerGas: 1_000_000_000n,
  maxPriorityFeePerGas: 0n, charge: 69_000n, maxCharge: 72_450n, payerData: '0x', ...over,
});
const codes = (pv) => pv.reasons.map((r) => r.code);

test('preview passes only when everything checks', async () => {
  const pv = await F.preview(stub(good), prep());
  assert.equal(pv.ok, true);
  assert.deepEqual([pv.reasons, pv.unknown], [[], []]);
});
test('preview: not enough credit', async () => {
  assert.deepEqual(codes(await F.preview(stub({ ...good, credit: 1000n, willPay: false }), prep())), ['NOT_ENOUGH_CREDIT']);
});
test('preview: over the signed maximum', async () => {
  const pv = await F.preview(stub({ ...good, willPay: false }), prep({ maxCharge: 60_000n }));
  assert.deepEqual(codes(pv), ['OVER_MAX']);
});
test('preview: vault empty', async () => {
  const pv = await F.preview(stub({ ...good, locked: 0n, willPay: true }), prep());
  assert.deepEqual(codes(pv), ['VAULT_EMPTY']);
  assert.equal(pv.ok, false);
});
test('preview: vault exiting', async () => {
  assert.deepEqual(codes(await F.preview(stub({ ...good, exit: 5n }), prep())), ['VAULT_EXITING']);
});
test('preview: gas price above cap', async () => {
  assert.deepEqual(codes(await F.preview(stub({ ...good, cap: 500_000_000n }), prep())), ['GAS_PRICE_ABOVE_CAP']);
});
test('preview: account not activated', async () => {
  assert.deepEqual(codes(await F.preview(stub({ ...good, pros: 0n, nonce: 0 }), prep())), ['NOT_ACTIVATED']);
});
test('preview: willPay declines for an unexplained reason', async () => {
  assert.deepEqual(codes(await F.preview(stub({ ...good, willPay: false }), prep())), ['WILLPAY_DECLINED']);
});
test('preview: an unreadable state is unknown, never ok', async () => {
  for (const key of ['locked', 'exit', 'cap', 'credit', 'willPay']) {
    const pv = await F.preview(stub({ ...good, [key]: new Error('rpc down') }), prep());
    assert.equal(pv.ok, false, key);
    assert.ok(pv.unknown.length >= 1, key);
    assert.deepEqual(pv.reasons.filter((r) => r.code.startsWith('UNKNOWN')), [], key);
  }
});
test('send refuses when preview does not pass and broadcasts nothing', async () => {
  const w = ethers.Wallet.createRandom();
  const p = stub({ ...good, locked: 0n });
  p.send = async () => assert.fail('must not broadcast');
  await assert.rejects(F.send(p, w, prep({ from: w.address })), (e) => e.name === 'FleetRefused' && e.preview.reasons[0].code === 'VAULT_EMPTY');
});
test('preview: a vault that holds PROS but is below the minimum fails', async () => {
  assert.deepEqual(codes(await F.preview(stub({ ...good, locked: 39n * 10n ** 18n }), prep())), ['VAULT_BELOW_MINIMUM']);
});
