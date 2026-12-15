import test from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { ATLANTIC, fleetIface } from '../../client/src/fleet.js';
import { handleStarter, GRANT } from '../api/starter.js';
import * as S from '../src/steps.js';

const user = ethers.Wallet.createRandom().address;
const usdc = new ethers.Interface(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
function deps({ stock = 5_000_000n, has = 0n, nonce = 0, pros = 0n, credit = 0n, spent = 0n, helperPros = 10n ** 15n, readFails = false, simFails = false, sendFails = false } = {}) {
  const sends = []; const address = ethers.Wallet.createRandom().address;
  const provider = {
    getBalance: async (a) => (a === address ? helperPros : pros),
    getTransactionCount: async () => nonce,
    call: async (tx) => {
      if (readFails) throw new Error('SECRET');
      if (tx.to === ATLANTIC.fleet) return ethers.AbiCoder.defaultAbiCoder().encode(['uint128', 'uint128'], [credit, spent]);
      if (tx.data.startsWith(usdc.getFunction('transfer').selector)) { if (simFails) throw new Error('SECRET'); return '0x'; }
      const [who] = usdc.decodeFunctionData('balanceOf', tx.data);
      return usdc.encodeFunctionResult('balanceOf', [who === address ? stock : has]);
    },
  };
  return { sends, d: { wallet: { address, provider, sendTransaction: async (tx) => { await new Promise((r) => setTimeout(r, 5)); if (sendFails) throw new Error('SECRET'); sends.push(tx); return { hash: '0x' + '22'.repeat(32) }; } } } };
}
const post = (d, body = { user }) => handleStarter({ method: 'POST', body }, d);

test('a new account gets exactly the fixed grant', async () => {
  const { d, sends } = deps();
  const r = await post(d, { user: user.toLowerCase(), amount: '999999999' });
  assert.equal(r.status, 200); assert.equal(sends.length, 1); assert.equal(sends[0].to, ATLANTIC.usdc); assert.equal(sends[0].value, undefined);
  const [to, amount] = usdc.decodeFunctionData('transfer', sends[0].data);
  assert.equal(to, user); assert.equal(amount, GRANT);
});
test('any sign of earlier use is refused', async () => {
  for (const used of [{ has: 1n }, { nonce: 1 }, { pros: 1n }, { credit: 1n }, { spent: 1n }]) {
    const { d, sends } = deps(used); const r = await post(d);
    assert.equal(r.body.code, 'not_new', JSON.stringify(used, (_, v) => String(v))); assert.equal(sends.length, 0);
  }
});
test('two requests at once for one account send once', async () => {
  const { d, sends } = deps(); const r = await Promise.all([post(d), post(d)]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]); assert.equal(sends.length, 1);
});
test('it stops when the stock or the gas money runs out, and GET says so', async () => {
  for (const o of [{ stock: GRANT - 1n }, { helperPros: 0n }]) {
    const { d, sends } = deps(o); assert.equal((await post(d)).body.code, 'empty'); assert.equal(sends.length, 0);
    assert.equal((await handleStarter({ method: 'GET' }, d)).body.available, false);
  }
  const g = (await handleStarter({ method: 'GET' }, deps().d)).body; assert.equal(g.available, true); assert.equal(g.left, 20);
});
test('bad input and failures send nothing and leak nothing', async () => {
  for (const b of [null, {}, { user: 'x' }, { user: 5 }, 'str', []]) { const { d, sends } = deps(); assert.equal((await post(d, b)).status, 400); assert.equal(sends.length, 0); }
  for (const o of [{ readFails: true }, { simFails: true }, { sendFails: true }]) { const { d, sends } = deps(o); const r = await post(d); assert.equal(r.status, 502); assert.equal(sends.length, 0); assert.ok(!/SECRET/.test(JSON.stringify(r))); }
  assert.equal((await handleStarter({ method: 'POST', body: { user } }, { wallet: null })).status, 503);
  assert.equal((await handleStarter({ method: 'PUT' }, deps().d)).status, 405);
  assert.equal((await handleStarter({ method: 'POST' }, deps().d)).status, 400);
});
test('suggested amounts always leave something to send', () => {
  assert.equal(S.suggestLoad(250_000n), 150_000n); assert.equal(S.suggestSend(100_000n), 50_000n);
  assert.equal(S.suggestLoad(20_000_000n), 5_000_000n); assert.equal(S.suggestSend(15_000_000n), 1_000_000n);
  assert.equal(S.suggestLoad(100_000n), S.MIN_LOAD); assert.equal(S.suggestSend(5n), 5n);
});
