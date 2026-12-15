// SPDX-License-Identifier: Apache-2.0
import './style.css';
import { ethers } from 'ethers';
import * as F from '../../client/src/fleet.js';
import * as S from './steps.js';
import * as store from './store.js';
import * as chain from './chain.js';
import * as scene from './scene.js';

const REF_APP = '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983';
const FAIL_GAS = 60_000n; // the reverting call cannot be estimated, so size it directly
const usdcTransfer = new ethers.Interface(['function transfer(address to, uint256 amount) returns (bool)']);
const refApp = new ethers.Interface(['function run(uint256)']);

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v === true ? '' : v); }
  for (const k of kids.flat()) n.append(k instanceof Node ? k : document.createTextNode(k ?? ''));
  return n;
};
const live = (msg) => { $('live').textContent = ''; setTimeout(() => { $('live').textContent = msg; }, 50); };
const clock = (ms) => new Date(ms).toLocaleTimeString();
const txLink = (hash, text = 'View on explorer') => el('a', { href: `${S.EXPLORER}/tx/${hash}`, target: '_blank', rel: 'noopener noreferrer' }, text);

/* ---------- state ---------- */
let st = store.load() ?? store.create();
let wallet = new ethers.Wallet(st.key);
const app = {
  acct: { usdc: null, credit: null, pros: null, at: null },
  vault: null, helper: 'checking', busy: false, review: null, notice: '', justPrinted: null,
};
const locked = () => app.busy || !!st.pending;
const persist = () => store.save(st);
const view = () => ({
  pendingKind: st.pending?.kind ?? (app.busy ? 'busy' : null), helper: app.helper,
  usdc: app.acct.usdc, credit: app.acct.credit, pros: app.acct.pros, vault: app.vault,
});

/* ---------- reads and polling ---------- */
const last = { acct: 0, vault: 0, helper: 0, receipt: 0 };

async function refreshAccount() {
  last.acct = Date.now();
  const a = await chain.readAccount(wallet.address);
  // Keep the last known value when a read fails, but never invent one.
  app.acct = { usdc: a.usdc ?? app.acct.usdc, credit: a.credit ?? app.acct.credit, pros: a.pros ?? app.acct.pros, at: a.at, failed: a.usdc === null || a.credit === null };
  render();
}
async function refreshVault() {
  last.vault = Date.now();
  const facts = await chain.readVault();
  app.vault = S.classifyVault(facts);
  scene.setGauge(facts, facts.cap === null ? 0n : facts.cap * F.WATER_LEVEL_GAS, app.vault);
  scene.setPrice(facts.price);
  render();
}
async function refreshHelper() {
  last.helper = Date.now();
  try {
    const r = await fetch('/api/open', { headers: { accept: 'application/json' } });
    const j = await r.json();
    app.helper = j.online ? 'online' : 'offline';
  } catch { app.helper = 'unreachable'; }
  try { app.starter = await (await fetch('/api/starter', { headers: { accept: 'application/json' } })).json(); } catch { app.starter = null; }
  render();
}

async function checkPending() {
  const p = st.pending;
  if (!p?.hash) return;
  last.receipt = Date.now();
  let receipt;
  try { receipt = await chain.getReceipt(p.hash); } catch { return; }
  if (!receipt) { render(); return; }
  const kind = p.kind;
  let entry;
  if (kind === 'starter') {
    entry = { kind, hash: p.hash, at: Date.now(), amount: p.amount, status: BigInt(receipt.status) === 1n ? 'GIVEN' : 'GIVE_FAILED' };
  } else if (kind === 'open') {
    entry = { kind, hash: p.hash, at: Date.now(), amount: p.amount, status: BigInt(receipt.status) === 1n ? 'OPENED' : 'OPEN_FAILED' };
  } else {
    let after = null;
    try { after = await chain.getPros(p.from); } catch { /* shown as unknown */ }
    const r = S.classifyReceipt(receipt, { fleet: F.ATLANTIC.fleet, from: p.from, prosBefore: p.prosBefore, prosAfter: after, value: p.value ?? 0n });
    if (p.direct) r.status = BigInt(receipt.status) === 1n ? 'DIRECT_OK' : 'DIRECT_FAILED';
    entry = { kind, hash: p.hash, at: Date.now(), ...r, summary: p.summary, charge: p.charge, maxCharge: p.maxCharge };
  }
  st.receipts.unshift(entry);
  st.pending = null;
  persist();
  app.justPrinted = entry.hash;
  app.review = null;
  live(describeEntry(entry).title);
  render();
  refreshAccount();
}

