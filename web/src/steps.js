// SPDX-License-Identifier: Apache-2.0
// Pure logic: no DOM, no network. Everything here is unit tested.
import { ethers } from 'ethers';
import { fleetIface, WATER_LEVEL_GAS, DEFAULTS } from '../../client/src/fleet.js';

export const HELPER_FEE = 10_000n;
export const MIN_LOAD = 100_000n;
export const MAX_LOAD = 20_000_000n;
export const EXPLORER = 'https://atlantic.pharosscan.xyz';

/* ---------- formatting ---------- */

/** USDC with at least 2 decimals, trailing zeros trimmed after that. Null means unknown. */
export function fmtUsdc(n) {
  if (n === null || n === undefined) return 'unknown';
  let s = ethers.formatUnits(BigInt(n), 6);
  const [i, f = ''] = s.split('.');
  const t = f.replace(/0+$/, '').padEnd(2, '0');
  return `${i}.${t}`;
}

/** PROS: tiny amounts are shown in wei, because 0.000000000000000001 is unreadable. */
export function fmtPros(wei) {
  if (wei === null || wei === undefined) return 'unknown';
  const w = BigInt(wei);
  if (w === 0n) return '0 PROS';
  if (w < 10n ** 12n) return `${w} wei`;
  const s = ethers.formatEther(w);
  return `${s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s} PROS`;
}

export function shortAddr(a) {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '';
}

/* ---------- input ---------- */

/** Parse a USDC amount typed by a person. Returns { ok, value, error }. */
export function parseAmount(text, { min = 1n, max = null } = {}) {
  const t = String(text ?? '').trim();
  if (!t) return { ok: false, error: 'Enter an amount.' };
  if (!/^\d+(\.\d{1,6})?$/.test(t)) return { ok: false, error: 'Use a number with up to 6 decimals, like 2.50.' };
  const value = ethers.parseUnits(t, 6);
  if (value < min) return { ok: false, error: `The smallest amount is ${fmtUsdc(min)} USDC.` };
  if (max !== null && value > max) return { ok: false, error: `The largest amount is ${fmtUsdc(max)} USDC.` };
  return { ok: true, value };
}

export function parseRecipient(text) {
  const t = String(text ?? '').trim();
  if (!t) return { ok: false, error: 'Enter the address to send to.' };
  if (!ethers.isAddress(t)) return { ok: false, error: 'That is not a valid address. It starts with 0x and has 42 characters.' };
  try { return { ok: true, value: ethers.getAddress(t) }; } catch { return { ok: false, error: 'The capital letters in that address do not match its checksum. Check it for typing mistakes.' }; }
}

/* ---------- the vault (Fleet's fuel tank) ---------- */

/**
 * facts: { locked, exitPending, cap } as bigint, or null when that read failed.
 * Mirrors the checks in the client library's preview(), so the page can say why sending is off
 * before anyone asks for a quote. The quote step still runs the library's own preview.
 */
export function classifyVault({ locked, exitPending, cap } = {}, maxFeePerGas = DEFAULTS.maxFeePerGas) {
  const off = (state, reason) => ({ state, canSponsor: false, reason });
  if (locked === null || locked === undefined || exitPending === null || exitPending === undefined || cap === null || cap === undefined) {
    return off('unknown', 'Fleet could not read its fuel tank just now. This page will try again.');
  }
  if (locked === 0n) return off('empty', "Fleet's fuel tank is empty, so it cannot cover network fees right now.");
  if (exitPending > 0n) return off('exiting', "Fleet's fuel tank is being emptied by its owner, so it cannot cover network fees right now.");
  if (locked < cap * WATER_LEVEL_GAS) return off('low', "Fleet's fuel tank is below the level the network needs before it covers any fees.");
  if (maxFeePerGas > cap) return off('cap', 'The current network fee is above the limit Fleet covers.');
  return { state: 'ok', canSponsor: true, reason: '' };
}

/* ---------- the journey ---------- */

/**
 * s: { hasAccount, usdc, credit, pendingKind, helperOnline } where usdc and credit are bigint or null (unknown).
 * Returns the current step and what each section may do.
 */
