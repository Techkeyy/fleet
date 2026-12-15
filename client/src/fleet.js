// SPDX-License-Identifier: Apache-2.0
// Fleet client library. Works in Node 20+ and browsers: no Node-only imports here.
// `provider` is anything with call(tx), getBalance(addr), getTransactionCount(addr, tag),
// estimateGas(tx), send(method, params) (an ethers JsonRpcProvider qualifies).
import { ethers } from 'ethers';
import { signSponsoredTransaction, WILLPAY_SIGNATURE } from './sponsored_tx.js';

export const ATLANTIC = Object.freeze({
  chainId: 688689,
  rpc: 'https://atlantic.dplabs-internal.com',
  fleet: '0x9DAA8C46A7E701c6c27D0fF81420E2b9dfe2F84B',
  registry: '0x6971878d08a820dcd2ac83a879752788ade4f6c5',
  usdc: '0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B',
});

export const GWEI = 1_000_000_000n;
/** Pharos rejects a payer whose vault is below max block gas x its price cap. Atlantic has no getter for it;
 * the kit documents about 200 PROS at 10 gwei, which is 20 billion gas. */
export const WATER_LEVEL_GAS = 20_000_000_000n;
export const DEFAULTS = Object.freeze({
  maxFeePerGas: GWEI, // base fee on Atlantic
  willPayGas: 30_000n, // room for the willPay call (two slot reads, one write, one log). Users pay for reserved gas, so keep it tight.
  estimateBufferBps: 12000n, // kit's +20%
  slackBps: 500n, // signed maximum = quote + 5%
  validForSeconds: 3600,
});

const FLEET_ABI = [
  'function quote(uint64 gasLimit, uint128 maxFeePerGas) view returns (uint256)',
  'function accounts(address) view returns (uint128 credit, uint128 spent)',
  'function price() view returns (uint64)',
  'function earned() view returns (uint256)',
  'function open(address user, uint256 amount, uint256 helperFee, uint256 validAfter, uint256 validBefore, bytes32 salt, uint8 v, bytes32 r, bytes32 s) payable',
  'function withdraw(uint256 amount)',
  'function refill(address[] users, uint256 minUsdcOut) payable',
  'function supportsInterface(bytes4) view returns (bool)',
  `function ${WILLPAY_SIGNATURE} returns (bool)`,
  'event Charged(address indexed sender, uint256 charge, uint64 gasLimit, uint256 maxFeePerGas)',
];
const REGISTRY_ABI = [
  'function lockedBalanceOf(address) view returns (uint256)',
  'function maxGasPriceOf(address) view returns (uint256)',
  'function withdrawalOf(address) view returns (uint256 amount, uint256 readyBlock)',
];
const USDC_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function DOMAIN_SEPARATOR() view returns (bytes32)',
];
export const fleetIface = new ethers.Interface(FLEET_ABI);
export const registryIface = new ethers.Interface(REGISTRY_ABI);
export const usdcIface = new ethers.Interface(USDC_ABI);

export const MAX_UINT256 = (1n << 256n) - 1n;
export const parseUsdc = (s) => ethers.parseUnits(String(s), 6);
export const formatUsdc = (n) => ethers.formatUnits(n, 6);

async function read(provider, iface, to, fn, args = [], from) {
  const data = iface.encodeFunctionData(fn, args);
  const out = await provider.call({ to, data, ...(from ? { from } : {}) });
  return iface.decodeFunctionResult(fn, out);
}

function usdcDomain(cfg) {
  return { name: 'USDC', version: '2', chainId: cfg.chainId, verifyingContract: cfg.usdc };
}
const RWA_TYPES = {
  ReceiveWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
};