let ticking = false;
async function tick(force = false) {
  if (document.hidden || ticking) return;
  ticking = true;
  try {
    const now = Date.now();
    if (st.pending?.hash && (force || now - last.receipt >= 5000)) await checkPending();
    const waiting = app.acct.usdc === 0n && app.acct.credit === 0n;
    if (force || now - last.acct >= (waiting ? 15_000 : 30_000)) await refreshAccount();
    if (force || now - last.vault >= 60_000) await refreshVault();
    if (force || now - last.helper >= 60_000) await refreshHelper();
  } finally { ticking = false; }
}
setInterval(() => tick(false), 2000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(Date.now() - last.acct > 5000); });

/* ---------- rendering ---------- */
function describeEntry(e) {
  if (e.kind === 'starter') {
    return e.status === 'GIVEN'
      ? { tone: 'confirmed', label: 'Confirmed', title: 'Starter USDC arrived', detail: `${S.fmtUsdc(e.amount)} test USDC is in your account. Load some onto your card next.` }
      : { tone: 'failed', label: 'Failed', title: 'Starter USDC did not arrive', detail: 'The network rejected the transfer. Use the faucet instead.' };
  }
  if (e.kind === 'open') {
    return e.status === 'OPENED'
      ? { tone: 'confirmed', label: 'Confirmed', title: 'Credit loaded', detail: `${S.fmtUsdc(e.amount - S.HELPER_FEE)} USDC was added to your card. The helper took its 0.01 USDC fee.` }
      : { tone: 'failed', label: 'Failed', title: 'Loading did not go through', detail: 'The network rejected the load. Nothing was taken from your account.' };
  }
  return S.mapResult(e.status, { usdcCharged: e.usdcCharged });
}

function setState(id, state, tagText) {
  $(`step-${id}`).dataset.state = state;
  $(`tag-${id}`).textContent = tagText;
}

function renderCard() {
  const a = app.acct;
  $('card-addr').textContent = S.shortAddr(wallet.address);
  $('card-addr').title = wallet.address;
  $('card-credit').firstElementChild.textContent = a.credit === null ? 'unknown' : S.fmtUsdc(a.credit);
  $('card-usdc').textContent = a.usdc === null ? 'unknown' : `${S.fmtUsdc(a.usdc)} USDC`;
  $('card-pros').textContent = a.pros === null ? 'unknown' : S.fmtPros(a.pros);
  const over = chain.budget.used() >= chain.budget.limit;
  $('card-updated').textContent = over ? 'Paused to respect the network request limit. It resumes on its own.'
    : a.at ? `${a.failed ? 'Some numbers could not be read. ' : ''}Checked ${clock(a.at)}` : 'Checking the chain';
}

function renderVault() {
  const n = $('vault-notice');
  const v = app.vault;
  if (!v || v.canSponsor) { n.hidden = true; return; }
  n.hidden = false;
  n.replaceChildren(
    el('strong', {}, v.state === 'unknown' ? 'Cannot tell if Fleet can cover fees' : 'Sending is paused'),
    el('p', {}, v.reason),
    el('p', {}, v.state === 'unknown'
      ? 'Sending and withdrawing stay off until this is read. The page keeps trying.'
      : 'Loading and sending switch on by themselves once the tank is refilled. Credit already on a card stays yours. It can be withdrawn now if the account holds a little PROS.'),
  );
}

