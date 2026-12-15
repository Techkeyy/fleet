#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Fleet CLI. Node-only code lives here. Keys come only from an environment variable whose NAME is given by --key-env.
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { ethers } from 'ethers';
import * as F from '../src/fleet.js';

const USAGE = `fleet <command> [options]
Commands:
  balance <address>            credit and spent at Fleet
  quote --gas N [--max-fee-gwei 1]
  open --key-env VAR --amount USDC [--helper-fee USDC] [--submit-key-env VAR2] [--print-only] [--yes]
  send --key-env VAR --to ADDR [--data 0x..] [--value-pros N] [--gas-limit N] [--max-fee-gwei 1] [--yes]
  withdraw --key-env VAR [--amount USDC|all] [--no-sponsor] [--yes]
  refill --key-env VAR --value-pros N [--users A,B] [--min-out USDC] [--yes]
  doctor                       read-only health check
Common: --rpc URL --fleet ADDR (defaults: Pharos Atlantic). Keys: pass the NAME of an env var, never the key.
Anything that sends a transaction needs --yes; without it the command only shows what would happen.`;

function die(msg) { console.error(msg); process.exit(1); }
for (const k of ['key', 'private-key', 'pk']) if (process.argv.some((a) => a === `--${k}` || a.startsWith(`--${k}=`))) die('Keys are never accepted as arguments. Use --key-env NAME.');

let parsed;
try { parsed = parseArgs({
  allowPositionals: true,
  options: {
    'key-env': { type: 'string' }, 'submit-key-env': { type: 'string' },
    rpc: { type: 'string' }, fleet: { type: 'string' }, amount: { type: 'string' }, 'helper-fee': { type: 'string' },
    gas: { type: 'string' }, 'gas-limit': { type: 'string' }, 'max-fee-gwei': { type: 'string' },
    to: { type: 'string' }, data: { type: 'string' }, 'value-pros': { type: 'string' },
    users: { type: 'string' }, 'min-out': { type: 'string' }, timeout: { type: 'string' },
    yes: { type: 'boolean' }, 'no-sponsor': { type: 'boolean' }, 'print-only': { type: 'boolean' }, json: { type: 'boolean' },
    help: { type: 'boolean' },
  },
}); } catch (e) { die(`Error: ${e.message.split('\n')[0]}\nRun fleet --help to see the options.`); }
const { values: v, positionals } = parsed;
const cmd = positionals[0];
if (!cmd || v.help) { console.log(USAGE); process.exit(v.help ? 0 : 1); }

const cfg = { ...F.ATLANTIC, ...(v.fleet ? { fleet: ethers.getAddress(v.fleet) } : {}) };
const rpc = v.rpc ?? F.ATLANTIC.rpc;
const provider = new ethers.JsonRpcProvider(rpc, cfg.chainId, { staticNetwork: true, batchMaxCount: 1 });

function wallet(envName) {
  if (!envName) die('--key-env NAME is required (name of an environment variable holding the key).');
  const raw = process.env[envName];
  if (!raw) die(`Environment variable ${envName} is not set.`);
  try { return new ethers.Wallet(raw.startsWith('0x') ? raw : `0x${raw}`, provider); } catch { die(`Environment variable ${envName} does not hold a valid private key.`); }
}
const usdc = (name, s) => { if (!/^\d+(\.\d{1,6})?$/.test(s)) die(`--${name} must be a USDC amount such as 0.25, with at most 6 decimals.`); return F.parseUsdc(s); };
const whole = (name, s) => { if (!/^[1-9]\d*$/.test(s)) die(`--${name} must be a whole number above 0.`); return BigInt(s); };
const gwei = (s) => ethers.parseUnits(s ?? '1', 'gwei');
const J = (o) => JSON.stringify(o, (_, x) => (typeof x === 'bigint' ? x.toString() : x), 2);
const needYes = (what) => { if (!v.yes) { console.log(`\nDry run. ${what}\nAdd --yes to do it.`); process.exit(0); } };
const showPreview = (pv) => {
  console.log(pv.ok ? 'preview: would be sponsored (willPay returned true on current state)' : 'preview: NOT OK');
  for (const r of [...pv.reasons, ...pv.unknown]) console.log(`  - ${r.code}: ${r.message}`);
};

