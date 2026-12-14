// SPDX-License-Identifier: Apache-2.0
// Pure numbers behind the pump and the two-tank simulation. Mirrors Fleet.quote() and Fleet.refill().
export const GWEI = 1_000_000_000n;
export const MARGIN_BPS = 1000n;
export const BONUS_BPS = 500n;
const SCALE = 10n ** 18n * 10_000n;

/** Fleet.quote(): worst-case PROS cost at `price` plus 10%, rounded up. USDC units (6 decimals). */
export function quoteUsdc(gas, feePerGas, price) {
  const n = BigInt(gas) * BigInt(feePerGas) * BigInt(price) * (10_000n + MARGIN_BPS);
  return n / SCALE + (n % SCALE === 0n ? 0n : 1n);
}

/** PROS (wei) that `usdc` units buy from a refiller at price plus 5%. */
export const refillPros = (usdc, price) => (BigInt(usdc) * SCALE) / (BigInt(price) * (10_000n + BONUS_BPS));

export const TANK = 50n * 10n ** 18n; // each simulated tank starts with 50 PROS
export const BATCH = 10_000n; // calls per click
export const BATCH_GAS = 500_000n; // gas reserved and, worst case, used by each call
export const BATCH_PROS = BATCH * BATCH_GAS * GWEI; // 5 PROS

export const newSim = () => ({ plain: TANK, fleet: TANK, till: 0n });

/** One click: both tanks pay for the calls, whether they work or fail. Only Fleet takes USDC for it. */
export function simSend(s, price) {
  const n = { ...s };
  n.plain = s.plain > BATCH_PROS ? s.plain - BATCH_PROS : 0n;
  if (s.fleet >= BATCH_PROS) {
    n.fleet = s.fleet - BATCH_PROS;
    n.till = s.till + quoteUsdc(BATCH_GAS * BATCH, GWEI, price);
  }
  return n;
}

/** Someone sells PROS to Fleet for everything in the till. */
export const simRefill = (s, price) => ({ ...s, fleet: s.fleet + refillPros(s.till, price), till: 0n });