function renderSteps() {
  const v = view();
  const step = S.deriveStep({ hasAccount: true, usdc: v.usdc, credit: v.credit, pendingKind: st.pending?.kind });
  const hasCredit = v.credit !== null && v.credit > 0n;
  const hasUsdc = v.usdc !== null && v.usdc > 0n;

  setState('account', 'done', 'Ready');
  setState('fund', hasUsdc || hasCredit ? 'done' : 'current', hasUsdc || hasCredit ? 'Arrived' : step === 'unknown' ? 'Checking' : 'Waiting');
  setState('load', step === 'load' || step === 'loading' ? 'current' : hasCredit ? 'done' : 'later', step === 'loading' ? 'Pending' : hasCredit ? 'Loaded' : step === 'load' ? 'Ready' : 'Locked');
  setState('send', step === 'send' ? 'current' : 'later', step === 'send' ? 'Ready' : 'Locked');
  setState('withdraw', hasCredit ? 'done' : 'later', hasCredit ? 'Available' : 'Locked');

  scene.showStep({ loading: 'load', unknown: 'fund' }[step] ?? step);

  // Step 2
  $('fund-addr').textContent = wallet.address;
  $('fund-status').replaceChildren(...[
    hasUsdc || hasCredit
      ? el('strong', {}, `Test USDC has arrived: ${S.fmtUsdc(v.usdc)} USDC in your account.`)
      : [el('strong', {}, 'Waiting for test USDC. '),
         'This page checks your balance every 15 seconds and moves on by itself when USDC arrives. If the faucet shows a maintenance notice for Pharos, try again later. You can close this tab and come back, and the account will still be here. If you already hold test USDC elsewhere, send it to the address above.'],
  ].flat());

  // Step 3
  // Until the visitor types an amount, suggest one the account can cover.
  if (!app.loadTouched && v.usdc > 0n && document.activeElement !== $('load-amount')) $('load-amount').value = F.formatUsdc(S.suggestLoad(v.usdc)).replace(/\.0$/, '');
  if (!app.sendTouched && v.usdc > 0n && document.activeElement !== $('send-amount')) $('send-amount').value = F.formatUsdc(S.suggestSend(v.usdc)).replace(/\.0$/, '');
  $('send-back').hidden = !app.starter?.helper;
  const fresh = v.usdc === 0n && v.credit === 0n && v.pros === 0n && !st.receipts.length;
  $('starter').hidden = !(fresh && app.starter?.available);
  $('starter-btn').disabled = locked();
  if (app.starter) $('starter-text').textContent = `Faucet down, or in a hurry? This new account can have ${S.fmtUsdc(BigInt(app.starter.amount))} test USDC from us.`;
  const amt = S.parseAmount($('load-amount').value, { min: S.MIN_LOAD, max: S.MAX_LOAD });
  const helperTxt = { online: 'The helper is online.', offline: 'The helper is offline, so loading is paused. It switches on by itself when the helper is back.', unreachable: 'Could not reach the helper. It will be tried again.', checking: 'Checking the helper.' }[app.helper];
  $('load-hint').textContent = amt.ok ? `Between 0.10 and 20 USDC. ${helperTxt}` : amt.error;
  $('load-math').textContent = amt.ok
    ? `You sign for ${S.fmtUsdc(amt.value)} USDC. The helper's fee is 0.01 USDC, set inside your signature. ${S.fmtUsdc(amt.value - S.HELPER_FEE)} USDC goes onto your card.`
    : '';
  let why = S.whyNot('load', v);
  if (!why && !amt.ok) why = amt.error;
  if (!why && v.usdc !== null && amt.value > v.usdc) why = `Your account holds ${S.fmtUsdc(v.usdc)} USDC, which is less than ${S.fmtUsdc(amt.value)}.`;
  $('load-btn').disabled = !!why || locked();
  $('load-why').textContent = st.pending?.kind === 'open' ? '' : why;

  // Step 4
  const sendWhy = S.whyNot('send', v);
  $('send-review').disabled = !!sendWhy || locked();
  $('fail-review').disabled = !!S.whyNot('fail', v) || locked();
  $('send-why').textContent = st.pending ? '' : sendWhy;

  // Step 5
  const wdWhy = S.whyNot('withdraw', v);
  $('wd-review').disabled = !!wdWhy || locked();
  $('wd-why').textContent = st.pending ? '' : wdWhy;
  for (const b of document.querySelectorAll('.preset')) b.disabled = locked();
}