export function deriveStep(s) {
  if (!s.hasAccount) return 'account';
  if (s.pendingKind === 'open') return 'loading';
  if (s.usdc === null || s.credit === null) return 'unknown';
  if (s.credit > 0n) return 'send';
  if (s.usdc > 0n) return 'load';
  return 'fund';
}

/** Enough PROS for a direct withdrawal, the way out when Fleet cannot cover the fee. */
export const MIN_OWN_PROS = 10n ** 15n;
export const canWithdrawDirect = (s) => !!s.vault && s.vault.state !== 'unknown' && !s.vault.canSponsor
  && typeof s.credit === 'bigint' && s.credit > 0n && typeof s.pros === 'bigint' && s.pros >= MIN_OWN_PROS;

const cents = (n) => n / 10_000n * 10_000n;
/** A first load that leaves some USDC in the account, so there is something to send. */
export function suggestLoad(usdc) {
  const n = cents(usdc * 6n / 10n);
  return n > 5_000_000n ? 5_000_000n : n < MIN_LOAD ? MIN_LOAD : n;
}
/** A first send the account can cover: 1 USDC, or about half of what it holds. */
export function suggestSend(usdc) {
  if (usdc >= 1_000_000n) return 1_000_000n;
  return cents(usdc / 2n) || usdc;
}

/** Why an action is unavailable, or '' when it is allowed. One reason, the most useful one. */
export function whyNot(action, s) {
  if (s.pendingKind) return 'Another action is in progress. Wait for it to finish.';
  if (action === 'load') {
    // Never take USDC in while it could not be sent or withdrawn again.
    if (!s.vault || s.vault.state === 'unknown') return s.vault?.reason ?? 'Checking Fleet.';
    if (!s.vault.canSponsor) return 'Loading is off until Fleet can cover fees again, so your USDC cannot get stuck.';
    if (s.helper !== 'online') return s.helper === 'checking' ? 'Checking if loading is available.' : 'Loading is offline right now. It switches on by itself when it is back.';
    if (s.usdc === null) return 'Checking your balance.';
    if (s.usdc === 0n) return 'Get test USDC to unlock this.';
    return '';
  }
  if (action === 'send' || action === 'fail' || action === 'withdraw') {
    if (s.credit === null) return 'Checking your card.';
    if (!s.vault || s.vault.state === 'unknown') return s.vault?.reason ?? 'Checking Fleet.';
    if (action === 'withdraw' && canWithdrawDirect(s)) return '';
    if (action === 'withdraw' && !s.vault.canSponsor && s.credit > 0n) return `${s.vault.reason} To withdraw now, send this account 0.001 PROS and it can pay the fee itself.`;
    if (!s.vault.canSponsor) return `${s.vault.reason} It will switch on by itself once the tank is refilled.`;
    if (s.credit === 0n) return 'Load your card to unlock this.';
    if (action === 'send' && (s.usdc === null || s.usdc === 0n)) return 'Your account holds no USDC to send. Get more test USDC to unlock this.';
    return '';
  }
  return '';
}

/** Library preview reasons in plain words. Unknown codes fall back to a generic line, never the raw text. */
export function plainReason(r) {
  const c = r?.code ?? '';
  const map = {
    VAULT_EMPTY: "Fleet's fuel tank is empty, so it cannot cover this right now.",
    VAULT_EXITING: "Fleet's fuel tank is being emptied by its owner, so it cannot cover this right now.",
    VAULT_BELOW_MINIMUM: "Fleet's fuel tank is below the level the network needs before it covers fees.",
    GAS_PRICE_ABOVE_CAP: 'The network fee is above the limit Fleet covers.',
    NOT_ENOUGH_CREDIT: r?.message,
    OVER_MAX: 'The charge moved above your maximum. Review again to get a fresh quote.',
    NOT_ACTIVATED: 'This account is not activated yet. Loading your card activates it.',
    WILLPAY_DECLINED: 'Fleet would decline this transaction.',
  };
  if (map[c]) return map[c];
  if (c.startsWith('UNKNOWN')) return 'Part of the check could not run, so sending is held back. Try again in a moment.';
  return 'Fleet would not cover this transaction.';
}

/* ---------- results ---------- */

