// SPDX-License-Identifier: Apache-2.0
// Everything that moves: the pump, the hose, the tanks, the gauge, the loop map and the scroll reveals.
// No wallet or transaction logic lives here.
import * as M from './math.js';

const $ = (id) => document.getElementById(id);
const all = (sel, root = document) => [...root.querySelectorAll(sel)];
const anim = !matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window;
if (anim) document.documentElement.classList.add('anim');

let price = 620_000n; // replaced by the contract's live price once it is read
const dec = (v, unit, places) => {
  const n = BigInt(v) / 10n ** BigInt(unit - places);
  const s = n.toString().padStart(places + 1, '0');
  return `${s.slice(0, -places)}.${s.slice(-places)}`;
};

/* ---------- rolling number drums ---------- */
const STRIP = '0123456789'.split('').map((d) => `<i>${d}</i>`).join('');
function drum(el, text) {
  if (el.dataset.v === text) return;
  if (el.dataset.v?.length !== text.length) {
    el.innerHTML = `<span class="sr"></span>${[...text].map((c) => (/\d/.test(c) ? `<span class="dg" aria-hidden="true"><span class="st">${STRIP}</span></span>` : `<span class="pt" aria-hidden="true">${c}</span>`)).join('')}`;
    void el.offsetWidth; // lets the fresh digits roll from zero
  }
  el.dataset.v = text;
  el.querySelector('.sr').textContent = text;
  const digits = [...text].filter((c) => /\d/.test(c));
  all('.st', el).forEach((s, i) => { s.style.transform = `translateY(-${digits[i] * 10}%)`; s.style.transitionDelay = `${(digits.length - i) * 25}ms`; });
}

/* ---------- the pump ---------- */
const pump = $('pump'); const range = $('gas-range');
let flowTimer;
function setGas(gas, flow = true) {
  range.value = gas;
  range.style.setProperty('--p', `${((gas - range.min) / (range.max - range.min)) * 100}%`);
  drum($('drum-sale'), dec(M.quoteUsdc(gas, M.GWEI, price), 6, 6));
  drum($('drum-gas'), String(gas).padStart(7, '0'));
  all('.grade').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.gas === +gas)));
  if (!flow) return;
  pump.classList.add('flow');
  clearTimeout(flowTimer); flowTimer = setTimeout(() => pump.classList.remove('flow'), 1100);
}
all('.grade').forEach((b) => b.addEventListener('click', () => setGas(+b.dataset.gas)));
range.addEventListener('input', () => setGas(+range.value));

/** The contract's live price, in USDC units per PROS. */
export function setPrice(p) {
  if (!p) return;
  price = BigInt(p);
  drum($('drum-price'), dec(price, 6, 4));
  setGas(+range.value, false);
}

/* The nozzle hangs on the hose and leans towards the pointer. */
const hose = $('hose'); const nozzle = $('nozzle');
const nz = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, hx: 0, hy: 0, ax: 0, ay: 0, run: false };
function measureHose() {
  const box = hose.getBoundingClientRect(); const face = pump.querySelector('.pump-face').getBoundingClientRect();
  hose.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
  nz.ax = face.right - box.left; nz.ay = face.top - box.top + 44;
  nz.hx = Math.min(nz.ax + 92, box.width - 58); nz.hy = face.top - box.top + face.height * 0.5;
  if (!nz.run) { nz.x = nz.tx = nz.hx; nz.y = nz.ty = nz.hy; drawHose(); }
}
function drawHose() {
  const ex = nz.x + 45; const ey = nz.y + 34; // end of the grip
  const sag = Math.max(ey, nz.ay) + 190;
  const d = `M${nz.ax} ${nz.ay}C${nz.ax + 70} ${nz.ay + 10} ${nz.ax + 10} ${sag} ${(nz.ax + ex) / 2 + 6} ${sag - 40}S${ex + 2} ${ey + 70} ${ex} ${ey}`;
  for (const id of ['hose-a', 'hose-b', 'hose-c']) $(id).setAttribute('d', d);
  nozzle.setAttribute('transform', `translate(${nz.x} ${nz.y}) rotate(${Math.max(-16, Math.min(16, (nz.x - nz.hx) * 0.25 + nz.vx * 1.4))})`);
}
function spring() {
  nz.vx = (nz.vx + (nz.tx - nz.x) * 0.06) * 0.82; nz.vy = (nz.vy + (nz.ty - nz.y) * 0.06) * 0.82;
  nz.x += nz.vx; nz.y += nz.vy; drawHose();
  if (Math.abs(nz.vx) + Math.abs(nz.vy) + Math.abs(nz.tx - nz.x) + Math.abs(nz.ty - nz.y) < 0.15) { nz.run = false; return; }
  requestAnimationFrame(spring);
}
const wake = () => { if (!nz.run) { nz.run = true; requestAnimationFrame(spring); } };
if (anim && matchMedia('(hover: hover)').matches) {
  const hero = $('top');
  hero.addEventListener('pointermove', (e) => {
    const b = hose.getBoundingClientRect();
    const clamp = (v, m) => Math.max(-m, Math.min(m, v));
    nz.tx = nz.hx + clamp((e.clientX - b.left - nz.hx) * 0.12, 26); nz.ty = nz.hy + clamp((e.clientY - b.top - nz.hy) * 0.16, 44);
    wake();
  });
  hero.addEventListener('pointerleave', () => { nz.tx = nz.hx; nz.ty = nz.hy; wake(); });
}
addEventListener('resize', () => { measureHose(); drive(); });
document.fonts?.ready.then(() => { measureHose(); drive(); });