/** Sign a USDC ReceiveWithAuthorization to Fleet. The nonce commits to the helper fee. `signer` needs signTypedData and address. */
export async function signOpen(signer, { amount, helperFee = 0n, validAfter = 0n, validBefore, salt }, cfg = ATLANTIC) {
  amount = BigInt(amount);
  helperFee = BigInt(helperFee);
  if (helperFee > amount) throw new Error('helperFee exceeds amount');
  const user = ethers.getAddress(signer.address ?? (await signer.getAddress()));
  salt = salt ?? ethers.hexlify(ethers.randomBytes(32));
  validBefore = BigInt(validBefore ?? Math.floor(Date.now() / 1000) + DEFAULTS.validForSeconds);
  const nonce = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['address', 'uint256', 'bytes32'], [user, helperFee, salt]));
  const message = { from: user, to: cfg.fleet, value: amount, validAfter: BigInt(validAfter), validBefore, nonce };
  const sig = ethers.Signature.from(await signer.signTypedData(usdcDomain(cfg), RWA_TYPES, message));
  return {
    user, amount, helperFee, validAfter: BigInt(validAfter), validBefore, salt,
    v: sig.v, r: sig.r, s: sig.s,
  };
}

/** Is the address "activated"? Assumed: it has PROS or has sent a transaction. */
export async function isActivated(provider, addr) {
  const [bal, n] = await Promise.all([provider.getBalance(addr), provider.getTransactionCount(addr)]);
  return bal > 0n || n > 0;
}

/** A helper submits a signed open. Forwards 1 wei when the fee is above 0 or the user is not activated. */
export async function submitOpen(helperSigner, open, cfg = ATLANTIC) {
  const provider = helperSigner.provider;
  const forward = open.helperFee > 0n || !(await isActivated(provider, open.user));
  const data = fleetIface.encodeFunctionData('open', [
    open.user, open.amount, open.helperFee, open.validAfter, open.validBefore, open.salt, open.v, open.r, open.s,
  ]);
  const tx = await helperSigner.sendTransaction({ to: cfg.fleet, data, value: forward ? 1n : 0n });
  return { hash: tx.hash, forwardedWei: forward ? 1n : 0n, wait: () => tx.wait() };
}

export async function quote(provider, gasLimit, maxFeePerGas = DEFAULTS.maxFeePerGas, cfg = ATLANTIC) {
  return (await read(provider, fleetIface, cfg.fleet, 'quote', [gasLimit, maxFeePerGas]))[0];
}

export async function balance(provider, user, cfg = ATLANTIC) {
  const [credit, spent] = await read(provider, fleetIface, cfg.fleet, 'accounts', [user]);
  return { credit, spent };
}

/** Size a sponsored call. Pass gasLimit to skip estimation (then nothing is added to it). */
export async function prepare(provider, cfg, call, opts = {}) {
  cfg = cfg ?? ATLANTIC;
  const o = { ...DEFAULTS, ...opts };
  const { from, to, data = '0x', value = 0n } = call;
  let gasLimit = o.gasLimit !== undefined ? BigInt(o.gasLimit) : undefined;
  let estimatedGas = null;
  if (gasLimit === undefined) {
    estimatedGas = BigInt(await provider.estimateGas({ from, to, data, value }));
    gasLimit = (estimatedGas * BigInt(o.estimateBufferBps) + 9999n) / 10000n + BigInt(o.willPayGas);
  }
  const maxFeePerGas = BigInt(o.maxFeePerGas);
  const charge = await quote(provider, gasLimit, maxFeePerGas, cfg);
  const maxCharge = (charge * (10000n + BigInt(o.slackBps)) + 9999n) / 10000n;
  return {
    cfg, from: ethers.getAddress(from), to, data, value: BigInt(value),
    gasLimit, estimatedGas, maxFeePerGas, maxPriorityFeePerGas: BigInt(o.tipPerGas ?? 0n),
    charge, maxCharge,
    payerData: ethers.AbiCoder.defaultAbiCoder().encode(['uint256'], [maxCharge]),
  };
}

const R = {
  NOT_ACTIVATED: 'Account not activated: it has no PROS and has never sent a transaction. Open with 1 wei forwarded, or send it a little PROS.',
};

/**
 * Check, without sending, whether a prepared call would be sponsored.
 * Returns { ok, reasons:[{code,message}], unknown:[{code,message}], facts }.
 * ok is true only when every check ran and passed. A check that could not run is "unknown", never ok.
 */