/** Map the library's status (and our own) to plain language. Never says success unless the status is SUCCESS. */
export function mapResult(status, { usdcCharged = 0n } = {}) {
  const charge = fmtUsdc(usdcCharged);
  switch (status) {
    case 'SUCCESS':
      return { tone: 'confirmed', label: 'Confirmed', title: 'Done', detail: `It went through. Fleet charged ${charge} USDC for the network fee.` };
    case 'TARGET_REVERTED':
      return { tone: 'failed', label: 'Failed', title: 'It failed, and the charge still stands', detail: `The app you called rejected the transaction, but the network still did the work. Fleet charged ${charge} USDC, the same as for one that works.` };
    case 'DIRECT_OK':
      return { tone: 'confirmed', label: 'Confirmed', title: 'Withdrawn', detail: 'Your USDC is back in your account. The fee came from your own PROS.' };
    case 'DIRECT_FAILED':
      return { tone: 'failed', label: 'Failed', title: 'The withdrawal failed', detail: 'Your USDC is still on the card. The network fee was paid from your own PROS.' };
    case 'DECLINED':
      return { tone: 'failed', label: 'Declined', title: 'Fleet declined it', detail: 'Fleet did not cover this transaction and charged no USDC. Nothing you asked for happened.' };
    case 'PENDING':
      return { tone: 'pending', label: 'Pending', title: 'Sent, not confirmed yet', detail: 'The network has not confirmed it yet. It will not be sent again. This page keeps checking.' };
    case 'NOT_SENT':
      return { tone: 'failed', label: 'Not sent', title: 'Not sent', detail: 'Nothing was sent and nothing was charged.' };
    default:
      return { tone: 'unknown', label: 'Unknown', title: 'Result unknown', detail: 'We could not confirm what happened. Check the transaction on the explorer before trying again.' };
  }
}

/**
 * Turn a raw receipt into the same shape the library's send() returns, so a pending hash found
 * after a refresh ends up as the same result. Same rule: Fleet's Charged event survives a failed
 * call but not a decline.
 */
export function classifyReceipt(receipt, { fleet, from, prosBefore, prosAfter, value = 0n }) {
  let usdcCharged = 0n;
  for (const log of receipt.logs ?? []) {
    if (String(log.address).toLowerCase() !== fleet.toLowerCase()) continue;
    try {
      const p = fleetIface.parseLog(log);
      if (p?.name === 'Charged' && p.args.sender.toLowerCase() === from.toLowerCase()) usdcCharged += p.args.charge;
    } catch { /* not a Fleet event */ }
  }
  const ok = BigInt(receipt.status) === 1n;
  const before = prosBefore === null || prosBefore === undefined ? null : BigInt(prosBefore);
  const after = prosAfter === null || prosAfter === undefined ? null : BigInt(prosAfter);
  const paid = before === null || after === null ? null : before - after - BigInt(value);
  return {
    status: ok ? 'SUCCESS' : usdcCharged > 0n ? 'TARGET_REVERTED' : 'DECLINED',
    hash: receipt.transactionHash, block: Number(receipt.blockNumber),
    senderProsBefore: before, senderProsAfter: after, senderProsPaid: paid, usdcCharged,
  };
}

/** What a pending record means after a page reload. */
export function pendingView(p, nowMs = Date.now()) {
  if (!p) return null;
  if (!p.hash) return { ...mapResult('UNKNOWN'), detail: 'We cannot tell whether this was sent. It will not be sent again. Check your account on the explorer, then dismiss this.' };
  const slow = nowMs - p.startedAt > 10 * 60_000;
  return { ...mapResult('PENDING'), detail: slow ? 'It has been more than 10 minutes with no confirmation. It will not be sent again. Check the hash on the explorer, then dismiss this.' : mapResult('PENDING').detail };
}

/* ---------- RPC budget ---------- */

/** Sliding-window request counter. The RPC allows 500 requests per 5 minutes; stop at a safe margin. */
export class RequestBudget {
  constructor(limit = 400, windowMs = 300_000, now = () => Date.now()) {
    this.limit = limit; this.windowMs = windowMs; this.now = now; this.times = [];
  }
  _trim() { const t = this.now() - this.windowMs; while (this.times.length && this.times[0] <= t) this.times.shift(); }
  used() { this._trim(); return this.times.length; }
  tryTake() { this._trim(); if (this.times.length >= this.limit) return false; this.times.push(this.now()); return true; }
}