async function main() {
  switch (cmd) {
    case 'balance': {
      const a = positionals[1]; if (!a) die('balance <address>');
      const b = await F.balance(provider, ethers.getAddress(a), cfg);
      console.log(`credit ${F.formatUsdc(b.credit)} USDC, spent ${F.formatUsdc(b.spent)} USDC`);
      return;
    }
    case 'quote': {
      if (!v.gas) die('--gas N required');
      const q = await F.quote(provider, whole('gas', v.gas), gwei(v['max-fee-gwei']), cfg);
      console.log(`${F.formatUsdc(q)} USDC for gasLimit ${v.gas} at ${v['max-fee-gwei'] ?? '1'} gwei`);
      return;
    }
    case 'doctor': {
      const rows = await F.doctor(provider, cfg);
      for (const r of rows) console.log(`${r.status.toUpperCase().padEnd(7)} ${r.name.padEnd(13)} ${r.detail}`);
      process.exitCode = rows.at(-1).status === 'ok' ? 0 : 2;
      return;
    }
    case 'open': {
      const user = wallet(v['key-env']);
      if (!v.amount) die('--amount USDC required');
      const amount = usdc('amount', v.amount), helperFee = usdc('helper-fee', v['helper-fee'] ?? '0');
      if (helperFee > amount) die('--helper-fee cannot be more than --amount.');
      const helper = v['print-only'] ? null : wallet(v['submit-key-env'] ?? v['key-env']);
      console.log(`Open: ${user.address} deposits ${F.formatUsdc(amount)} USDC (helper fee ${F.formatUsdc(helperFee)}, credited ${F.formatUsdc(amount - helperFee)}), valid 1 hour.`);
      if (helper) console.log(`Submitted by ${helper.address}, which pays gas in PROS${helperFee > 0n ? ' and receives the fee' : ''}.`);
      needYes('No signature made, nothing sent.');
      const open = await F.signOpen(user, { amount, helperFee }, cfg);
      if (v['print-only']) { console.log(J(open)); return; }
      const res = await F.submitOpen(helper, open, cfg);
      console.log(`submitted ${res.hash} (forwarded ${res.forwardedWei} wei)`);
      const rc = await res.wait();
      console.log(`status ${rc.status === 1 ? 'SUCCESS' : 'REVERTED'}`);
      return;
    }
    case 'send': {
      const w = wallet(v['key-env']);
      if (!v.to) die('--to required');
      const prep = await F.prepare(provider, cfg, { from: w.address, to: ethers.getAddress(v.to), data: v.data ?? '0x', value: ethers.parseEther(v['value-pros'] ?? '0') },
        { maxFeePerGas: gwei(v['max-fee-gwei']), ...(v['gas-limit'] ? { gasLimit: whole('gas-limit', v['gas-limit']) } : {}) });
      console.log(`gasLimit ${prep.gasLimit}, maxFeePerGas ${prep.maxFeePerGas} wei, charge ${F.formatUsdc(prep.charge)} USDC, signed maximum ${F.formatUsdc(prep.maxCharge)} USDC`);
      showPreview(await F.preview(provider, prep));
      needYes('Nothing signed or sent.');
      console.log(J(await F.send(provider, w, prep, { timeoutMs: Number(v.timeout ?? 120) * 1000 })));
      return;
    }
    case 'withdraw': {
      const w = wallet(v['key-env']);
      const amount = !v.amount || v.amount === 'all' ? F.MAX_UINT256 : usdc('amount', v.amount);
      const sponsored = !v['no-sponsor'];
      console.log(`Withdraw ${amount === F.MAX_UINT256 ? 'all credit' : F.formatUsdc(amount) + ' USDC'} for ${w.address}, ${sponsored ? 'sponsored by Fleet (needs a funded vault)' : 'as a normal transaction paid in PROS'}.`);
      if (sponsored) {
        const prep = await F.prepare(provider, cfg, { from: w.address, to: cfg.fleet, data: F.fleetIface.encodeFunctionData('withdraw', [amount]) });
        console.log(`charge ${F.formatUsdc(prep.charge)} USDC`);
        showPreview(await F.preview(provider, prep));
      }
      needYes('Nothing signed or sent.');
      const r = await F.withdraw(provider, w, { amount, sponsored, cfg, timeoutMs: Number(v.timeout ?? 120) * 1000 });
      console.log(J(r.wait ? { hash: r.hash } : r));
      if (r.wait) console.log(`status ${(await r.wait()).status === 1 ? 'SUCCESS' : 'REVERTED'}`);
      return;
    }
    case 'refill': {
      const w = wallet(v['key-env']);
      if (!v['value-pros']) die('--value-pros N required');
      const valueWei = ethers.parseEther(v['value-pros']);
      const users = v.users ? v.users.split(',').map((a) => ethers.getAddress(a.trim())) : [];
      const minUsdcOut = usdc('min-out', v['min-out'] ?? '0');
      console.log(`Refill: ${w.address} sends ${v['value-pros']} PROS into Fleet's vault, collects from ${users.length} users, receives USDC at the contract price + 5% (min ${F.formatUsdc(minUsdcOut)}).`);
      needYes('Nothing sent.');
      const r = await F.refill(w, { users, valueWei, minUsdcOut, cfg });
      console.log(`submitted ${r.hash}`);
      console.log(`status ${(await r.wait()).status === 1 ? 'SUCCESS' : 'REVERTED'}`);
      return;
    }
    default: die(`Unknown command ${cmd}\n${USAGE}`);
  }
}
main().catch((e) => { console.error(e.name === 'FleetRefused' ? e.message : `Error: ${e.shortMessage ?? e.message}`); process.exit(1); }).finally(() => provider.destroy());
