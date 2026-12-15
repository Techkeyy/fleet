// SPDX-License-Identifier: Apache-2.0
// Gives a brand-new account 0.25 test USDC, so people can try Fleet when the public faucet is down.
// Limits: a fixed amount, only for an address with no history, and never more than the helper wallet holds.
// New addresses are free to make, so this slows abuse down but cannot stop it. Keep only test money here.
import { ethers } from 'ethers';
import { ATLANTIC, fleetIface } from '../../client/src/fleet.js';
import { defaultDeps, MIN_HELPER_BALANCE, serve } from './open.js';

export const GRANT = 250_000n; // 0.25 USDC
const usdc = new ethers.Interface(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
const inFlight = new Set();

const held = async (p, who) => usdc.decodeFunctionResult('balanceOf', await p.call({ to: ATLANTIC.usdc, data: usdc.encodeFunctionData('balanceOf', [who]) }))[0];
const reply = (status, code, message) => ({ status, body: { ok: false, code, message } });

async function stock(wallet) {
  const [u, pros] = await Promise.all([held(wallet.provider, wallet.address), wallet.provider.getBalance(wallet.address)]);
  return pros < MIN_HELPER_BALANCE ? 0n : u / GRANT;
}

/** { method, body } in, { status, body } out. */
export async function handleStarter({ method, body } = {}, deps = defaultDeps()) {
  const { wallet } = deps;
  if (method === 'GET') {
    let left = 0n;
    try { if (wallet) left = await stock(wallet); } catch { /* reported as unavailable */ }
    return { status: 200, body: { available: left > 0n, left: Number(left), amount: GRANT.toString(), helper: wallet?.address ?? null } };
  }
  if (method !== 'POST') return reply(405, 'bad_method', 'Use GET or POST.');
  if (!wallet) return reply(503, 'helper_offline', 'The helper is offline right now.');
  if (typeof body?.user !== 'string' || !ethers.isAddress(body.user)) return reply(400, 'bad_request', 'user must be an address.');
  const user = ethers.getAddress(body.user);
  if (inFlight.has(user)) return reply(409, 'in_progress', 'Starter USDC for this account is already on its way.');
  inFlight.add(user);
  try {
    const p = wallet.provider;
    const data = usdc.encodeFunctionData('transfer', [user, GRANT]);
    try {
      const [left, has, nonce, pros, acct] = await Promise.all([
        stock(wallet), held(p, user), p.getTransactionCount(user, 'pending'), p.getBalance(user),
        p.call({ to: ATLANTIC.fleet, data: fleetIface.encodeFunctionData('accounts', [user]) }),
      ]);
      const [credit, spent] = fleetIface.decodeFunctionResult('accounts', acct);
      if (has !== 0n || nonce !== 0 || pros !== 0n || credit !== 0n || spent !== 0n) return reply(409, 'not_new', 'Starter USDC is only for new accounts that have not been used.');
      if (left === 0n) return reply(503, 'empty', 'The starter USDC has run out. Use Circle\'s faucet instead.');
      await p.call({ from: wallet.address, to: ATLANTIC.usdc, data });
    } catch { return reply(502, 'check_failed', 'The helper could not check this account. Nothing was sent. Try again in a moment.'); }
    try {
      const sent = await wallet.sendTransaction({ to: ATLANTIC.usdc, data });
      return { status: 200, body: { ok: true, hash: sent.hash, amount: GRANT.toString() } };
    } catch { return reply(502, 'submit_unknown', 'The helper could not confirm whether this was sent. Check your balance before trying again.'); }
  } finally { inFlight.delete(user); }
}

export default serve(handleStarter);