export async function preview(provider, prep) {
  const { cfg } = prep;
  const reasons = [];
  const unknown = [];
  const facts = {};
  const fail = (code, message) => reasons.push({ code, message });
  const unk = (code, what, e) => unknown.push({ code, message: `Could not check ${what}: ${e?.shortMessage ?? e?.message ?? e}` });

  const attempt = async (code, what, fn) => { try { return await fn(); } catch (e) { unk(code, what, e); return undefined; } };

  const locked = await attempt('UNKNOWN_VAULT', 'the vault balance', async () =>
    (await read(provider, registryIface, cfg.registry, 'lockedBalanceOf', [cfg.fleet]))[0]);
  if (locked !== undefined) {
    facts.vaultPros = locked;
    if (locked === 0n) fail('VAULT_EMPTY', 'Fleet has no PROS in its vault, so it cannot sponsor anything right now. You can still withdraw your credit.');
  }
  const wd = await attempt('UNKNOWN_EXIT', 'whether the vault is exiting', async () =>
    (await read(provider, registryIface, cfg.registry, 'withdrawalOf', [cfg.fleet])));
  if (wd) {
    facts.exitPendingPros = wd[0];
    if (wd[0] > 0n) fail('VAULT_EXITING', 'Fleet vault is being withdrawn by its owner. Sponsorship is off until it is refilled. You can still withdraw your credit.');
  }
  const cap = await attempt('UNKNOWN_CAP', 'the gas price cap', async () =>
    (await read(provider, registryIface, cfg.registry, 'maxGasPriceOf', [cfg.fleet]))[0]);
  if (cap !== undefined) {
    facts.maxGasPriceWei = cap;
    const waterLevel = cap * WATER_LEVEL_GAS;
    if (locked > 0n && locked < waterLevel) fail('VAULT_BELOW_MINIMUM', `Fleet vault holds ${ethers.formatEther(locked)} PROS. Pharos needs about ${ethers.formatEther(waterLevel)} at this gas price cap before it sponsors anything.`);
    if (prep.maxFeePerGas > cap) fail('GAS_PRICE_ABOVE_CAP', `maxFeePerGas ${prep.maxFeePerGas} wei is above Fleet's cap of ${cap} wei.`);
  }
  const acct = await attempt('UNKNOWN_CREDIT', 'your credit', () => balance(provider, prep.from, cfg));
  if (acct) {
    facts.credit = acct.credit;
    if (acct.credit < prep.charge) fail('NOT_ENOUGH_CREDIT', `Credit is ${formatUsdc(acct.credit)} USDC, this transaction needs ${formatUsdc(prep.charge)}.`);
  }
  if (prep.maxCharge < prep.charge) fail('OVER_MAX', `The charge is ${formatUsdc(prep.charge)} USDC but your signed maximum is ${formatUsdc(prep.maxCharge)}. Re-prepare to get a fresh quote.`);
  const active = await attempt('UNKNOWN_ACTIVATION', 'whether the account is activated', () => isActivated(provider, prep.from));
  if (active === false) fail('NOT_ACTIVATED', R.NOT_ACTIVATED);

  // The exact willPay call, as the node makes it: from the sender, to Fleet.
  const nonce = await attempt('UNKNOWN_WILLPAY', 'the sender nonce', () => provider.getTransactionCount(prep.from, 'pending'));
  if (nonce !== undefined) {
    const ctx = [prep.cfg.chainId, prep.from, nonce, prep.gasLimit, prep.maxFeePerGas, 0n,
      [[prep.to, prep.value, prep.data]], prep.payerData];
    try {
      const res = (await read(provider, fleetIface, cfg.fleet, 'willPay', [ctx], prep.from))[0];
      facts.willPay = res;
      if (res !== true && reasons.length === 0) fail('WILLPAY_DECLINED', 'Fleet willPay returned false for this context, for a reason the other checks did not find.');
    } catch (e) {
      unk('UNKNOWN_WILLPAY', 'willPay (the call reverted or failed)', e);
    }
  }
  return { ok: reasons.length === 0 && unknown.length === 0, reasons, unknown, facts };
}

export class FleetRefused extends Error {
  constructor(pv) {
    const lines = [...pv.reasons, ...pv.unknown].map((r) => `${r.code}: ${r.message}`);
    super(`Not sending. Preview did not pass:\n${lines.join('\n')}`);
    this.name = 'FleetRefused';
    this.preview = pv;
  }
}

async function waitReceipt(provider, hash, timeoutMs, pollMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    // A dropped connection here says nothing about the transaction, so keep asking.
    const r = await provider.send('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (r) return r;
    await new Promise((res) => setTimeout(res, pollMs));
  }
  return null;
}