function row(k, v, cls = '') {
  return el('div', { class: `line ${cls}` }, el('span', { class: 'k' }, k), el('span', { class: 'lead', 'aria-hidden': 'true' }), el('span', { class: 'v' }, v));
}

const memo = {};
const changed = (id, key) => { if (memo[id] === key) return false; memo[id] = key; return true; };

function renderPending() {
  const box = $('pending');
  const p = st.pending;
  const slow = p && Date.now() - p.startedAt > 600_000;
  if (!changed('pending', JSON.stringify([p?.hash, p?.stage, p?.kind, app.busy, slow]))) return;
  if (!p) { box.replaceChildren(); return; }
  const pv = p.hash ? S.pendingView(p) : p.stage === 'sending' && app.busy ? { tone: 'pending', label: 'Sending', title: 'Sending now', detail: 'Signing and submitting. Do not close this page yet.' } : S.pendingView(p);
  const kids = [
    el('div', { class: `entry pending tone-${pv.tone}` },
      el('p', { class: 'etitle' }, el('span', { class: 'badge' }, pv.label), ' ', p.summary ?? 'Action'),
      el('p', { class: 'edetail' }, pv.detail),
      p.hash ? el('p', { class: 'elink' }, el('span', { class: 'mono' }, S.shortAddr(p.hash)), ' ', txLink(p.hash)) : '',
    ),
  ];
  if ((!p.hash || slow) && !app.busy) {
    const b = el('button', { type: 'button', class: 'btn ghost sm' }, 'Dismiss');
    b.addEventListener('click', () => { st.pending = null; persist(); render(); });
    kids.push(el('p', {}, b, ' ', el('a', { href: `${S.EXPLORER}/address/${wallet.address}`, target: '_blank', rel: 'noopener noreferrer' }, 'Open this account on the explorer')));
  }
  box.replaceChildren(...kids);
}

function renderReceipts() {
  const ol = $('receipts');
  if (!changed('receipts', JSON.stringify([st.receipts.map((e) => e.hash), app.justPrinted, st.key]))) { $('receipts-empty').hidden = st.receipts.length > 0 || !!st.pending; return; }
  $('receipts-empty').hidden = st.receipts.length > 0 || !!st.pending;
  ol.replaceChildren(...st.receipts.map((e, i) => {
    const d = describeEntry(e);
    const lines = [];
    if (e.kind === 'starter') {
      lines.push(row('Received', `${S.fmtUsdc(e.amount)} USDC`));
    } else if (e.kind === 'open') {
      lines.push(row('Loaded', `${S.fmtUsdc(e.amount)} USDC`), row('Helper fee', '0.01 USDC'));
    } else {
      lines.push(
        row('USDC charged', `${S.fmtUsdc(e.usdcCharged)} USDC`),
        row('PROS you paid', e.senderProsPaid === null ? 'unknown' : S.fmtPros(e.senderProsPaid)),
        row('PROS before', S.fmtPros(e.senderProsBefore)),
        row('PROS after', S.fmtPros(e.senderProsAfter)),
      );
    }
    const body = el('div', { class: 'ebody' }, el('p', { class: 'edetail' }, d.detail), ...lines, el('p', { class: 'elink' }, el('span', { class: 'mono' }, S.shortAddr(e.hash)), ' ', txLink(e.hash)));
    const title = e.kind === 'open' ? 'Load credit' : e.kind === 'starter' ? 'Get starter USDC' : e.summary ?? 'Transaction';
    const li = el('li', { class: `entry tone-${d.tone}${e.hash === app.justPrinted ? ' printed' : ''}` },
      el('details', i === 0 ? { open: true } : {},
        el('summary', {}, el('span', { class: 'badge' }, d.label), ' ', el('span', { class: 'sum' }, title), ' ', el('time', {}, clock(e.at))),
        el('p', { class: 'etitle' }, d.title), body));
    return li;
  }));
}

