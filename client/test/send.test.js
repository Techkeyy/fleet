// What send() does when the connection breaks around a broadcast. No network: the provider is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import * as F from '../src/fleet.js';

const wallet = ethers.Wallet.createRandom();
const prep = {
  cfg: F.ATLANTIC, from: wallet.address, to: F.ATLANTIC.usdc, data: '0x', value: 0n, gasLimit: 100_000n,
  maxFeePerGas: F.GWEI, maxPriorityFeePerGas: 0n, charge: 69n, maxCharge: 73n, payerData: ethers.zeroPadValue('0x49', 32),
};
const charged = () => {
  const e = F.fleetIface.encodeEventLog('Charged', [wallet.address, 69n, 100_000n, F.GWEI]);
  return { address: F.ATLANTIC.fleet, topics: e.topics, data: e.data };
};
function provider({ broadcastFails = false, receiptErrors = 0, balanceFailsAfter = Infinity } = {}) {
  const s = { broadcasts: 0, reads: 0 };
  return Object.assign(s, {
    call: async () => { throw new Error('not under test'); },
    getTransactionCount: async () => 1,
    getBalance: async () => { if (s.reads++ >= balanceFailsAfter) throw new Error('offline'); return 1n; },
    send: async (method, [arg]) => {
      if (method === 'eth_sendRawTransaction') { s.broadcasts++; if (broadcastFails) throw new Error('socket hang up'); return ethers.keccak256(arg); }
      if (receiptErrors-- > 0) throw new Error('socket hang up');
      return { status: '0x1', blockNumber: '0x10', logs: [charged()] };
    },
  });
}
const go = (p, o = {}) => F.send(p, wallet, prep, { skipPreview: true, pollMs: 1, timeoutMs: 500, ...o });

test('a dropped connection while waiting does not lose the result', async () => {
  const p = provider({ receiptErrors: 3 });
  const r = await go(p);
  assert.equal(r.status, 'SUCCESS'); assert.equal(r.usdcCharged, 69n); assert.equal(p.broadcasts, 1);
});

test('if the connection never comes back, the hash is still returned', async () => {
  const p = provider({ receiptErrors: Infinity });
  const r = await go(p, { timeoutMs: 20 });
  assert.equal(r.status, 'PENDING'); assert.match(r.hash, /^0x[0-9a-f]{64}$/); assert.equal(p.broadcasts, 1);
});

test('a failed broadcast names the hash to check and is not retried', async () => {
  const p = provider({ broadcastFails: true });
  await assert.rejects(go(p), (e) => /^0x[0-9a-f]{64}$/.test(e.hash) && e.message.includes(e.hash));
  assert.equal(p.broadcasts, 1);
});

test('an unreadable balance afterwards is reported as unknown, not as zero', async () => {
  const p = provider({ balanceFailsAfter: 2 }); // one read in the preview, one before sending
  const r = await go(p);
  assert.equal(r.status, 'SUCCESS'); assert.equal(r.senderProsPaid, null); assert.equal(r.sponsored, null);
});
