import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import * as F from '../src/fleet.js';

const provider = new ethers.JsonRpcProvider(F.ATLANTIC.rpc, F.ATLANTIC.chainId, { staticNetwork: true });
let reachable = true;
try { await provider.send('eth_chainId', []); } catch { reachable = false; }
const opts = { skip: reachable ? false : 'Atlantic RPC unreachable' };

test('live (read-only): doctor agrees with the registry about the vault', opts, async () => {
  const rows = await F.doctor(provider);
  const reg = new ethers.Contract(F.ATLANTIC.registry, ['function lockedBalanceOf(address) view returns (uint256)'], provider);
  const locked = await reg.lockedBalanceOf(F.ATLANTIC.fleet);
  assert.equal(rows.find((r) => r.name === 'vault').status, locked === 0n ? 'fail' : 'ok');
  assert.equal(rows.some((r) => r.status === 'unknown'), false);
});

test('live (read-only): a fresh address is refused with the right reasons', opts, async () => {
  const fresh = ethers.Wallet.createRandom().address;
  const prep = await F.prepare(provider, F.ATLANTIC, { from: fresh, to: F.ATLANTIC.fleet, data: '0x' }, { gasLimit: 100000n });
  const pv = await F.preview(provider, prep);
  const codes = pv.reasons.map((r) => r.code);
  assert.equal(pv.ok, false);
  for (const c of ['NOT_ENOUGH_CREDIT', 'NOT_ACTIVATED']) assert.ok(codes.includes(c), `${c} in ${codes}`);
  assert.deepEqual(pv.unknown, []);
});