function renderReview() {
  const r = app.review;
  const key = JSON.stringify([r?.kind, r?.at, r?.pv?.ok, locked()]);
  if (!changed('review', key)) return;
  for (const id of ['review-send', 'review-wd']) { $(id).hidden = true; $(id).replaceChildren(); }
  if (!r) return;
  const box = $(r.kind === 'withdraw' ? 'review-wd' : 'review-send');
  box.hidden = false;
  const { prep, pv } = r;
  const rows = [row('Action', r.summary), row('Fleet charge (quote)', `${S.fmtUsdc(prep.charge)} USDC`), row('Most you can be charged', `${S.fmtUsdc(prep.maxCharge)} USDC`), row('Network fee you pay', r.direct ? 'A little of your own PROS' : 'No PROS expected')];
  if (r.kind === 'withdraw' && app.acct.credit !== null) rows.push(row('You get back, about', `${S.fmtUsdc(app.acct.credit > prep.charge ? app.acct.credit - prep.charge : 0n)} USDC`));
  const problems = [...pv.reasons, ...pv.unknown];
  const go = el('button', { type: 'button', class: 'btn primary', id: 'review-go' }, r.kind === 'withdraw' ? 'Withdraw now' : r.kind === 'fail' ? 'Send the failing call' : 'Send now');
  go.disabled = !pv.ok || locked();
  go.addEventListener('click', confirmAction);
  const cancel = el('button', { type: 'button', class: 'btn ghost' }, 'Cancel');
  cancel.addEventListener('click', () => { app.review = null; render(); });
  box.replaceChildren(
    el('h3', {}, 'Check before you send'),
    r.kind === 'fail' ? el('p', { class: 'warnline' }, 'This call is built to fail. The charge still stands, which is the point of this test.') : '',
    ...rows,
    r.direct ? el('p', { class: 'hint' }, 'Fleet cannot cover the fee right now, so this account pays it directly.') : el('p', { class: 'hint' }, `Quote read at ${clock(r.at)}. The maximum is the quote plus 5%. Fleet never charges above it.`),
    problems.length ? el('ul', { class: 'problems' }, ...problems.map((p) => el('li', {}, S.plainReason(p)))) : '',
    el('div', { class: 'actions' }, go, cancel),
  );
}

function render() {
  renderCard(); renderVault(); renderSteps(); renderPending(); renderReceipts(); renderReview();
  $('acct-key').value = $('acct-keybox').hidden ? '' : st.key;
}

/* ---------- actions ---------- */
async function copy(text, btn, done = 'Copied') {
  const old = btn.textContent;
  try { await navigator.clipboard.writeText(text); } catch {
    const t = el('textarea', { style: 'position:fixed;opacity:0' }); t.value = text; document.body.append(t); t.select();
    try { document.execCommand('copy'); } finally { t.remove(); }
  }
  btn.textContent = done; live(done);
  setTimeout(() => { btn.textContent = old; }, 1800);
}

const bigToStr = (_, v) => (typeof v === 'bigint' ? v.toString() : v);

async function loadCredit() {
  if (locked()) return;
  const amt = S.parseAmount($('load-amount').value, { min: S.MIN_LOAD, max: S.MAX_LOAD });
  if (!amt.ok || S.whyNot('load', view()) || (app.acct.usdc !== null && amt.value > app.acct.usdc)) return;
  app.busy = true; render();
  let signed;
  try {
    signed = await F.signOpen(wallet, { amount: amt.value, helperFee: S.HELPER_FEE });
  } catch { app.busy = false; app.notice = 'Could not sign.'; render(); return; }
  st.pending = { kind: 'open', stage: 'sending', hash: null, startedAt: Date.now(), amount: amt.value, from: wallet.address, summary: `Load ${S.fmtUsdc(amt.value)} USDC` };
  persist(); render();
  try {
    const res = await fetch('/api/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(signed, bigToStr) });
    const j = await res.json().catch(() => null);
    if (j?.ok && j.hash) { st.pending.hash = j.hash; st.pending.stage = 'pending'; persist(); }
    else if (!j || j.code === 'submit_unknown' || j.code === 'internal') {
      // It may have been sent. Keep the record without a hash: shown as unknown, never resent.
    } else {
      st.pending = null; persist();
      $('load-why').textContent = j?.message ?? 'The helper did not accept this. Nothing was taken from your account.';
      live($('load-why').textContent);
      refreshHelper();
    }
  } catch {
    // The request may or may not have arrived. Leave the record without a hash: shown as unknown, never resent.
  }
  app.busy = false; render(); tick(true);
}

async function getStarter() {
  if (locked() || !app.starter?.available) return;
  app.busy = true; $('starter-why').textContent = '';
  st.pending = { kind: 'starter', stage: 'sending', hash: null, startedAt: Date.now(), amount: BigInt(app.starter.amount), from: wallet.address, summary: 'Get starter USDC' };
  persist(); render();
  try {
    const res = await fetch('/api/starter', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: wallet.address }) });
    const j = await res.json().catch(() => null);
    if (j?.ok && j.hash) { st.pending.hash = j.hash; st.pending.stage = 'pending'; persist(); }
    else if (j && j.code !== 'submit_unknown' && j.code !== 'internal') {
      st.pending = null; persist();
      $('starter-why').textContent = j.message; live(j.message); refreshHelper();
    }
  } catch { /* It may have been sent. Shown as unknown, never resent. */ }
  app.busy = false; render(); tick(true);
}

