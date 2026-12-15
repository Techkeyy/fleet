import test from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { ATLANTIC, fleetIface, WATER_LEVEL_GAS } from '../../client/src/fleet.js';
import * as S from '../src/steps.js';

const cap = 2_000_000_000n;
const full = cap * WATER_LEVEL_GAS;

test('vault: every way the tank can fail, and the ok case', () => {
  assert.equal(S.classifyVault({ locked: 0n, exitPending: 0n, cap }).state, 'empty');
  assert.equal(S.classifyVault({ locked: full, exitPending: 5n, cap }).state, 'exiting');
  assert.equal(S.classifyVault({ locked: full - 1n, exitPending: 0n, cap }).state, 'low');
  assert.equal(S.classifyVault({ locked: full, exitPending: 0n, cap: 1n }, 2n).state, 'cap');
  assert.equal(S.classifyVault({ locked: null, exitPending: 0n, cap }).state, 'unknown');
  assert.equal(S.classifyVault({}).state, 'unknown');
  const ok = S.classifyVault({ locked: full, exitPending: 0n, cap });
  assert.deepEqual([ok.state, ok.canSponsor], ['ok', true]);
  // Funding the tank flips it with no other change.
  assert.equal(S.classifyVault({ locked: 0n, exitPending: 0n, cap }).canSponsor, false);
});

test('deriveStep follows the chain, never a guess', () => {
  const base = { hasAccount: true, usdc: 0n, credit: 0n, pendingKind: null };
  assert.equal(S.deriveStep({ ...base, hasAccount: false }), 'account');
  assert.equal(S.deriveStep(base), 'fund');
  assert.equal(S.deriveStep({ ...base, usdc: 5n }), 'load');
  assert.equal(S.deriveStep({ ...base, credit: 1n }), 'send');
  assert.equal(S.deriveStep({ ...base, usdc: 5n, pendingKind: 'open' }), 'loading');
  assert.equal(S.deriveStep({ ...base, usdc: null }), 'unknown');
  assert.equal(S.deriveStep({ ...base, credit: null }), 'unknown');
});

test('whyNot: pending blocks everything, an unfunded vault blocks loading and sending', () => {
  const vOk = { state: 'ok', canSponsor: true, reason: '' };
  const vEmpty = S.classifyVault({ locked: 0n, exitPending: 0n, cap });
  const s = { pendingKind: null, helper: 'online', usdc: 5_000_000n, credit: 3_000_000n, vault: vOk };
  assert.equal(S.whyNot('send', s), '');
  assert.equal(S.whyNot('withdraw', s), '');
  assert.match(S.whyNot('send', { ...s, pendingKind: 'send' }), /in progress/);
  assert.match(S.whyNot('send', { ...s, vault: vEmpty }), /empty.*by itself/);
  assert.match(S.whyNot('withdraw', { ...s, vault: vEmpty }), /empty/);
  assert.match(S.whyNot('load', { ...s, vault: vEmpty }), /cannot get stuck/);
  assert.match(S.whyNot('load', { ...s, vault: null }), /Checking/);
  // With enough PROS of their own, people can still take their credit out when Fleet cannot pay.
  assert.equal(S.whyNot('withdraw', { ...s, vault: vEmpty, pros: S.MIN_OWN_PROS }), '');
  assert.match(S.whyNot('withdraw', { ...s, vault: vEmpty, pros: 1n }), /send this account/);
  assert.equal(S.canWithdrawDirect({ ...s, pros: S.MIN_OWN_PROS }), false); // Fleet covers it, so no direct path
  assert.match(S.whyNot('load', { ...s, helper: 'offline' }), /offline/);
  assert.match(S.whyNot('load', { ...s, usdc: 0n }), /test USDC/);
  assert.match(S.whyNot('send', { ...s, credit: 0n }), /Load your card/);
  assert.match(S.whyNot('send', { ...s, usdc: 0n }), /no USDC/);
  assert.equal(S.whyNot('fail', { ...s, usdc: 0n }), ''); // the failing call needs credit, not wallet USDC
  assert.match(S.whyNot('send', { ...s, vault: null }), /Checking/);
});

test('mapResult: four library statuses stay distinct and honest', () => {
  const out = ['SUCCESS', 'TARGET_REVERTED', 'DECLINED', 'PENDING'].map((x) => S.mapResult(x, { usdcCharged: 12_345n }));
  assert.deepEqual(out.map((o) => o.label), ['Confirmed', 'Failed', 'Declined', 'Pending']);
  assert.equal(new Set(out.map((o) => o.title)).size, 4);
  assert.match(out[1].detail, /charged 0\.012345 USDC/);
  assert.match(out[1].title, /charge still stands/);
  assert.match(out[2].detail, /no USDC/);
  assert.equal(out[3].tone, 'pending');
  assert.ok(!/done|went through/i.test(out[3].title + out[3].detail), 'pending must not read as success');
  assert.equal(S.mapResult('SOMETHING_NEW').tone, 'unknown');
});

