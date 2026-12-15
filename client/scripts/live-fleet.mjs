// SPDX-License-Identifier: Apache-2.0
// The whole Fleet journey on Pharos Atlantic, recorded step by step. Stops at the first surprise.
//   user   a fresh wallet (TEST_USER_PRIVATE_KEY) that holds USDC and only the 1 wei that activates it
//   B      the challenge's control wallet (PRIVATE_KEY_B): one control transaction
//   A      the team's experiment wallet (PRIVATE_KEY_A), which also acts as the refiller
// usage: node --env-file=../.env scripts/live-fleet.mjs user|a|close|b|decline --yes
import { ethers } from 'ethers';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import * as F from '../src/fleet.js';
import { signSponsoredTransaction } from '../src/sponsored_tx.js';

const APP = '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983';
const HELPER_URL = 'https://fleet-pharos.vercel.app/api/open';
const OUT = new URL('../../evidence/live-fleet.json', import.meta.url);
const cfg = F.ATLANTIC;
const provider = new ethers.JsonRpcProvider(cfg.rpc, cfg.chainId, { staticNetwork: true, batchMaxCount: 1 });
const A = new ethers.Wallet(process.env.PRIVATE_KEY_A, provider);
const U = new ethers.Wallet(process.env.TEST_USER_PRIVATE_KEY, provider);
const usdc = new ethers.Contract(cfg.usdc, ['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)'], provider);
const registry = new ethers.Contract(cfg.registry, ['function lockedBalanceOf(address) view returns (uint256)'], provider);
const app = new ethers.Interface(['function run(uint256)']);
const big = (_, v) => (typeof v === 'bigint' ? v.toString() : v);
const log = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { chainId: cfg.chainId, fleet: cfg.fleet, testUser: U.address, walletA: A.address, steps: [] };
const must = (ok, why) => { if (!ok) throw new Error(`STOP: ${why}`); };

async function state(who, block = 'latest') {
  const t = { blockTag: block };
  const [pros, usdcHeld, locked, acct] = await Promise.all([
    provider.getBalance(who, block), usdc.balanceOf(who, t), registry.lockedBalanceOf(cfg.fleet, t),
    provider.call({ to: cfg.fleet, data: F.fleetIface.encodeFunctionData('accounts', [who]), blockTag: block }),
  ]);
  const [credit, spent] = F.fleetIface.decodeFunctionResult('accounts', acct);
  return { pros, usdc: usdcHeld, credit, spent, vault: locked };
}
/** Reads the state just before and at the block of a transaction, so the record is tied to block heights. */
async function record(name, who, hash, extra = {}) {
  let rc = null;
  for (let i = 0; i < 45 && !rc; i++) { rc = await provider.send('eth_getTransactionReceipt', [hash]); if (!rc) await new Promise((s) => setTimeout(s, 2000)); }
  must(rc, `${name}: no receipt yet for ${hash}. Not resent.`);
  const n = Number(rc.blockNumber);
  const [before, after] = [await state(who, n - 1), await state(who, n)];
  const step = { name, hash, block: n, type: rc.type, status: Number(rc.status), gasUsed: BigInt(rc.gasUsed), effectiveGasPrice: BigInt(rc.effectiveGasPrice ?? 0), who, before, after, ...extra };
  log.steps.push(JSON.parse(JSON.stringify(step, big)));
  writeFileSync(OUT, `${JSON.stringify(log, big, 2)}\n`);
  console.log(`${name}: status ${step.status} block ${n} ${hash}\n   PROS paid by sender ${before.pros - after.pros} wei, vault ${ethers.formatEther(after.vault - before.vault)} PROS, credit ${F.formatUsdc(before.credit)} -> ${F.formatUsdc(after.credit)}, gas ${step.gasUsed}`);
  return step;
}
async function sponsored(name, wallet, call, opts) {
  const prep = await F.prepare(provider, cfg, { from: wallet.address, ...call }, opts);
  const r = await F.send(provider, wallet, prep);
  must(r.hash, `${name}: not sent`);
  const step = await record(name, wallet.address, r.hash, { result: r.status, quoted: prep.charge, signedMax: prep.maxCharge, charged: r.usdcCharged, gasLimit: prep.gasLimit });
  return { r, step, prep };
}
const transfer = (to, n) => ({ to: cfg.usdc, data: usdc.interface.encodeFunctionData('transfer', [to, n]) });
const run = (n) => ({ to: APP, data: app.encodeFunctionData('run', [n]) });
const checkPaidByFleet = ({ r, prep }, want) => {
  must(r.status === want, `expected ${want}, got ${r.status}`);
  must(r.senderProsPaid === 0n, `the sender paid ${r.senderProsPaid} wei of PROS`);
  must(r.usdcCharged === prep.charge, `charged ${r.usdcCharged}, quoted ${prep.charge}`);
};

const phase = process.argv[2];
must(process.argv.includes('--yes') && ['user', 'a', 'close', 'b', 'decline'].includes(phase), 'usage: live-fleet.mjs user|a|close|b|decline --yes');