/* ---------- two tanks ---------- */
let sim = M.newSim();
const TOP = 46; const BOTTOM = 196;
function setLevel(box, wei) {
  const part = Math.min(1, Number(wei) / Number(M.TANK) * 0.94);
  box.querySelector('.fluid').style.transform = `translateY(${wei === 0n ? BOTTOM + 14 : BOTTOM - part * (BOTTOM - TOP)}px)`;
  box.querySelector('.lv').textContent = dec(wei, 18, 2);
  box.classList.toggle('empty', wei === 0n);
}
function drawSim(say) {
  setLevel($('tank-plain'), sim.plain); setLevel($('tank-fleet'), sim.fleet);
  $('till').textContent = dec(sim.till, 6, 2);
  $('sim-refill').disabled = sim.till === 0n;
  $('sim-bad').disabled = $('sim-good').disabled = sim.plain === 0n && sim.fleet === 0n;
  if (say) $('sim-say').textContent = say;
}
function send(failed) {
  const was = sim; sim = M.simSend(sim, price);
  const took = sim.till - was.till;
  all('.tank').forEach((t) => { t.classList.remove('hit'); void t.getBoundingClientRect(); if (failed) t.classList.add('hit'); });
  const got = took ? `Fleet charged ${dec(took, 6, 2)} USDC for ${failed ? 'failing calls' : 'the same work'}.` : 'Fleet is out of PROS too, so it stopped paying and stopped charging.';
  drawSim(sim.plain === 0n ? `The sponsor with no charge is empty and has nothing to refill with. ${took ? `Fleet holds ${dec(sim.till, 6, 2)} USDC.` : got}` : `Both tanks paid ${dec(M.BATCH_PROS, 18, 2)} PROS. ${got}`);
}
$('sim-bad').addEventListener('click', () => send(true));
$('sim-good').addEventListener('click', () => send(false));
$('sim-reset').addEventListener('click', () => { sim = M.newSim(); drawSim('Both tanks start with 50 PROS. Send some failing calls.'); });
$('sim-refill').addEventListener('click', () => {
  const spent = sim.till; sim = M.simRefill(sim, price);
  drawSim(`Fleet bought ${dec(M.refillPros(spent, price), 18, 2)} PROS with ${dec(spent, 6, 2)} USDC. Its tank now holds ${dec(sim.fleet, 18, 2)} PROS.`);
});

