// SPDX-License-Identifier: Apache-2.0
// Is the live Fleet contract the one in this repository? Compares `forge build` output with the code on Atlantic, byte for byte.
// The only bytes left out are the immutables (registry, usdc, owner), which the constructor fills in. Those are read and printed.
// Read-only, needs no key. usage, after `forge build` in the repository root: node scripts/verify-bytecode.mjs
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import { ATLANTIC } from '../src/fleet.js';

let built;
try { built = JSON.parse(readFileSync(new URL('../../out/Fleet.sol/Fleet.json', import.meta.url), 'utf8')).deployedBytecode; } catch {
  console.error('No build found. Run `forge build` in the repository root first.'); process.exit(1);
}
const provider = new ethers.JsonRpcProvider(ATLANTIC.rpc, ATLANTIC.chainId, { staticNetwork: true, batchMaxCount: 1 });
const ours = ethers.getBytes(built.object); const live = ethers.getBytes(await provider.getCode(ATLANTIC.fleet));
const found = new Set();
for (const spots of Object.values(built.immutableReferences)) {
  for (const { start, length } of spots) { found.add(ethers.hexlify(live.slice(start, start + length))); ours.fill(0, start, start + length); live.fill(0, start, start + length); }
}
const same = ethers.hexlify(ours) === ethers.hexlify(live);
console.log(`${same ? 'ok    identical' : 'FAIL  different'}: ${ours.length} bytes built here, ${live.length} bytes at ${ATLANTIC.fleet}`);
console.log(`immutables on chain: ${[...found].map((x) => ethers.getAddress(`0x${x.slice(-40)}`)).join(', ')}`);
provider.destroy();
process.exitCode = same ? 0 : 1;
