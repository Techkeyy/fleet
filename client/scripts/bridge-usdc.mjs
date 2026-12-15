// SPDX-License-Identifier: Apache-2.0
// Move test USDC from Arc Testnet to Pharos Atlantic with Circle's CCTP v2, for when the Pharos faucet is down.
// Arc charges gas in USDC, so the sender needs nothing else there. It needs a little PROS on Atlantic for the mint.
// usage: node scripts/bridge-usdc.mjs --key-env PRIVATE_KEY_A --amount 15 [--to 0x..] [--resume 0xBurnHash] [--yes]
import { ethers } from 'ethers';

const ARC = { rpc: 'https://rpc.testnet.arc.io', id: 5042002, domain: 26, usdc: '0x3600000000000000000000000000000000000000' };
const PHAROS = { rpc: 'https://atlantic.dplabs-internal.com', id: 688689, domain: 31, usdc: '0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B' };
const MESSENGER = '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA';
const TRANSMITTER = '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275';
const IRIS = 'https://iris-api-sandbox.circle.com';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1]; };
const fail = (m) => { console.error(m); process.exit(1); };
const raw = process.env[arg('key-env') ?? ''];
if (!raw) fail('Set --key-env to the name of an environment variable that holds the key.');
let key = raw.trim(); if (!key.startsWith('0x')) key = `0x${key}`;
if (!ethers.isHexString(key, 32)) fail('That variable does not hold a valid key.');

const net = (n) => new ethers.JsonRpcProvider(n.rpc, n.id, { staticNetwork: true, batchMaxCount: 1 });
const arc = new ethers.Wallet(key, net(ARC)); const pharos = new ethers.Wallet(key, net(PHAROS));
const erc = ['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)'];
const usdcArc = new ethers.Contract(ARC.usdc, erc, arc); const usdcPharos = new ethers.Contract(PHAROS.usdc, erc, pharos);
const messenger = new ethers.Contract(MESSENGER, ['function depositForBurn(uint256 amount,uint32 destinationDomain,bytes32 mintRecipient,address burnToken,bytes32 destinationCaller,uint256 maxFee,uint32 minFinalityThreshold)'], arc);
const transmitter = new ethers.Contract(TRANSMITTER, ['function receiveMessage(bytes message,bytes attestation) returns (bool)'], pharos);
const f = (n) => ethers.formatUnits(n, 6);

const to = ethers.getAddress(arg('to') ?? arc.address);
console.log(`from ${arc.address} on Arc, to ${to} on Pharos Atlantic`);
console.log(`Arc USDC ${f(await usdcArc.balanceOf(arc.address))}, Pharos USDC ${f(await usdcPharos.balanceOf(to))}, PROS ${ethers.formatEther(await pharos.provider.getBalance(pharos.address))}`);

let burn = arg('resume');
if (!burn) {
  const amount = ethers.parseUnits(arg('amount') ?? fail('Set --amount in USDC.'), 6);
  if (await usdcArc.balanceOf(arc.address) <= amount) fail(`Not enough USDC on Arc for ${f(amount)} plus gas.`);
  if (!process.argv.includes('--yes')) { console.log(`Dry run: would burn ${f(amount)} USDC on Arc and mint it on Pharos. Add --yes to do it.`); process.exit(); }
  if (await usdcArc.allowance(arc.address, MESSENGER) < amount) { const t = await usdcArc.approve(MESSENGER, amount); console.log('approve', t.hash); await t.wait(); }
  const t = await messenger.depositForBurn(amount, PHAROS.domain, ethers.zeroPadValue(to, 32), ARC.usdc, ethers.ZeroHash, 0n, 2000);
  burn = t.hash; console.log('burn', burn, '(if this stops, rerun with --resume and this hash)'); await t.wait();
} else if (!process.argv.includes('--yes')) { console.log('Dry run: add --yes to finish this transfer.'); process.exit(); }

let msg;
for (let i = 0; i < 100 && !msg; i++) {
  const r = await fetch(`${IRIS}/v2/messages/${ARC.domain}?transactionHash=${burn}`).catch(() => null);
  const m = r?.ok ? (await r.json()).messages?.[0] : null;
  if (m?.status === 'complete') msg = m; else await new Promise((s) => setTimeout(s, 5000));
}
if (!msg) fail(`Circle has not attested the burn yet. Rerun later with --resume ${burn}`);
const mint = await transmitter.receiveMessage(msg.message, msg.attestation);
console.log('mint', mint.hash); const rc = await mint.wait();
console.log(`mint status ${rc.status}, block ${rc.blockNumber}. Pharos USDC ${f(await usdcPharos.balanceOf(to))}`);
