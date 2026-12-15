// SPDX-License-Identifier: Apache-2.0
// Live check of the 0x53 envelope on Atlantic, using Pharos's own ChallengeSponsor and ReferenceApp.
// Wallet A sends run(1), which succeeds, then run(0), which reverts. Records who paid and the sponsor budget.
// Usage: node scripts/live-envelope.mjs --yes   (reads PRIVATE_KEY_A from the environment)
import { ethers } from 'ethers';
import { writeFileSync, mkdirSync } from 'node:fs';
import { ATLANTIC, GWEI } from '../src/fleet.js';
import { signSponsoredTransaction } from '../src/sponsored_tx.js';

const SPONSOR = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
const APP = '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983';
const provider = new ethers.JsonRpcProvider(ATLANTIC.rpc, ATLANTIC.chainId, { staticNetwork: true });
if (!process.env.PRIVATE_KEY_A) { console.error('Set PRIVATE_KEY_A in the environment.'); process.exit(1); }
const wallet = new ethers.Wallet(process.env.PRIVATE_KEY_A);
const sponsor = new ethers.Contract(SPONSOR, ['function remainingBudgetWei(address) view returns (uint256)'], provider);
const app = new ethers.Interface(['function run(uint256)']);
const state = async () => {
  const [pros, budget] = await Promise.all([provider.getBalance(wallet.address), sponsor.remainingBudgetWei(wallet.address)]);
  return { pros, budget };
};

const results = [];
for (const [name, input, gasLimit] of [['target succeeds', 1n, 100_000n], ['target reverts', 0n, 100_000n]]) {
  const before = await state();
  const signed = signSponsoredTransaction(wallet, {
    chainId: ATLANTIC.chainId, nonce: await provider.getTransactionCount(wallet.address, 'pending'),
    maxPriorityFeePerGas: 0n, maxFeePerGas: GWEI, gasLimit, to: APP, value: 0n,
    data: app.encodeFunctionData('run', [input]), payer: SPONSOR, payerData: '0x',
  });
  if (!process.argv.includes('--yes')) { console.log(`dry run: ${name}, ${signed.hash}`); continue; }
  const hash = await provider.send('eth_sendRawTransaction', [signed.raw]);
  const rc = await provider.waitForTransaction(hash, 1, 90_000).catch(() => null)
    ?? null;
  if (!rc) { console.log(`PENDING ${hash}, stopping`); break; }
  const raw = await provider.send('eth_getTransactionReceipt', [hash]);
  const after = await state();
  results.push({
    name, hash, hashMatchesOurs: hash === signed.hash, block: Number(raw.blockNumber), status: Number(raw.status), type: raw.type,
    gasUsed: BigInt(raw.gasUsed).toString(), effectiveGasPrice: BigInt(raw.effectiveGasPrice ?? 0).toString(), sponsorLogs: raw.logs.length,
    senderProsPaidWei: (before.pros - after.pros).toString(),
    budgetBeforeWei: before.budget.toString(), budgetAfterWei: after.budget.toString(), budgetSpentWei: (before.budget - after.budget).toString(),
  });
}
if (results.length) {
  const out = { chainId: ATLANTIC.chainId, sender: wallet.address, sponsor: SPONSOR, target: APP, results };
  mkdirSync(new URL('../../evidence/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../../evidence/live-envelope.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
  console.log(JSON.stringify(results, null, 2));
}