if (phase === 'user') {
  const s = await state(U.address);
  must(s.pros === 0n && await provider.getTransactionCount(U.address) === 0, 'the test user is not fresh');
  if (s.usdc === 0n) await record('A gives the test user 5 USDC', U.address, (await usdc.connect(A).transfer(U.address, 5_000_000n)).hash);
  const open = await F.signOpen(U, { amount: 4_000_000n, helperFee: 10_000n });
  const res = await fetch(HELPER_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(open, big) });
  const j = await res.json(); must(j.ok && j.hash, `helper said ${res.status} ${j.code}`);
  const o = await record('Website helper submits the user\'s signed deposit', U.address, j.hash);
  must(o.status === 1 && o.after.credit === 3_990_000n, 'deposit not credited');
  checkPaidByFleet(await sponsored('User sends 0.5 USDC, fee paid by Fleet', U, transfer(A.address, 500_000n)), 'SUCCESS');
  checkPaidByFleet(await sponsored('User calls an app that fails, fee paid by Fleet', U, run(0n), { gasLimit: 100_000n }), 'TARGET_REVERTED');
}
if (phase === 'a') {
  const open = await F.signOpen(A, { amount: 2_000_000n });
  await record('A loads 2 USDC', A.address, (await F.submitOpen(A, open)).hash);
  checkPaidByFleet(await sponsored('A calls an app, fee paid by Fleet', A, run(1n)), 'SUCCESS');
  checkPaidByFleet(await sponsored('A calls an app that fails, fee paid by Fleet', A, run(0n), { gasLimit: 100_000n }), 'TARGET_REVERTED');
}
if (phase === 'close') {
  const owed = (await state(U.address)).spent + (await state(A.address)).spent;
  const price = F.fleetIface.decodeFunctionResult('price', await provider.call({ to: cfg.fleet, data: F.fleetIface.encodeFunctionData('price') }))[0];
  const valueWei = (owed * 10n ** 22n) / (price * 10500n);
  must(owed > 0n && valueWei < 2n * 10n ** 15n, `unexpected refill of ${valueWei} wei for ${owed} USDC units`);
  const rf = await record('A refills the vault for the collected USDC', A.address, (await F.refill(A, { users: [U.address, A.address], valueWei })).hash, { prosSold: valueWei, usdcCollected: owed });
  must(rf.status === 1, 'refill failed');
  for (const [n, w] of [['User', U], ['A', A]]) {
    checkPaidByFleet(await sponsored(`${n} withdraws all credit, fee paid by Fleet`, w, { to: cfg.fleet, data: F.fleetIface.encodeFunctionData('withdraw', [F.MAX_UINT256]) }), 'SUCCESS');
  }
}
if (phase === 'b') {
  const B = new ethers.Wallet(process.env.PRIVATE_KEY_B, provider);
  log.walletB = B.address;
  const s = await state(B.address);
  // B's only earlier transaction is a zero-value self-transfer from wallet setup, 0xf38038ee..., block 34554239.
  must(await provider.getTransactionCount(B.address, 'pending') === 1, 'B has already sent its control transaction');
  if (s.credit === 0n) {
    if (s.usdc === 0n) await record('A gives B 1 USDC', B.address, (await usdc.connect(A).transfer(B.address, 1_000_000n)).hash);
    const open = await F.signOpen(B, { amount: 1_000_000n, helperFee: 10_000n });
    const res = await fetch(HELPER_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(open, big) });
    const j = await res.json(); must(j.ok && j.hash, `helper said ${res.status} ${j.code}`);
    const o = await record('Website helper submits B\'s signed deposit', B.address, j.hash);
    must(o.status === 1 && o.after.credit === 990_000n, 'deposit not credited');
  }
  checkPaidByFleet(await sponsored('Control: B calls an app, fee paid by Fleet', B, run(1n)), 'SUCCESS');
  must(await provider.getTransactionCount(B.address) === 2, 'B should have sent exactly one control transaction');
}
if (phase === 'decline') {
  // A has no credit. The client would refuse to send this, so the envelope is signed directly.
  const call = run(1n);
  const prep = await F.prepare(provider, cfg, { from: A.address, ...call }, { gasLimit: 100_000n });
  const pv = await F.preview(provider, prep);
  must(pv.reasons.map((r) => r.code).join() === 'NOT_ENOUGH_CREDIT' && pv.facts.willPay === false, 'the preview should say only NOT_ENOUGH_CREDIT');
  const signed = signSponsoredTransaction(new ethers.Wallet(process.env.PRIVATE_KEY_A), {
    chainId: cfg.chainId, nonce: await provider.getTransactionCount(A.address, 'pending'), maxPriorityFeePerGas: 0n, maxFeePerGas: prep.maxFeePerGas,
    gasLimit: prep.gasLimit, to: call.to, value: 0n, data: call.data, payer: cfg.fleet, payerData: prep.payerData,
  });
  const hash = await provider.send('eth_sendRawTransaction', [signed.raw]);
  const d = await record('Boundary: A has no credit, Fleet declines', A.address, hash, { previewReason: pv.reasons[0].message, quoted: prep.charge, signedMax: prep.maxCharge, gasLimit: prep.gasLimit });
  must(d.before.vault === d.after.vault && d.after.spent === d.before.spent, 'Fleet paid or charged for a declined transaction');
}
console.log('phase done:', phase);