/**
 * Preview, then sign a 0x53 envelope with `wallet` (an ethers Wallet), broadcast once, wait.
 * Never resends. On timeout returns status PENDING with the hash. If the broadcast itself errors, the thrown error carries `hash`.
 */
export async function send(provider, wallet, prep, { timeoutMs = 120_000, pollMs = 2_000, skipPreview = false } = {}) {
  if (ethers.getAddress(wallet.address) !== prep.from) throw new Error('wallet does not match prepared sender');
  const pv = await preview(provider, prep);
  if (!skipPreview && !pv.ok) throw new FleetRefused(pv);
  const { cfg } = prep;
  const prosBefore = await provider.getBalance(prep.from);
  const nonce = await provider.getTransactionCount(prep.from, 'pending');
  const signed = signSponsoredTransaction(wallet, {
    chainId: cfg.chainId, nonce, maxPriorityFeePerGas: prep.maxPriorityFeePerGas, maxFeePerGas: prep.maxFeePerGas,
    gasLimit: prep.gasLimit, to: prep.to, value: prep.value, data: prep.data, payer: cfg.fleet, payerData: prep.payerData,
  });
  let hash;
  try { hash = await provider.send('eth_sendRawTransaction', [signed.raw]); } catch (e) {
    // The node may have refused it, or taken it and lost the answer. The caller needs the hash to tell.
    throw Object.assign(new Error(`The broadcast returned an error: ${e?.shortMessage ?? e?.message ?? e}. Check ${signed.hash} on the explorer before sending again.`), { hash: signed.hash, cause: e });
  }
  const receipt = await waitReceipt(provider, hash, timeoutMs, pollMs);
  if (!receipt) return { status: 'PENDING', hash, note: 'No receipt yet. Not resent. Check the hash before doing anything else.' };
  const prosAfter = await provider.getBalance(prep.from).catch(() => null); // null means unknown
  let usdcCharged = 0n;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== cfg.fleet.toLowerCase()) continue;
    try {
      const p = fleetIface.parseLog(log);
      if (p?.name === 'Charged' && p.args.sender.toLowerCase() === prep.from.toLowerCase()) usdcCharged += p.args.charge;
    } catch { /* not a Fleet event */ }
  }
  return {
    // Fleet's Charged event survives a failed target call but not a decline, so it tells the two apart.
    status: BigInt(receipt.status) === 1n ? 'SUCCESS' : usdcCharged > 0n ? 'TARGET_REVERTED' : 'DECLINED',
    hash, block: Number(receipt.blockNumber),
    senderProsBefore: prosBefore, senderProsAfter: prosAfter,
    senderProsPaid: prosAfter === null ? null : prosBefore - prosAfter - prep.value,
    usdcCharged,
    sponsored: prosAfter === null ? null : usdcCharged > 0n && prosBefore - prosAfter <= prep.value,
  };
}

/** Withdraw credit (default all). Sponsored by Fleet by default; sponsored:false sends a normal transaction that needs PROS. */
export async function withdraw(provider, wallet, { amount = MAX_UINT256, sponsored = true, cfg = ATLANTIC, ...opts } = {}) {
  const data = fleetIface.encodeFunctionData('withdraw', [amount]);
  if (!sponsored) {
    const tx = await wallet.connect(provider).sendTransaction({ to: cfg.fleet, data });
    return { hash: tx.hash, wait: () => tx.wait() };
  }
  const prep = await prepare(provider, cfg, { from: wallet.address, to: cfg.fleet, data }, opts);
  return send(provider, wallet, prep, opts);
}

/** Sell PROS to Fleet for USDC at the contract price plus bonus. Plain transaction from a wallet holding PROS. */
export async function refill(wallet, { users = [], valueWei, minUsdcOut = 0n, cfg = ATLANTIC }) {
  const data = fleetIface.encodeFunctionData('refill', [users, minUsdcOut]);
  const tx = await wallet.sendTransaction({ to: cfg.fleet, data, value: valueWei });
  return { hash: tx.hash, wait: () => tx.wait() };
}

