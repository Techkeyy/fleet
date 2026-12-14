// SPDX-License-Identifier: Apache-2.0
// localStorage for the testnet-only account, the pending action and the receipt lines.
import { ethers } from 'ethers';

const KEY = 'fleet.web.v1';

const replacer = (_, v) => (typeof v === 'bigint' ? { $big: v.toString() } : v);
const reviver = (_, v) => (v && typeof v === 'object' && '$big' in v ? BigInt(v.$big) : v);

export function load(storage = globalThis.localStorage) {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw, reviver);
    if (!s?.key || !ethers.isHexString(s.key, 32)) return null;
    return { key: s.key, pending: s.pending ?? null, receipts: Array.isArray(s.receipts) ? s.receipts : [] };
  } catch { return null; }
}

export function save(state, storage = globalThis.localStorage) {
  storage.setItem(KEY, JSON.stringify({ key: state.key, pending: state.pending ?? null, receipts: (state.receipts ?? []).slice(0, 20) }, replacer));
}

export function wipe(storage = globalThis.localStorage) { storage.removeItem(KEY); }

export function create(storage = globalThis.localStorage) {
  const state = { key: ethers.Wallet.createRandom().privateKey, pending: null, receipts: [] };
  save(state, storage);
  return state;
}
