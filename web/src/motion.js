// SPDX-License-Identifier: Apache-2.0
// Shared by both pages: small DOM helpers, number formatting, the header tanker and the scroll reveals.
export const $ = (id) => document.getElementById(id);
export const all = (sel, root = document) => [...root.querySelectorAll(sel)];
export const anim = !matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window;
if (anim) document.documentElement.classList.add('anim');

export const dec = (v, unit, places) => {
  const n = BigInt(v) / 10n ** BigInt(unit - places);
  const s = n.toString().padStart(places + 1, '0');
  return `${s.slice(0, -places)}.${s.slice(-places)}`;
};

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
}
addEventListener('resize', drive);
document.fonts?.ready.then(drive);
drive();