async function startReview(kind) {
  if (locked()) return;
  const v = view();
  const reason = S.whyNot(kind, v);
  if (reason) return;
  let call; let opts = {}; let summary;
  $('send-to-err').textContent = ''; $('send-amount-err').textContent = '';
  if (kind === 'send') {
    const to = S.parseRecipient($('send-to').value);
    const amt = S.parseAmount($('send-amount').value, { min: 1n });
    if (!to.ok) { $('send-to-err').textContent = to.error; $('send-to').focus(); return; }
    if (!amt.ok) { $('send-amount-err').textContent = amt.error; $('send-amount').focus(); return; }
    if (app.acct.usdc !== null && amt.value > app.acct.usdc) { $('send-amount-err').textContent = `Your account holds ${S.fmtUsdc(app.acct.usdc)} USDC.`; $('send-amount').focus(); return; }
    call = { from: wallet.address, to: F.ATLANTIC.usdc, data: usdcTransfer.encodeFunctionData('transfer', [to.value, amt.value]) };
    summary = `Send ${S.fmtUsdc(amt.value)} USDC to ${S.shortAddr(to.value)}`;
  } else if (kind === 'fail') {
    call = { from: wallet.address, to: REF_APP, data: refApp.encodeFunctionData('run', [0n]) };
    opts = { gasLimit: FAIL_GAS };
    summary = 'Call ReferenceApp run(0), built to fail';
  } else {
    call = { from: wallet.address, to: F.ATLANTIC.fleet, data: F.fleetIface.encodeFunctionData('withdraw', [F.MAX_UINT256]) };
    summary = 'Withdraw all remaining credit';
  }
  if (kind === 'withdraw' && S.canWithdrawDirect(v)) {
    app.review = { kind, direct: true, summary: 'Withdraw all remaining credit', at: Date.now(), prep: { charge: 0n, maxCharge: 0n }, pv: { ok: true, reasons: [], unknown: [] } };
    render(); $('review-go')?.focus();
    return;
  }
  app.busy = true; app.review = null; render();
  try {
    const prep = await F.prepare(chain.provider, F.ATLANTIC, call, opts);
    const pv = await F.preview(chain.provider, prep);
    app.review = { kind, prep, pv, summary, at: Date.now() };
  } catch {
    app.review = { kind, summary, at: Date.now(), prep: { charge: 0n, maxCharge: 0n }, pv: { ok: false, reasons: [], unknown: [{ code: 'UNKNOWN_QUOTE' }] } };
  }
  app.busy = false; render();
  $('review-go')?.focus();
}

