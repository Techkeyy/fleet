import test from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { signOpen, ATLANTIC } from '../../client/src/fleet.js';
import { handleOpen, validateOpenBody, HELPER_FEE, OPEN_GAS, MIN_HELPER_BALANCE } from '../api/open.js';

const NOW = 1_800_000_000;
const user = ethers.Wallet.createRandom();
const toBody = async (o = {}) => {
  const s = await signOpen(user, { amount: 5_000_000n, helperFee: HELPER_FEE, validBefore: BigInt(NOW + 3600), ...o });
  return JSON.parse(JSON.stringify(s, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
};
function deps({ callFails = false, sendFails = false, balance = 10n ** 15n } = {}) {
  const log = { calls: [], sends: [] };
  const provider = {
    call: async (tx) => { log.calls.push(tx); if (callFails) throw new Error('execution reverted: secret detail'); return '0x'; },
    getBalance: async () => balance,
  };
  const wallet = {
    address: ethers.Wallet.createRandom().address, provider,
    sendTransaction: async (tx) => { log.sends.push(tx); if (sendFails) throw new Error('insufficient funds for gas SECRETKEY'); return { hash: '0x' + '11'.repeat(32) }; },
  };
  return { d: { wallet, now: () => NOW }, log };
}

test('a valid signed open is simulated first, then submitted with exactly 1 wei', async () => {
  const { d, log } = deps();
  const r = await handleOpen({ method: 'POST', body: await toBody() }, d);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, hash: '0x' + '11'.repeat(32) });
  assert.equal(log.calls.length, 1);
  assert.equal(log.sends.length, 1);
  assert.equal(log.sends[0].value, 1n);
  assert.equal(log.sends[0].to, ATLANTIC.fleet);
  assert.equal(log.calls[0].data, log.sends[0].data);
  assert.equal(log.sends[0].gasLimit, OPEN_GAS);
});

test('the helper is only online when it can afford to submit a load', async () => {
  assert.ok(MIN_HELPER_BALANCE >= OPEN_GAS * 2_000_000_000n);
  for (const [balance, online] of [[MIN_HELPER_BALANCE - 1n, false], [MIN_HELPER_BALANCE, true]]) {
    assert.equal((await handleOpen({ method: 'GET' }, deps({ balance }).d)).body.online, online);
  }
});

test('wrong fee, out-of-range amount, bad shape and bad timing are refused before any chain call', async () => {
  const { d, log } = deps();
  const cases = [
    [{ helperFee: 0n }, 'wrong_fee'],
    [{ helperFee: 20_000n }, 'wrong_fee'],
    [{ amount: 99_999n }, 'amount_out_of_range'],
    [{ amount: 20_000_001n }, 'amount_out_of_range'],
    [{ validBefore: BigInt(NOW - 5) }, 'expired'],
    [{ validBefore: BigInt(NOW + 10) }, 'expired'],
    [{ validBefore: BigInt(NOW + 200_000) }, 'too_long'],
    [{ validAfter: BigInt(NOW + 100) }, 'not_yet_valid'],
  ];
  for (const [o, code] of cases) {
    const r = await handleOpen({ method: 'POST', body: await toBody(o) }, d);
    assert.equal(r.status, 400, code);
    assert.equal(r.body.code, code);
  }
  const good = await toBody();
  for (const patch of [{ user: 'nope' }, { r: '0x12' }, { s: 5 }, { salt: 'x' }, { v: 1 }, { amount: 5 }, { amount: '-5' }]) {
    assert.equal((await handleOpen({ method: 'POST', body: { ...good, ...patch } }, d)).status, 400, JSON.stringify(patch));
  }
  for (const body of [null, undefined, 'str', [], 7]) assert.equal((await handleOpen({ method: 'POST', body }, d)).status, 400);
  assert.equal(log.calls.length + log.sends.length, 0);
});

test('boundary amounts 0.1 and 20 USDC are accepted', async () => {
  const { d } = deps();
  for (const amount of [100_000n, 20_000_000n]) assert.equal((await handleOpen({ method: 'POST', body: await toBody({ amount }) }, d)).status, 200);
});

test('a failed simulation means nothing is submitted, and no raw error comes back', async () => {
  const { d, log } = deps({ callFails: true });
  const r = await handleOpen({ method: 'POST', body: await toBody() }, d);
  assert.equal(r.status, 422);
  assert.equal(log.sends.length, 0);
  assert.ok(!/secret detail|revert/i.test(JSON.stringify(r.body)));
});

test('a failed submit returns a plain message, never the raw error', async () => {
  const { d } = deps({ sendFails: true });
  const r = await handleOpen({ method: 'POST', body: await toBody() }, d);
  assert.equal(r.status, 502);
  assert.ok(!/SECRETKEY|insufficient/.test(JSON.stringify(r.body)));
});

test('with no key the helper is offline: POST says so, GET reports it', async () => {
  const d = { wallet: null, now: () => NOW };
  const p = await handleOpen({ method: 'POST', body: await toBody() }, d);
  assert.equal(p.status, 503);
  assert.equal(p.body.code, 'helper_offline');
  const g = await handleOpen({ method: 'GET' }, d);
  assert.equal(g.status, 200);
  assert.equal(g.body.online, false);
  assert.equal(g.body.reason, 'no_key');
  assert.equal(g.body.fee, '10000');
});

test('GET: online with a funded helper, offline when its PROS has run out or the read fails', async () => {
  assert.equal((await handleOpen({ method: 'GET' }, deps().d)).body.online, true);
  assert.equal((await handleOpen({ method: 'GET' }, deps({ balance: 0n }).d)).body.reason, 'no_balance');
  const d = deps().d; d.wallet.provider.getBalance = async () => { throw new Error('boom'); };
  assert.equal((await handleOpen({ method: 'GET' }, d)).body.online, false);
});

test('other methods are refused', async () => {
  assert.equal((await handleOpen({ method: 'DELETE' }, deps().d)).status, 405);
});

test('validateOpenBody normalises the address and keeps bigint fields', async () => {
  const b = await toBody();
  const v = validateOpenBody({ ...b, user: b.user.toLowerCase() }, NOW);
  assert.equal(v.ok, true);
  assert.equal(v.open.user, user.address);
  assert.equal(typeof v.open.amount, 'bigint');
});

test('malformed JSON is a 400, even when the host parser throws', async () => {
  const { default: handler } = await import('../api/open.js');
  const { defaultDeps } = await import('../api/open.js');
  const deps = defaultDeps(); const old = deps.wallet; deps.wallet = {};
  const res = { setHeader() {}, end(t) { this.text = t; } };
  try { await handler({ method: 'POST', get body() { throw new Error('Invalid JSON'); } }, res); } finally { deps.wallet = old; }
  assert.equal(res.statusCode, 400);
});
