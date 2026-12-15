// SPDX-License-Identifier: Apache-2.0
// The front page. It only reads the chain: Fleet's live price and whether its tank can pay. The app itself is app.html.
import './style.css';
import * as chain from './chain.js';
import * as S from './steps.js';
import * as scene from './scene-home.js';

if (location.hash === '#station') location.replace('/app#use'); // links shared before the app had its own page

async function refresh() {
  if (document.hidden) return;
  const facts = await chain.readVault();
  scene.setPrice(facts.price);
  scene.setLamp(S.classifyVault(facts));
}
refresh();
setInterval(refresh, 60_000);
document.addEventListener('visibilitychange', refresh);
