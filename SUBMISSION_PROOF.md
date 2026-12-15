# Fleet: submission proof

Track 1, custom sponsor policy, on Pharos Atlantic (chain ID `688689`).

Fleet lets an account that holds USDC and no spendable PROS use Pharos. Its `willPay` charges the account's prepaid USDC before the call runs, and anyone can sell PROS to the vault for the USDC it collects.

| Item | Value |
|---|---|
| Fleet (sponsor) | [`0x9DAA8C46A7E701c6c27D0fF81420E2b9dfe2F84B`](https://atlantic.pharosscan.xyz/address/0x9DAA8C46A7E701c6c27D0fF81420E2b9dfe2F84B) |
| Live app | https://fleet-pharos.vercel.app/app |
| Account A | `0xBC1F72c76e8cE8E6cDA373d407324217ddBf980D` |
| Account B | `0xCbeF43F001Ebbae1C4850DFAfD7c5A8a20F4992f` |
| Account C | `0x80e84e4013318Cf9150fe29354532E52563a558F` |
| Vault funding | 50 PROS from the Event Treasury, [`0xcb0f86a4`](https://atlantic.pharosscan.xyz/tx/0xcb0f86a4d56cd5bc746474e9d4cc310ab4d3205264f3e9035c7b1c3c8c1d5d1d) |

## Check it yourself, without a key

```bash
git clone --recurse-submodules https://github.com/Techkeyy/fleet.git
cd fleet/client
npm ci
node scripts/verify-evidence.mjs
```

It sends nothing. It rechecks who paid for all 13 `0x53` transactions below, from receipts, balances and the vault, then asks the live contract seven approve-or-decline questions at fixed blocks. It exits with an error if any answer differs.

To check that the live contract is this source, run `forge build` in the repository root, then `node scripts/verify-bytecode.mjs` in `client/`. All 7,099 bytes match.

## Boundary 1: no credit, no sponsorship (on-chain receipt)

Account A had no Fleet credit and sent a `0x53` transaction naming Fleet as payer: [`0x87a5791a`](https://atlantic.pharosscan.xyz/tx/0x87a5791ada6127367c1eeadbc529347eac4a6e1d259b5b3e4f959d953ea92081), block 34683282.

| | Block 34683281 | Block 34683282 |
|---|---|---|
| Account A, PROS | 0.012120973225806452 | 0.012092978225806452 |
| Fleet vault, PROS | 49.999898013774193548 | 49.999898013774193548 |
| USDC charged to A, not yet collected | 0.000113 | 0.000113 |

- **Inputs:** `run(1)`, gas limit 100,000, max fee 1 gwei, signed maximum 73 units. The charge was 69 units, within that maximum.
- **Decision:** `false`. Asked with the same inputs at block 34683281, `willPay` returns `false`, and the checker repeats this.
- **Reason:** A's credit was 0 and 0.000069 USDC was needed. The client's preview calls this `NOT_ENOUGH_CREDIT`.
- **Who paid:** A, 0.000027995 PROS, which is `gasUsed x effectiveGasPrice`. The vault paid nothing, and Fleet charged nothing.
- The receipt has status 0 and no Fleet `Charged` log. The call was `run(1)`, which cannot fail by itself, so the failure is Fleet's decline and not an app revert.

The client refuses to send a transaction like this. The script signed it directly to get the receipt.

## Boundary 2: the signed maximum and the credit limit, to the last unit (reproducible decision)

These are `willPay` calls to the live contract at block 34682719, with Account B's credit at 0.989955 USDC. One unit is 0.000001 USDC.

| Input | Decision | Reason |
|---|---|---|
| Signed maximum 45 units, charge 45 | `true` | Within the maximum and the credit |
| Signed maximum 44 units, charge 45 | `false` | Above what the user signed |
| Gas limit 1,451,546,920, charge 989,955 units | `true` | Exactly all of B's credit |
| Gas limit 1,451,546,921, one more gas | `false` | One unit above B's credit |
| The same call from Account C | `false` | C has no credit |
| C asks, with B as `ctx.sender` | `false` | The caller is not the named sender |

## Also shown: a failing call cannot drain the vault for free (on-chain receipts)

A sponsor that charges nothing when the target reverts can be drained with failing calls. Fleet charges first, so the charge stands. Three calls that failed on purpose each paid Fleet in USDC, for example [`0xd7e8af43`](https://atlantic.pharosscan.xyz/tx/0xd7e8af43c078a3daf91b8a3b910313e35069049108ddda35417bc0cf8465a304): status 0, sender paid 0 PROS, charged 0.000069 USDC, network fee 0.000033841 PROS.

## Account B control

[`0x8b06af1e`](https://atlantic.pharosscan.xyz/tx/0x8b06af1ee027ba6eb415f4668781bd33952b667a27eece1e28c47ba9326af2a1), block 34682719, status 1. B called `ReferenceApp.run(1)` with Fleet as payer. B paid 0 PROS and was charged 0.000045 USDC, the quoted amount. The vault paid 0.000033874 PROS.

B's account also shows one earlier zero-value transfer to itself from 2026-12-13, [`0xf38038ee`](https://atlantic.pharosscan.xyz/tx/0xf38038ee6f2348d1cf6c63700b6989df67120277864e438517c4769f818475f9). Account C made the same transfer in the same block. Neither involves Fleet.

## Fee attribution: who paid for each transaction

**Result:** Fleet's vault paid the PROS fee for twelve transactions and charged the sender USDC for each. In the thirteenth Fleet declined, so the sender paid.

We attribute each fee with four readings. The first three decide it. The vault is only a cross-check, because a vault balance alone does not show which transaction it paid for.

| Reading | Fleet paid | Fleet declined |
|---|---|---|
| **Receipt:** type `0x53`, payer is Fleet. Fee = `gasUsed x effectiveGasPrice` | Fee is known | Fee is known |
| **Sender's PROS**, the block before and the block itself | Unchanged | Falls by exactly the fee |
| **Fleet's `Charged` event** and the sender's charged USDC | Event present, both amounts match | No event, no change |
| **Settlement:** Fleet's locked PROS in SponsorRegistry, same two blocks | Falls by exactly the fee | Unchanged |

Receipt status does not say who paid. A failed receipt can be an approved call that reverted (Fleet paid) or a decline (the sender paid). The two look like this:

| | Approved, then reverted [`0xd7e8af43`](https://atlantic.pharosscan.xyz/tx/0xd7e8af43c078a3daf91b8a3b910313e35069049108ddda35417bc0cf8465a304) | Declined [`0x87a5791a`](https://atlantic.pharosscan.xyz/tx/0x87a5791ada6127367c1eeadbc529347eac4a6e1d259b5b3e4f959d953ea92081) |
|---|---|---|
| Receipt status | 0 | 0 |
| Network fee | 0.000033841 PROS | 0.000027995 PROS |
| Sender's PROS changed by | 0 | -0.000027995 |
| Vault changed by | -0.000033841 | 0 |
| USDC charged | 0.000069 | 0 |

### The vault, settled to the last digit

The six sponsored transactions and one refill of the main run account for the whole change in the vault:

| | PROS |
|---|---|
| Vault before the run, block 34681865 | 50.000000000000000000 |
| Fees of the first four sponsored transactions | -0.000158976000000000 |
| Refill, block 34681959 | +0.000387096774193548 |
| Fees of the two withdrawals | -0.000136648000000000 |
| **Vault after the run, block 34681990** | **50.000091472774193548** |

The first four were charged 0.000252 USDC in total. The refill collected that USDC and paid it for the PROS above, at 0.62 USDC per PROS plus the 5% refill bonus.

### Every sponsored transaction

"Sender" in the "Paid by" column means Fleet declined.

| Step | Type | Block | Status | Sender | Network fee | Paid by | USDC charged | Transaction |
|---|---|---|---|---|---|---|---|---|
| User sends 0.5 USDC, fee paid by Fleet | `0x53` | 34681866 | 1 | `0xd490b347...` | 0.00005742 PROS | Fleet vault | 0.000069 | [`0xefa9ff49c1...`](https://atlantic.pharosscan.xyz/tx/0xefa9ff49c158757a1f66f4e923ed8b0d1e463de5d263b511e2a8c3f4bc7d7eda) |
| User calls an app that fails, fee paid by Fleet | `0x53` | 34681882 | 0 | `0xd490b347...` | 0.000033841 PROS | Fleet vault | 0.000069 | [`0xd7e8af43c0...`](https://atlantic.pharosscan.xyz/tx/0xd7e8af43c078a3daf91b8a3b910313e35069049108ddda35417bc0cf8465a304) |
| A calls an app, fee paid by Fleet | `0x53` | 34681928 | 1 | `0xbc1f72c7...` | 0.000033874 PROS | Fleet vault | 0.000045 | [`0x2eec00a8cb...`](https://atlantic.pharosscan.xyz/tx/0x2eec00a8cbad3815d875f372a6f14ce3d25ceda3b63771c89e136cc9039f79a4) |
| A calls an app that fails, fee paid by Fleet | `0x53` | 34681947 | 0 | `0xbc1f72c7...` | 0.000033841 PROS | Fleet vault | 0.000069 | [`0x298583552f...`](https://atlantic.pharosscan.xyz/tx/0x298583552f45d237bdb44cfa501859490c721109d66768adafc7e02e57359f03) |
| User withdraws all credit, fee paid by Fleet | `0x53` | 34681975 | 1 | `0xd490b347...` | 0.000068324 PROS | Fleet vault | 0.000113 | [`0x57fb2f87a6...`](https://atlantic.pharosscan.xyz/tx/0x57fb2f87a6741addbfc1822743212060989bb2d55b33a1659bfbd417690651b8) |
| A withdraws all credit, fee paid by Fleet | `0x53` | 34681990 | 1 | `0xbc1f72c7...` | 0.000068324 PROS | Fleet vault | 0.000113 | [`0xdd0e52ca51...`](https://atlantic.pharosscan.xyz/tx/0xdd0e52ca51197d7ac5313d07a565d8587904f1d1a7b5a163fbb04d625b220ecf) |
| Control: B calls an app, fee paid by Fleet | `0x53` | 34682719 | 1 | `0xcbef43f0...` | 0.000033874 PROS | Fleet vault | 0.000045 | [`0x8b06af1ee0...`](https://atlantic.pharosscan.xyz/tx/0x8b06af1ee027ba6eb415f4668781bd33952b667a27eece1e28c47ba9326af2a1) |
| Boundary: A has no credit, Fleet declines | `0x53` | 34683282 | 0 | `0xbc1f72c7...` | 0.000027995 PROS | Sender | 0.0 | [`0x87a5791ada...`](https://atlantic.pharosscan.xyz/tx/0x87a5791ada6127367c1eeadbc529347eac4a6e1d259b5b3e4f959d953ea92081) |
| Site: send 0.25 USDC without PROS | `0x53` | 34683086 | 1 | `0xfa2c265d...` | 0.00005742 PROS | Fleet vault | 0.000069 | [`0x45bccd8e28...`](https://atlantic.pharosscan.xyz/tx/0x45bccd8e28da92a12156db9069b048d33f4df319d922eed13a63142337f98c30) |
| Site: call an app that fails | `0x53` | 34683103 | 0 | `0xfa2c265d...` | 0.000033841 PROS | Fleet vault | 0.000041 | [`0x9008ace8ec...`](https://atlantic.pharosscan.xyz/tx/0x9008ace8ec5c6fc43b2321a7300261bcfde04bb6bb81b57b427609f84b77b901) |
| Site: withdraw all credit | `0x53` | 34683194 | 1 | `0xfa2c265d...` | 0.000068324 PROS | Fleet vault | 0.000108 | [`0x082eb737e7...`](https://atlantic.pharosscan.xyz/tx/0x082eb737e7c5a893dc21601ed9bbd0c160ee4e4350e7658ded5027756d4d4083) |
| Outside tester: send USDC without PROS | `0x53` | 34693113 | 1 | `0xaf028a30...` | 0.000049808 PROS | Fleet vault | 0.000064 | [`0x788b263e75...`](https://atlantic.pharosscan.xyz/tx/0x788b263e75986d68305f2291d6cdb1eb685fb43a9cabcb6b1d0e3c387329b73e) |
| Outside tester: send USDC again | `0x53` | 34693201 | 1 | `0xaf028a30...` | 0.000049808 PROS | Fleet vault | 0.000064 | [`0x951be512fa...`](https://atlantic.pharosscan.xyz/tx/0x951be512fab4d7513c9cd6fd16cbeaad4c1ef6466a4c6d0c018cb74a02437ecd) |

The rows starting "Site" were made by clicking through the live app in a browser with a new account. The "Outside tester" rows were made there by a friend of the team. That is our statement: the chain shows what an account did, not who used it.

## What this does not show

- Outside use is one person so far, a friend of the team who made two sends. Every other wallet here belongs to the team, including the one that refilled the vault. No outside PROS seller has taken part yet.
- The PROS price is set by the owner, not an oracle. A fast price rise can cost the vault.
- The contract has had two AI reviews ([`docs/REVIEW.md`](docs/REVIEW.md)) and no human audit.
- The owner can withdraw the vault's PROS. The owner cannot take users' credit, but once the vault is withdrawn a user needs a little PROS to withdraw.

## Files

- Contract: [`src/Fleet.sol`](src/Fleet.sol), spec: [`docs/SPEC.md`](docs/SPEC.md)
- Evidence: [`evidence/live-fleet.json`](evidence/live-fleet.json), [`evidence/live-site.json`](evidence/live-site.json), [`evidence/outside-use.json`](evidence/outside-use.json), [`evidence/live-envelope.json`](evidence/live-envelope.json)
- Scripts: [`client/scripts/verify-evidence.mjs`](client/scripts/verify-evidence.mjs) (no key), [`client/scripts/verify-bytecode.mjs`](client/scripts/verify-bytecode.mjs) (no key), [`client/scripts/live-fleet.mjs`](client/scripts/live-fleet.mjs) (sends transactions, needs keys)
