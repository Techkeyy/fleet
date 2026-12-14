// SPDX-License-Identifier: Apache-2.0
// Chain access for the page: a rate-guarded provider and read-only helpers. All Fleet logic comes from the client library.
import { ethers } from 'ethers';
import { ATLANTIC, fleetIface, registryIface, usdcIface, balance as fleetBalance } from '../../client/src/fleet.js';
import { RequestBudget } from './steps.js';

export const budget = new RequestBudget(400, 300_000);

class GuardedProvider extends ethers.JsonRpcProvider {
  async _send(payload) {
    if (!budget.tryTake()) {
      const e = new Error('rate guard');
      e.code = 'RATE_GUARD';
      throw e;
    }
    return super._send(payload);
  }
}

export const provider = new GuardedProvider(ATLANTIC.rpc, ATLANTIC.chainId, { staticNetwork: true, batchMaxCount: 1 });

async function call(iface, to, fn, args) {
  const out = await provider.call({ to, data: iface.encodeFunctionData(fn, args) });
  return iface.decodeFunctionResult(fn, out)[0];
}

const settle = async (p) => { try { return await p; } catch { return null; } };

/** The account's own numbers. Each is null when its read failed, never a made-up zero. */
export async function readAccount(addr) {
  const [usdc, acct, pros] = await Promise.all([
    settle(call(usdcIface, ATLANTIC.usdc, 'balanceOf', [addr])),
    settle(fleetBalance(provider, addr, ATLANTIC)),
    settle(provider.getBalance(addr)),
  ]);
  return { usdc, credit: acct ? acct.credit : null, pros, at: Date.now() };
}

/** Fleet's fuel tank, read straight from the registry. */
export async function readVault() {
  const [locked, wd, cap, price] = await Promise.all([
    settle(call(registryIface, ATLANTIC.registry, 'lockedBalanceOf', [ATLANTIC.fleet])),
    settle(provider.call({ to: ATLANTIC.registry, data: registryIface.encodeFunctionData('withdrawalOf', [ATLANTIC.fleet]) })
      .then((o) => registryIface.decodeFunctionResult('withdrawalOf', o)[0])),
    settle(call(registryIface, ATLANTIC.registry, 'maxGasPriceOf', [ATLANTIC.fleet])),
    settle(call(fleetIface, ATLANTIC.fleet, 'price', [])),
  ]);
  return { locked, exitPending: wd, cap, price };
}

export const getReceipt = (hash) => provider.send('eth_getTransactionReceipt', [hash]);
export const getPros = (addr) => provider.getBalance(addr);
