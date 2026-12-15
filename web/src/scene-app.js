// SPDX-License-Identifier: Apache-2.0
// The app page: the toll road, the live gauge, the five stops and the card tilt. No wallet logic lives here.
import { $, all, anim, dec } from './motion.js';

/* ---------- the toll road ---------- */
// go: the truck gets past the gate. Keep every line true for what Fleet does today.
const CASES = {
  send: {
    dest: 'Friend',
    off: { go: false, h: 'Stopped at the gate.', p: 'You have 50 USDC and want to send 5 to a friend. You have no PROS for the network fee, so your USDC cannot move.', fee: 'Nobody', need: 'Yes', pay: 'Nothing, it never left' },
    on: { go: true, h: 'Your friend gets 5 USDC.', p: 'Fleet pays the PROS fee at the gate and takes a small USDC charge from your card. You never touch PROS.', fee: 'Fleet', need: 'No', pay: 'A small USDC charge' },
  },
  app: {
    dest: 'App',
    off: { go: false, h: 'You cannot use the app.', p: 'Each action in a Pharos app needs its own network fee in PROS, and you only have USDC.', fee: 'Nobody', need: 'Yes', pay: 'Nothing, it never left' },
    on: { go: true, h: 'The app works, paid in USDC.', p: 'A wallet or app can build Fleet in to pay the fee the same way. The page you are on only sends USDC, so you can see how it works.', fee: 'Fleet', need: 'No', pay: 'A small USDC charge' },
  },
  fail: {
    dest: 'App',
    off: { go: true, bad: true, h: 'It failed, and you still paid.', p: 'The app said no. The network did the work anyway, so it keeps the fee you paid in PROS.', fee: 'You', need: 'Yes', pay: 'The fee, in PROS' },
    on: { go: true, bad: true, h: 'It failed, and your card is charged.', p: 'Fleet paid the PROS fee, so it still takes its USDC charge. It is never more than the maximum you saw before you confirmed.', fee: 'Fleet', need: 'No', pay: 'A small USDC charge' },
  },
  pros: {
    dest: 'Friend',
    off: { go: true, h: 'You do not need Fleet here.', p: 'To send PROS, you must already have PROS. You can pay the fee with a little of it.', fee: 'You', need: 'Yes, you have it', pay: 'The fee, in PROS' },
    on: { go: true, h: 'Fleet adds little here.', p: 'Fleet is for people who hold USDC and no PROS. If you already have PROS, paying the fee yourself is simpler.', fee: 'Fleet', need: 'Only what you send', pay: 'A small USDC charge' },
  },
};
const toll = $('toll'); const trip = { name: 'send', mode: 'off' }; let drop;
function drawToll() {
  const c = CASES[trip.name]; const s = c[trip.mode];
  all('[data-case]', toll).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.case === trip.name)));
  all('[data-mode]', toll).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === trip.mode)));
  $('tm-dest').textContent = c.dest;
  $('toll-h').textContent = s.h; $('toll-p').textContent = s.p;
  $('toll-fee').textContent = s.fee; $('toll-need').textContent = s.need; $('toll-pay').textContent = s.pay;
  // Put the truck back at the start, then let it drive.
  toll.classList.remove('go', 'stuck', 'bad'); void toll.offsetWidth;
  clearTimeout(drop);
  drop = setTimeout(() => toll.classList.add(s.go ? 'go' : 'stuck', ...(s.bad ? ['bad'] : [])), anim ? 60 : 0);
}
all('[data-case]', toll).forEach((b) => b.addEventListener('click', () => { trip.name = b.dataset.case; drawToll(); }));
all('[data-mode]', toll).forEach((b) => b.addEventListener('click', () => { trip.mode = b.dataset.mode; drawToll(); }));
drawToll();

/* ---------- the live gauge ---------- */
const trim = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
/** facts: { locked, cap } in wei, or null when unread. `min` is the level the network requires. Half of the dial is that level. */
export function setGauge(facts, min) {
  const known = typeof facts.locked === 'bigint' && typeof facts.cap === 'bigint' && min > 0n;
  const part = known ? Math.min(1, Number(facts.locked) / Number(min) / 2) : 0;
  $('needle').style.transform = `rotate(${-84 + part * 168}deg)`;
  $('tank-now').textContent = typeof facts.locked === 'bigint' ? `${trim(dec(facts.locked, 18, 4))} PROS` : 'unknown';
  $('tank-min').textContent = known ? `Needs ${trim(dec(min, 18, 2))} PROS before it can pay fees` : 'Could not read the chain. Trying again.';
}

/* ---------- the station route ---------- */
let picked = null; let shown = ''; let derived = '';
/** Shows one step at a time. A step the person picked stays open until the journey itself moves on. */
export function showStep(current) {
  if (current && current !== derived) { derived = current; picked = null; }
  const now = picked ?? derived;
  all('.route button').forEach((b) => { b.dataset.state = $(`step-${b.dataset.go}`).dataset.state; b.setAttribute('aria-pressed', String(b.dataset.go === now)); });
  if (now === shown) return;
  shown = now;
  all('.step').forEach((s) => { s.hidden = s.id !== `step-${now}`; });
}
all('.route button').forEach((b) => b.addEventListener('click', () => { picked = b.dataset.go; showStep(); }));

/* The card tilts towards the pointer. */
const card = $('card');
if (anim && matchMedia('(hover: hover)').matches) {
  card.addEventListener('pointermove', (e) => {
    const r = card.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width; const y = (e.clientY - r.top) / r.height;
    card.style.setProperty('--rx', `${(0.5 - y) * 9}deg`); card.style.setProperty('--ry', `${(x - 0.5) * 11}deg`); card.style.setProperty('--sx', `${x * 100}%`);
  });
  card.addEventListener('pointerleave', () => { card.style.setProperty('--rx', '0deg'); card.style.setProperty('--ry', '0deg'); });
}
