// SPDX-License-Identifier: Apache-2.0
// Rechecks Fleet's evidence against Pharos Atlantic. Read-only: needs no key, sends nothing.
//   1. Every 0x53 transaction in evidence/: who paid, what was charged, from receipts and balances at the block before and after.
//   2. Fleet's approve/decline limits, asked of the live contract at a fixed block, so the answers do not drift.
// usage: node scripts/verify-evidence.mjs [--md]     exits 1 if anything differs
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import * as F from '../src/fleet.js';

const cfg = F.ATLANTIC;
const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true, batchMaxCount: 1 });
const md = process.argv.includes('--md');
const read = (n) => JSON.parse(readFileSync(new URL(`../../evidence/${n}`, import.meta.url), 'utf8'));
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
let bad = 0;
const check = (ok, text) => { if (!ok) bad++; console.log(`${ok ? 'ok   ' : 'FAIL '} ${text}`); };
const acct = async (who, block) => F.fleetIface.decodeFunctionResult('accounts', await provider.call({ to: cfg.fleet, data: F.fleetIface.encodeFunctionData('accounts', [who]), blockTag: block }));

const vaultAt = async (block) => F.registryIface.decodeFunctionResult('lockedBalanceOf', await provider.call({ to: cfg.registry, data: F.registryIface.encodeFunctionData('lockedBalanceOf', [cfg.fleet]), blockTag: block }))[0];

// What each sponsored transaction must show. Anything else in the files is a deposit, transfer or refill.
const rows = [];
for (const { name, hash } of [...read('live-fleet.json').steps, ...read('live-site.json').steps, ...read('outside-use.json').steps]) {
  const tx = await provider.send('eth_getTransactionByHash', [hash]);
  if (tx?.type !== '0x53') { if (!tx) check(false, `${name}: not found`); continue; }
  const rc = await provider.send('eth_getTransactionReceipt', [hash]);
  const n = Number(rc.blockNumber);
  const [p0, p1, a0, a1] = [await provider.getBalance(tx.from, n - 1), await provider.getBalance(tx.from, n), await acct(tx.from, n - 1), await acct(tx.from, n)];
  const charged = rc.logs.filter((l) => same(l.address, cfg.fleet)).map((l) => F.fleetIface.parseLog(l)).filter((l) => l?.name === 'Charged').reduce((s, l) => s + l.args[1], 0n);
  const fee = BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice); const senderPaid = p0 - p1; const status = Number(rc.status);
  const vaultPaid = await vaultAt(n - 1) - await vaultAt(n);
  const declined = /declines/.test(name); const fails = declined || /that fails/.test(name);
  check(same(tx.payer, cfg.fleet) && status === (fails ? 0 : 1)
    && (declined ? charged === 0n && senderPaid === fee && a1[1] === a0[1] : charged > 0n && senderPaid === 0n && a1[1] - a0[1] === charged)
    && vaultPaid === (declined ? 0n : fee),
  `${name}: ${status ? 'success' : 'reverted'}, block ${n}, fee ${ethers.formatEther(fee)} PROS, sender paid ${ethers.formatEther(senderPaid)}, vault paid ${ethers.formatEther(vaultPaid)}, Fleet charged ${F.formatUsdc(charged)} USDC`);
  rows.push(`| ${name} | \`0x53\` | ${n} | ${status} | \`${tx.from.slice(0, 10)}...\` | ${ethers.formatEther(fee)} PROS | ${declined ? 'Sender' : 'Fleet vault'} | ${F.formatUsdc(charged)} | [\`${hash.slice(0, 12)}...\`](https://atlantic.pharosscan.xyz/tx/${hash}) |`);
}

// The limits, one unit either side, at the block of Account B's control transaction.
const BLOCK = 34682719;
const B = '0xCbeF43F001Ebbae1C4850DFAfD7c5A8a20F4992f'; const C = '0x80e84e4013318Cf9150fe29354532E52563a558F';
const APP = '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983'; const GAS = 64_827n; const PRICE = 10n ** 9n;
const data = new ethers.Interface(['function run(uint256)']).encodeFunctionData('run', [1n]);
const quote = async (gas) => F.fleetIface.decodeFunctionResult('quote', await provider.call({ to: cfg.fleet, data: F.fleetIface.encodeFunctionData('quote', [gas, PRICE]), blockTag: BLOCK }))[0];
const ask = async ({ from, sender = from, gas = GAS, max, block = BLOCK }) => {
  const ctx = [cfg.chainId, sender, 0n, gas, PRICE, 0n, [[APP, 0n, data]], ethers.AbiCoder.defaultAbiCoder().encode(['uint256'], [max])];
  return F.fleetIface.decodeFunctionResult('willPay', await provider.call({ from, to: cfg.fleet, data: F.fleetIface.encodeFunctionData('willPay', [ctx]), blockTag: block }))[0];
};
const q = await quote(GAS); const [credit] = await acct(B, BLOCK);
let lo = 0n; let hi = 2n ** 40n; // largest gas limit B's credit covers
while (hi - lo > 1n) { const m = (lo + hi) / 2n; if (await quote(m) <= credit) lo = m; else hi = m; }
for (const [name, input, want] of [
  [`signed maximum equals the charge (${q} units)`, { from: B, max: q }, true],
  [`signed maximum is 1 unit (0.000001 USDC) lower`, { from: B, max: q - 1n }, false],
  [`charge equals all of B's credit (${credit} units, gas limit ${lo})`, { from: B, gas: lo, max: ethers.MaxUint256 }, true],
  [`1 more gas, so the charge is above B's credit`, { from: B, gas: lo + 1n, max: ethers.MaxUint256 }, false],
  ['same call from C, which has no credit', { from: C, max: q }, false],
  ['C asks, claiming to be B', { from: C, sender: B, max: q }, false],
  // The declined transaction itself, with its own inputs, on the state it ran on.
  [`Boundary 1: A's declined transaction, signed maximum 73 units, no credit`, { from: '0xBC1F72c76e8cE8E6cDA373d407324217ddBf980D', gas: 100_000n, max: 73n, block: 34683281 }, false],
]) { const got = await ask(input); check(got === want, `willPay at block ${input.block ?? BLOCK}: ${name} -> ${got}`); }

if (md) console.log(`\n${rows.join('\n')}`);
console.log(bad ? `\n${bad} check(s) FAILED` : `\nAll checks passed: ${rows.length} transactions and 7 limits.`);
process.exit(bad ? 1 : 0);