function receipt(status, charged) {
  const logs = [];
  if (charged !== undefined) {
    const e = fleetIface.encodeEventLog('Charged', [from, charged, 100000n, 1_000_000_000n]);
    logs.push({ address: ATLANTIC.fleet, topics: e.topics, data: e.data });
  }
  return { status, logs, transactionHash: '0x' + 'ab'.repeat(32), blockNumber: '0x10' };
}
const from = ethers.Wallet.createRandom().address;

test('classifyReceipt matches the library rule', () => {
  const o = { fleet: ATLANTIC.fleet, from, prosBefore: 1n, prosAfter: 1n };
  const ok = S.classifyReceipt(receipt('0x1', 5000n), o);
  assert.deepEqual([ok.status, ok.usdcCharged, ok.senderProsPaid, ok.block], ['SUCCESS', 5000n, 0n, 16]);
  assert.equal(S.classifyReceipt(receipt('0x0', 5000n), o).status, 'TARGET_REVERTED');
  assert.equal(S.classifyReceipt(receipt('0x0'), o).status, 'DECLINED');
  // A Charged event for someone else, or from another contract, does not count.
  const other = receipt('0x0', 5000n); other.logs[0].address = ethers.Wallet.createRandom().address;
  assert.equal(S.classifyReceipt(other, o).status, 'DECLINED');
  // PROS actually paid is shown, and unknown stays unknown.
  assert.equal(S.classifyReceipt(receipt('0x1', 1n), { ...o, prosBefore: 100n, prosAfter: 60n }).senderProsPaid, 40n);
  assert.equal(S.classifyReceipt(receipt('0x1', 1n), { ...o, prosAfter: null }).senderProsPaid, null);
});

test('pendingView: a hash survives, a missing hash is unknown, never success', () => {
  const now = 1_000_000;
  assert.equal(S.pendingView(null), null);
  assert.equal(S.pendingView({ hash: '0x1', startedAt: now - 1000 }, now).label, 'Pending');
  assert.match(S.pendingView({ hash: '0x1', startedAt: now - 11 * 60_000 }, now).detail, /10 minutes/);
  const u = S.pendingView({ hash: null, startedAt: now }, now);
  assert.equal(u.label, 'Unknown');
  assert.match(u.detail, /will not be sent again/);
});

test('amounts and addresses', () => {
  assert.equal(S.parseAmount('2.5').value, 2_500_000n);
  assert.equal(S.parseAmount('0.1', { min: S.MIN_LOAD, max: S.MAX_LOAD }).ok, true);
  assert.equal(S.parseAmount('0.09', { min: S.MIN_LOAD }).ok, false);
  assert.equal(S.parseAmount('20.000001', { max: S.MAX_LOAD }).ok, false);
  for (const bad of ['', 'abc', '-1', '1.1234567', '1e3']) assert.equal(S.parseAmount(bad).ok, false, bad);
  assert.equal(S.parseRecipient('nope').ok, false);
  assert.equal(S.parseRecipient(from.toLowerCase()).value, from);
  // Fixed address: upper-casing part of a random one can give an all-capitals address, which is valid.
  const fixed = '0x9DAA8C46A7E701c6c27D0fF81420E2b9dfe2F84B';
  assert.equal(S.parseRecipient(fixed).value, fixed);
  assert.equal(S.parseRecipient(fixed.replace('c6c27D', 'C6c27D')).ok, false);
});

test('formatting', () => {
  assert.equal(S.fmtUsdc(0n), '0.00');
  assert.equal(S.fmtUsdc(1_500_000n), '1.50');
  assert.equal(S.fmtUsdc(12_345n), '0.012345');
  assert.equal(S.fmtUsdc(null), 'unknown');
  assert.equal(S.fmtPros(0n), '0 PROS');
  assert.equal(S.fmtPros(1n), '1 wei');
  assert.equal(S.fmtPros(10n ** 18n), '1.0 PROS'.replace('.0', ''));
});

test('plainReason never leaks raw library text for unknown codes', () => {
  assert.match(S.plainReason({ code: 'VAULT_EMPTY' }), /empty/);
  assert.match(S.plainReason({ code: 'UNKNOWN_WILLPAY', message: 'execution reverted 0xdeadbeef' }), /held back/);
  assert.ok(!/0xdeadbeef/.test(S.plainReason({ code: 'WEIRD', message: '0xdeadbeef' })));
});

test('request budget: stops at the limit and recovers as the window slides', () => {
  let t = 0;
  const b = new S.RequestBudget(3, 1000, () => t);
  assert.ok(b.tryTake() && b.tryTake() && b.tryTake());
  assert.equal(b.tryTake(), false);
  t = 1001;
  assert.equal(b.used(), 0);
  assert.equal(b.tryTake(), true);
});