/** Read-only health check. Returns a list of {name, status: 'ok'|'warn'|'fail'|'unknown', detail}. */
export async function doctor(provider, cfg = ATLANTIC) {
  const out = [];
  const add = (name, status, detail) => out.push({ name, status, detail: String(detail) });
  const step = async (name, fn) => { try { await fn(); } catch (e) { add(name, 'unknown', e?.shortMessage ?? e?.message ?? e); } };
  await step('chain', async () => {
    const id = BigInt(await provider.send('eth_chainId', []));
    add('chain', id === BigInt(cfg.chainId) ? 'ok' : 'fail', `chainId ${id}, expected ${cfg.chainId}`);
  });
  await step('base fee', async () => {
    const b = await provider.send('eth_getBlockByNumber', ['latest', false]);
    add('base fee', 'ok', `block ${BigInt(b.number)}, base fee ${b.baseFeePerGas ? BigInt(b.baseFeePerGas) : 'n/a'} wei`);
  });
  await step('fleet code', async () => {
    const code = await provider.getCode?.(cfg.fleet) ?? await provider.send('eth_getCode', [cfg.fleet, 'latest']);
    add('fleet code', code && code !== '0x' ? 'ok' : 'fail', code && code !== '0x' ? `${(code.length - 2) / 2} bytes at ${cfg.fleet}` : `no code at ${cfg.fleet}`);
  });
  await step('interface', async () => {
    const [a] = await read(provider, fleetIface, cfg.fleet, 'supportsInterface', ['0x1e0cf379']);
    add('interface', a ? 'ok' : 'fail', `supportsInterface(0x1e0cf379) = ${a}`);
  });
  await step('price', async () => {
    const [p] = await read(provider, fleetIface, cfg.fleet, 'price');
    add('price', 'ok', `${p} USDC units per PROS (${formatUsdc(p)} USDC)`);
  });
  await step('sample quote', async () => {
    const q = await quote(provider, 100_000n, DEFAULTS.maxFeePerGas, cfg);
    add('sample quote', 'ok', `${formatUsdc(q)} USDC for gasLimit 100000 at 1 gwei`);
  });
  await step('usdc domain', async () => {
    const [ds] = await read(provider, usdcIface, cfg.usdc, 'DOMAIN_SEPARATOR');
    const mine = ethers.TypedDataEncoder.hashDomain(usdcDomain(cfg));
    add('usdc domain', ds === mine ? 'ok' : 'fail', ds === mine ? 'DOMAIN_SEPARATOR matches name "USDC", version "2"' : `DOMAIN_SEPARATOR ${ds} differs from computed ${mine}`);
  });
  let locked, exiting, cap;
  await step('vault', async () => {
    locked = (await read(provider, registryIface, cfg.registry, 'lockedBalanceOf', [cfg.fleet]))[0];
    add('vault', locked === 0n ? 'fail' : 'ok', locked === 0n ? 'EMPTY: vault holds 0 PROS, no sponsored transaction can succeed' : `${ethers.formatEther(locked)} PROS locked`);
  });
  await step('exit', async () => {
    exiting = (await read(provider, registryIface, cfg.registry, 'withdrawalOf', [cfg.fleet]))[0];
    add('exit', exiting > 0n ? 'fail' : 'ok', exiting > 0n ? `exit pending for ${ethers.formatEther(exiting)} PROS` : 'no exit pending');
  });
  await step('gas cap', async () => {
    cap = (await read(provider, registryIface, cfg.registry, 'maxGasPriceOf', [cfg.fleet]))[0];
    if (locked > 0n && locked < cap * WATER_LEVEL_GAS) add('vault minimum', 'fail', `below the minimum of about ${ethers.formatEther(cap * WATER_LEVEL_GAS)} PROS at this cap`);
    add('gas cap', cap >= DEFAULTS.maxFeePerGas ? 'ok' : 'fail', `${cap} wei (default maxFeePerGas ${DEFAULTS.maxFeePerGas})`);
  });
  const bad = out.filter((o) => o.status === 'fail' || o.status === 'unknown');
  add('summary', bad.length ? 'fail' : 'ok', bad.length ? `Cannot sponsor now: ${bad.map((b) => b.name).join(', ')}` : 'Ready to sponsor on the checks above (not proof a 0x53 transaction succeeds)');
  return out;
}
