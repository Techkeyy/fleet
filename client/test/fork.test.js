import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { ethers } from 'ethers';
import * as F from '../src/fleet.js';

// Runs the real Fleet, USDC and registry code on a local anvil fork of Atlantic (reads only from the live RPC).
// anvil cannot run type 0x53, so this proves open / balance / withdraw / preview against the real contracts, not sponsorship.
const have = spawnSync('anvil', ['--version'], { shell: false }).status === 0;
const opts = { skip: have ? false : 'anvil not installed' };

const cfg = F.ATLANTIC;
let proc, provider, port;

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });

before(async () => {
  if (!have) return;
  port = await freePort();
  proc = spawn('anvil', ['--fork-url', cfg.rpc, '--hardfork', 'cancun', '--port', String(port), '--base-fee', '0', '--gas-price', '0', '--silent']);
  proc.on('error', () => {});
  provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${port}`, undefined, { staticNetwork: new ethers.Network('fork', cfg.chainId), batchMaxCount: 1 });
  for (let i = 0; i < 100; i++) {
    try { await provider.send('eth_chainId', []); return; } catch { await new Promise((r) => setTimeout(r, 300)); }
  }
  throw new Error('anvil did not start');
});
after(() => { provider?.destroy(); if (proc) proc.kill(); });

async function giveUsdc(addr, amount) {
  const coder = ethers.AbiCoder.defaultAbiCoder();
  for (let slot = 0; slot < 30; slot++) {
    const key = ethers.keccak256(coder.encode(['address', 'uint256'], [addr, slot]));
    await provider.send('anvil_setStorageAt', [cfg.usdc, key, ethers.zeroPadValue(ethers.toBeHex(amount), 32)]);
    const [bal] = F.usdcIface.decodeFunctionResult('balanceOf', await provider.call({ to: cfg.usdc, data: F.usdcIface.encodeFunctionData('balanceOf', [addr]) }));
    if (bal === amount) return slot;
    await provider.send('anvil_setStorageAt', [cfg.usdc, key, ethers.ZeroHash]);
  }
  throw new Error('USDC balance slot not found');
}

test('fork: open signature is accepted by the real contracts; balance; preview; withdraw', opts, async () => {
  const user = ethers.Wallet.createRandom().connect(provider);
  const helperW = ethers.Wallet.createRandom().connect(provider);
  await provider.send('anvil_setBalance', [helperW.address, ethers.toQuantity(ethers.parseEther('60'))]);
  const slot = await giveUsdc(user.address, F.parseUsdc('10'));
  assert.equal(await provider.getBalance(user.address), 0n, 'user holds no PROS');

  // Open: user signs, a helper submits, 0.05 USDC fee, 1 wei activates the user.
  const open = await F.signOpen(user, { amount: F.parseUsdc('5'), helperFee: F.parseUsdc('0.05') }, cfg);
  const feeBefore = await usdcOf(helperW.address);
  const sub = await F.submitOpen(helperW, open, cfg);
  assert.equal(sub.forwardedWei, 1n);
  assert.equal((await sub.wait()).status, 1);
  const bal = await F.balance(provider, user.address, cfg);
  assert.equal(bal.credit, F.parseUsdc('4.95'));
  assert.equal(await usdcOf(helperW.address) - feeBefore, F.parseUsdc('0.05'));
  assert.equal(await provider.getBalance(user.address), 1n, 'activated with 1 wei');
  assert.equal(await usdcOf(user.address), F.parseUsdc('5'));

  // The same signature cannot be replayed.
  await assert.rejects(F.submitOpen(helperW, open, cfg).then((s) => s.wait()));

  // A wrong helper fee is rejected: the fee is committed in the signed nonce.
  const o2 = await F.signOpen(user, { amount: F.parseUsdc('1'), helperFee: 0n }, cfg);
  await assert.rejects(F.submitOpen(helperW, { ...o2, helperFee: F.parseUsdc('0.5') }, cfg).then((s) => s.wait()));

  // Preview on the fork: it must agree with the real vault, funded or not.
  const data = F.fleetIface.encodeFunctionData('withdraw', [F.MAX_UINT256]);
  const prep = await F.prepare(provider, cfg, { from: user.address, to: cfg.fleet, data }, { gasLimit: 120000n });
  let pv = await F.preview(provider, prep);
  const locked = pv.facts.vaultPros;
  const vaultReason = locked === 0n ? ['VAULT_EMPTY'] : locked < pv.facts.maxGasPriceWei * F.WATER_LEVEL_GAS ? ['VAULT_BELOW_MINIMUM'] : [];
  assert.deepEqual(pv.reasons.map((r) => r.code), vaultReason);
  // Fund the vault on the fork only, then willPay (real code, exact context) returns true.
  const reg = new ethers.Contract(cfg.registry, ['function lockFor(address) payable'], helperW);
  await (await reg.lockFor(cfg.fleet, { value: ethers.parseEther('50') })).wait();
  pv = await F.preview(provider, prep);
  assert.equal(pv.ok, true, JSON.stringify(pv.reasons.concat(pv.unknown)));
  assert.equal(pv.facts.willPay, true);

  // Withdraw as a plain transaction (anvil cannot run 0x53), so the user needs a little PROS for gas on the fork.
  await provider.send('anvil_setBalance', [user.address, ethers.toQuantity(ethers.parseEther('0.01'))]);
  const w = await F.withdraw(provider, user, { sponsored: false, cfg });
  assert.equal((await w.wait()).status, 1);
  assert.equal((await F.balance(provider, user.address, cfg)).credit, 0n);
  assert.equal(await usdcOf(user.address), F.parseUsdc('9.95'));
});

async function usdcOf(a) {
  return F.usdcIface.decodeFunctionResult('balanceOf', await provider.call({ to: cfg.usdc, data: F.usdcIface.encodeFunctionData('balanceOf', [a]) }))[0];
}
