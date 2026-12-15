// SPDX-License-Identifier: Apache-2.0
// The front page: the pump, the hose, the two tanks and the loop map.
import * as M from './math.js';
import { $, all, anim, dec } from './motion.js';

let price = 620_000n; // replaced by the contract's live price once it is read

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
addEventListener('resize', measureHose);
document.fonts?.ready.then(measureHose);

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
  const got = took ? `Fleet charged ${dec(took, 6, 2)} USDC for ${failed ? 'failed transactions' : 'the same work'}.` : 'Fleet is out of PROS too, so it stopped paying and stopped charging.';
  drawSim(sim.plain === 0n ? `The free service is empty and has nothing to refill with. ${took ? `Fleet holds ${dec(sim.till, 6, 2)} USDC.` : got}` : `Both tanks paid ${dec(M.BATCH_PROS, 18, 2)} PROS. ${got}`);
}
$('sim-bad').addEventListener('click', () => send(true));
$('sim-good').addEventListener('click', () => send(false));
$('sim-reset').addEventListener('click', () => { sim = M.newSim(); drawSim('Both tanks start with 50 PROS. Send some that fail.'); });
$('sim-refill').addEventListener('click', () => {
  const spent = sim.till; sim = M.simRefill(sim, price);
  drawSim(`Fleet bought ${dec(M.refillPros(spent, price), 18, 2)} PROS with ${dec(spent, 6, 2)} USDC. Its tank now holds ${dec(sim.fleet, 18, 2)} PROS.`);
});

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
if (anim) {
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

/** The pump's light: can Fleet pay fees right now? */
export function setLamp(vault) {
  $('lamp').dataset.on = vault.canSponsor ? 'yes' : vault.state === 'unknown' ? 'unknown' : 'no';
  $('lamp-t').textContent = vault.canSponsor ? 'Open' : vault.state === 'unknown' ? 'Tank unread' : vault.state === 'empty' ? 'Tank empty' : 'Paused';
}

setPrice(price); drawSim(); measureHose();
