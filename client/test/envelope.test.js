import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { signSponsoredTransaction, decodeSponsoredTransaction } from '../src/sponsored_tx.js';

const FLEET = '0x9DAA8C46A7E701c6c27D0fF81420E2b9dfe2F84B';
const mk = (w, nonce = 0) => ({
  chainId: 688689, nonce, maxPriorityFeePerGas: 0n, maxFeePerGas: 1_000_000_000n, gasLimit: 120000n,
  to: FLEET, value: 0n, data: '0x2e1a7d4d' + '0'.repeat(64), payer: FLEET,
  payerData: ethers.AbiCoder.defaultAbiCoder().encode(['uint256'], [123456n]),
});

test('envelope: signed 0x53 decodes and the sender is recovered', () => {
  const w = ethers.Wallet.createRandom();
  const s = signSponsoredTransaction(w, mk(w));
  const d = decodeSponsoredTransaction(s.raw);
  assert.equal(d.sender, w.address);
  assert.equal(d.payer, FLEET);
  assert.equal(d.hash, s.hash);
  assert.equal(d.gasLimit, 120000n);
});

test('envelope: r or s with a leading zero byte is stripped and still recovers the sender', () => {
  // Deterministic in-memory throwaway keys, searched until a signature has a leading zero byte.
  let found = { r: false, s: false };
  for (let i = 1; i < 20000 && !(found.r && found.s); i++) {
    const w = new ethers.Wallet(ethers.keccak256(ethers.toUtf8Bytes(`fleet-test-${i}`)));
    const tx = mk(w, i);
    const s = signSponsoredTransaction(w, tx);
    const d = decodeSponsoredTransaction(s.raw);
    assert.equal(d.sender, w.address);
    const fields = ethers.decodeRlp(ethers.hexlify(ethers.getBytes(s.raw).slice(1)));
    for (const [name, idx] of [['r', 12], ['s', 13]]) {
      const raw = fields[idx];
      if (raw.length < 66) { // fewer than 32 bytes on the wire: leading zero was stripped
        assert.notEqual(raw.slice(2, 4), '00');
        found[name] = true;
      }
    }
  }
  assert.ok(found.r, 'found a signature with leading-zero r');
  assert.ok(found.s, 'found a signature with leading-zero s');
});
