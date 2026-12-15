// SPDX-License-Identifier: Apache-2.0
// The helper. GET returns its status. POST takes a signed USDC authorization and submits Fleet.open for it.
// The key comes only from HELPER_PRIVATE_KEY. It is never logged and no raw error is ever returned.
import { ethers } from 'ethers';
import { ATLANTIC, fleetIface } from '../../client/src/fleet.js';

export const HELPER_FEE = 10_000n; // 0.01 USDC
export const MIN_AMOUNT = 100_000n; // 0.1 USDC
export const MAX_AMOUNT = 20_000_000n; // 20 USDC
export const MAX_VALID_SECONDS = 86_400;
export const OPEN_GAS = 250_000n; // the largest load on record used 193,577
export const MIN_HELPER_BALANCE = 6n * 10n ** 14n; // 0.0006 PROS. The chain wants OPEN_GAS at 2 gwei up front, which is 0.0005

const UINT = /^\d{1,30}$/;
const B32 = /^0x[0-9a-fA-F]{64}$/;

const bad = (message, code = 'bad_request') => ({ ok: false, status: 400, code, message });

/** Validate a request body. Pure: no network. Returns { ok:true, open } or { ok:false, status, code, message }. */
export function validateOpenBody(body, nowSec = Math.floor(Date.now() / 1000)) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('Send a JSON object.');
  const { user, amount, helperFee, validAfter, validBefore, salt, v, r, s } = body;
  for (const [k, x] of Object.entries({ amount, helperFee, validAfter, validBefore })) {
    if (typeof x !== 'string' || !UINT.test(x)) return bad(`${k} must be a whole number written as a string.`);
  }
  if (typeof user !== 'string' || !ethers.isAddress(user)) return bad('user must be an address.');
  if (![salt, r, s].every((x) => typeof x === 'string' && B32.test(x))) return bad('salt, r and s must be 32-byte hex values.');
  const vNum = Number(v);
  if (vNum !== 27 && vNum !== 28) return bad('v must be 27 or 28.');

  const a = BigInt(amount), fee = BigInt(helperFee), after = BigInt(validAfter), before = BigInt(validBefore);
  if (fee !== HELPER_FEE) return bad('The helper fee must be 0.01 USDC.', 'wrong_fee');
  if (a < MIN_AMOUNT || a > MAX_AMOUNT) return bad('The amount must be between 0.1 and 20 USDC.', 'amount_out_of_range');
  const now = BigInt(nowSec);
  if (after > now) return bad('This authorization is not valid yet.', 'not_yet_valid');
  if (before <= now + 30n) return bad('This authorization has expired or is about to. Sign a new one.', 'expired');
  if (before > now + BigInt(MAX_VALID_SECONDS)) return bad('The authorization lasts too long. It must end within 24 hours.', 'too_long');
  return {
    ok: true,
    open: { user: ethers.getAddress(user), amount: a, helperFee: fee, validAfter: after, validBefore: before, salt, v: vNum, r, s },
  };
}

let cached;
/** The default dependencies: a wallet from the environment, or null when no usable key is set. */
export function defaultDeps() {
  if (cached) return cached;
  let wallet = null;
  const raw = process.env.HELPER_PRIVATE_KEY;
  if (raw) {
    try {
      const provider = new ethers.JsonRpcProvider(ATLANTIC.rpc, ATLANTIC.chainId, { staticNetwork: true, batchMaxCount: 1 });
      wallet = new ethers.Wallet(raw.startsWith('0x') ? raw : `0x${raw}`, provider);
    } catch { wallet = null; }
  }
  cached = { wallet, now: () => Math.floor(Date.now() / 1000) };
  return cached;
}

const OFFLINE = { status: 503, body: { ok: false, code: 'helper_offline', message: 'Loading is offline right now.' } };

async function status(deps) {
  const base = { fee: HELPER_FEE.toString(), min: MIN_AMOUNT.toString(), max: MAX_AMOUNT.toString() };
  if (!deps.wallet) return { status: 200, body: { ...base, online: false, reason: 'no_key' } };
  try {
    const bal = await deps.wallet.provider.getBalance(deps.wallet.address);
    if (bal < MIN_HELPER_BALANCE) return { status: 200, body: { ...base, online: false, reason: 'no_balance' } };
    return { status: 200, body: { ...base, online: true } };
  } catch {
    return { status: 200, body: { ...base, online: false, reason: 'unknown' } };
  }
}

/** The whole behaviour, without any HTTP: { method, body } in, { status, body } out. */
export async function handleOpen({ method, body } = {}, deps = defaultDeps()) {
  if (method === 'GET') return status(deps);
  if (method !== 'POST') return { status: 405, body: { ok: false, code: 'bad_method', message: 'Use GET or POST.' } };
  if (!deps.wallet) return OFFLINE;
  const v = validateOpenBody(body, deps.now());
  if (!v.ok) return { status: v.status, body: { ok: false, code: v.code, message: v.message } };
  const o = v.open;
  const data = fleetIface.encodeFunctionData('open', [o.user, o.amount, o.helperFee, o.validAfter, o.validBefore, o.salt, o.v, o.r, o.s]);
  // Exactly 1 wei: it activates a new address. The gas limit stops an account with its own code from running up our bill.
  const tx = { to: ATLANTIC.fleet, data, value: 1n, gasLimit: OPEN_GAS };
  try {
    await deps.wallet.provider.call({ ...tx, from: deps.wallet.address });
  } catch {
    return { status: 422, body: { ok: false, code: 'rejected', message: 'The chain would reject this authorization, so it was not submitted. Check your USDC balance and try again.' } };
  }
  try {
    const sent = await deps.wallet.sendTransaction(tx);
    return { status: 200, body: { ok: true, hash: sent.hash } };
  } catch {
    return { status: 502, body: { ok: false, code: 'submit_unknown', message: 'We could not confirm whether this was sent. Check your card balance before trying again.' } };
  }
}

async function readBody(req) {
  let body;
  try { body = req.body; } catch { return null; } // Vercel's parser throws here on malformed JSON
  if (body !== undefined) {
    if (typeof body === 'string') { try { return JSON.parse(body); } catch { return null; } }
    return body;
  }
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 4096) return null; }
  try { return JSON.parse(raw); } catch { return null; }
}

/** Wrap a { method, body } handler for Vercel. */
export const serve = (handle) => async function handler(req, res) {
  let out;
  try {
    out = await handle({ method: req.method, body: req.method === 'POST' ? await readBody(req) : undefined });
  } catch {
    out = { status: 500, body: { ok: false, code: 'internal', message: 'Something went wrong on our side.' } };
  }
  res.statusCode = out.status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(out.body));
};

export default serve(handleOpen);