async function confirmAction() {
  const r = app.review;
  if (!r || locked() || !r.pv.ok) return;
  app.busy = true; render(); // blocks a second click before anything async happens
  let prosBefore = null;
  try { prosBefore = await chain.getPros(wallet.address); } catch { /* recorded as unknown */ }
  st.pending = { kind: r.kind, stage: 'sending', hash: null, startedAt: Date.now(), from: wallet.address, prosBefore, value: r.prep.value ?? 0n, charge: r.prep.charge, maxCharge: r.prep.maxCharge, summary: r.summary, direct: !!r.direct };
  persist(); render();
  try {
    // The library broadcasts once and never resends. A 1 ms wait makes it hand back the hash straight away, and this page then watches for the receipt.
    const res = r.direct ? await F.withdraw(chain.provider, wallet, { sponsored: false }) : await F.send(chain.provider, wallet, r.prep, { timeoutMs: 1, pollMs: 1 });
    if (res.hash) { st.pending.hash = res.hash; st.pending.stage = 'pending'; persist(); }
  } catch (e) {
    if (e?.name === 'FleetRefused') {
      st.pending = null; persist(); app.review = null;
      app.review = { ...r, pv: e.preview, at: Date.now() };
    }
    // Any other error: it may or may not have been broadcast. Keep the record without a hash, show it as unknown, never resend.
  }
  app.busy = false; render(); tick(true);
}

/* ---------- wiring ---------- */
$('card-copy').addEventListener('click', (e) => copy(wallet.address, e.currentTarget));
$('acct-copy').addEventListener('click', (e) => copy(wallet.address, e.currentTarget));
$('fund-copy').addEventListener('click', (e) => copy(wallet.address, e.currentTarget));
$('acct-copykey').addEventListener('click', (e) => copy(st.key, e.currentTarget));
$('card-refresh').addEventListener('click', () => { if (!document.hidden) tick(true); });
$('acct-reveal').addEventListener('click', (e) => {
  const box = $('acct-keybox');
  box.hidden = !box.hidden;
  e.currentTarget.setAttribute('aria-expanded', String(!box.hidden));
  e.currentTarget.textContent = box.hidden ? 'Show key' : 'Hide key';
  render();
});
$('acct-delete').addEventListener('click', () => {
  const bits = [];
  const a = app.acct;
  if (a.credit > 0n) bits.push(`${S.fmtUsdc(a.credit)} USDC of credit on the Fleet card`);
  if (a.usdc > 0n) bits.push(`${S.fmtUsdc(a.usdc)} USDC in the account`);
  $('del-warn').textContent = (a.credit === null || a.usdc === null ? 'The balances could not be read, so this account may still hold USDC. Copy the key before deleting. ' : bits.length ? `This account still holds ${bits.join(' and ')}. Deleting the key gives up access to it. Withdraw it, or copy the key, before deleting. ` : 'This account holds no USDC right now. ')
    + (st.pending ? 'An action is still pending for it. ' : '');
  $('del-dialog').showModal();
});
$('del-cancel').addEventListener('click', () => $('del-dialog').close());
$('del-confirm').addEventListener('click', () => {
  $('del-dialog').close();
  store.wipe(); st = store.create(); wallet = new ethers.Wallet(st.key);
  app.acct = { usdc: null, credit: null, pros: null, at: null }; app.review = null; app.justPrinted = null;
  $('acct-keybox').hidden = true; $('acct-reveal').textContent = 'Show key'; $('acct-reveal').setAttribute('aria-expanded', 'false');
  live('Account deleted. A new one was created.');
  render(); tick(true);
});
for (const b of document.querySelectorAll('.preset')) b.addEventListener('click', () => { app.loadTouched = true; $('load-amount').value = b.dataset.v; render(); });
$('load-amount').addEventListener('input', () => { app.loadTouched = true; render(); });
$('load-btn').addEventListener('click', loadCredit);
$('send-review').addEventListener('click', () => startReview('send'));
$('fail-review').addEventListener('click', () => startReview('fail'));
$('wd-review').addEventListener('click', () => startReview('withdraw'));
$('starter-btn').addEventListener('click', getStarter);
$('send-amount').addEventListener('input', () => { app.sendTouched = true; });
$('send-back-btn').addEventListener('click', () => { $('send-to').value = app.starter.helper; $('send-to').dispatchEvent(new Event('input')); });
for (const id of ['send-to', 'send-amount']) $(id).addEventListener('input', () => { if (app.review && app.review.kind === 'send') { app.review = null; render(); } });

render();
tick(true);