/* ---------- the live gauge ---------- */
const trim = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
/** facts: { locked, cap } in wei, or null when unread. `min` is the level the network requires. Half of the dial is that level. */
export function setGauge(facts, min, vault) {
  const known = typeof facts.locked === 'bigint' && typeof facts.cap === 'bigint' && min > 0n;
  const part = known ? Math.min(1, Number(facts.locked) / Number(min) / 2) : 0;
  $('needle').style.transform = `rotate(${-84 + part * 168}deg)`;
  $('tank-now').textContent = typeof facts.locked === 'bigint' ? `${trim(dec(facts.locked, 18, 4))} PROS` : 'unknown';
  $('tank-min').textContent = known ? `Needs ${trim(dec(min, 18, 2))} PROS before it can pay fees` : 'Could not read the chain. Trying again.';
  $('lamp').dataset.on = vault.canSponsor ? 'yes' : vault.state === 'unknown' ? 'unknown' : 'no';
  $('lamp-t').textContent = vault.canSponsor ? 'Open' : vault.state === 'unknown' ? 'Tank unread' : vault.state === 'empty' ? 'Tank empty' : 'Paused';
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

/* ---------- the loop map ---------- */
const LEGS = [[120, 96, 520, 96, 'USDC'], [520, 96, 520, 344, 'USDC'], [520, 344, 120, 344, 'PROS'], [120, 344, 120, 96, 'PROS']];
const items = all('#loopsteps button'); const nodes = all('#loopmap .node'); const legs = all('#loopmap .legs path');
let leg = -1; let legStart = 0; let auto = anim; let mapOn = false; let raf = 0;
function setLeg(i) {
  leg = i; legStart = performance.now();
  items.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
  nodes.forEach((n, k) => n.classList.toggle('on', k === i || k === (i + 1) % 4));
  legs.forEach((p, k) => p.classList.toggle('on', k === i));
  $('cargo').classList.toggle('pros', i > 1); $('cargo-t').textContent = LEGS[i][4];
  if (!anim) moveCargo(0.5);
}
function moveCargo(t) {
  const [x1, y1, x2, y2] = LEGS[leg]; const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  $('cargo').setAttribute('transform', `translate(${x1 + (x2 - x1) * e} ${y1 + (y2 - y1) * e})`);
}
function loop(ts) {
  const t = (ts - legStart) / 1900;
  moveCargo(Math.max(0, Math.min(1, t)));
  if (t > 1.5) setLeg(auto ? (leg + 1) % 4 : leg);
  raf = mapOn ? requestAnimationFrame(loop) : 0;
}
items.forEach((b, i) => b.addEventListener('click', () => { auto = false; setLeg(i); }));
setLeg(0);

/* ---------- scroll: the tanker, reveals, headlines ---------- */
const truck = $('truck');
let queued = false;
function drive() {
  queued = false;
  const max = document.documentElement.scrollHeight - innerHeight;
  const p = max > 0 ? Math.min(1, scrollY / max) : 0;
  const from = document.querySelector('.brand').getBoundingClientRect().right + 18; const to = document.querySelector('.top nav').getBoundingClientRect().left - 74;
  truck.hidden = to - from < 90; // no road between the logo and the menu on small screens
  truck.style.setProperty('--x', `${from + p * (to - from)}px`); truck.style.setProperty('--r', `${scrollY * 0.9}deg`);
}
addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(drive); } }, { passive: true });

function splitWords(node, ctr) {
  for (const c of [...node.childNodes]) {
    if (c.nodeType === 1) { splitWords(c, ctr); continue; }
    if (c.nodeType !== 3) continue;
    const frag = document.createDocumentFragment();
    for (const t of c.nodeValue.split(/(\s+)/)) {
      if (!t) continue;
      if (/^\s+$/.test(t)) { frag.append(' '); continue; }
      const w = document.createElement('span'); const i = document.createElement('span');
      w.className = 'w'; w.setAttribute('aria-hidden', 'true'); i.className = 'wi'; i.textContent = t; i.style.setProperty('--k', ctr.n++);
      w.append(i); frag.append(w);
    }
    c.replaceWith(frag);
  }
}
if (anim) {
  for (const h of all('.split')) {
    const text = h.textContent.trim(); splitWords(h, { n: 0 });
    const sr = document.createElement('span'); sr.className = 'sr'; sr.textContent = text; h.prepend(sr);
  }
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    io.unobserve(e.target); e.target.classList.add('in');
    for (const n of all('[data-count]', e.target)) {
      const to = +n.dataset.count; const t0 = performance.now();
      const step = (ts) => { const p = Math.min(1, Math.max(0, (ts - t0) / 1300)); n.textContent = Math.round(to * (1 - (1 - p) ** 3)); if (p < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    }
  }), { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
  all('.split, .stamp, .fade').forEach((n) => io.observe(n));
  new IntersectionObserver((es) => {
    mapOn = es[0].isIntersecting;
    if (mapOn && !raf) { legStart = performance.now(); raf = requestAnimationFrame(loop); }
  }, { threshold: 0.2 }).observe($('loopmap'));
}

for (const b of all('.copy')) {
  b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } catch { b.textContent = 'Press Ctrl+C'; }
    setTimeout(() => { b.textContent = 'Copy'; }, 1600);
  });
}

setPrice(price); drawSim(); measureHose(); drive();
