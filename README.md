# Fleet

**Use Pharos with only USDC.** Pharos charges network fees in PROS. If you hold USDC and no PROS, you cannot move it. Fleet pays the PROS fee and charges you in USDC.

Most gas sponsors limit how much they lose. Fleet gets paid: users prepay in USDC, and each sponsored transaction is charged in USDC inside `willPay`, even if the app call then reverts. That USDC buys PROS to refill the vault.

[![CI](https://github.com/Techkeyy/fleet/actions/workflows/test.yml/badge.svg)](https://github.com/Techkeyy/fleet/actions/workflows/test.yml)

**Try it in two minutes:** open [fleet-pharos.vercel.app/app](https://fleet-pharos.vercel.app/app). It needs no wallet, and gives new accounts test USDC while stock lasts. Or [use your own account](#use-your-own-account) from the command line.

Fleet is one Solidity contract, `src/Fleet.sol`, for Pharos transaction type `0x53`. It sponsors gas for users who hold a USDC credit, and it refills the Pharos sponsor vault by buying PROS back from anyone who sells it at a posted price.

## The problem

A sponsor that pays gas for users takes on the cost of every transaction. Failed calls cost it gas too. The usual answer is a quota or an allowlist, which slows the loss but still leaves the sponsor needing new funds.

Fleet moves the payment to the start. Users fund a USDC balance, the charge for each sponsored transaction is taken from that balance inside `willPay`, and the USDC collected is used to buy PROS for the vault. Users need no PROS to send a sponsored transaction.

| | Quota or allowlist | Fleet |
|---|---|---|
| Who bears the gas cost | The sponsor | The user, in USDC |
| A call that fails | Costs the sponsor | Still charged to the user |
| Who can use it | Accounts and apps the sponsor approves | Any account with credit, calling any app |
| When the vault runs low | The sponsor adds funds | Anyone can refill it for the collected USDC |

## How it works

1. **Prepay.** A user signs one USDC authorization. Anyone can submit it with `open`, which credits the user's balance. A helper can take a fee, which the user's signature fixes. A paid helper must also forward some PROS, which activates a new address.
2. **Sponsor.** The Pharos node calls `willPay` for each `0x53` transaction. Fleet moves the quoted charge from the user's credit to a `spent` balance, or declines the transaction.
3. **Collect.** Anyone calls `collect` to move `spent` USDC into `earned`.
4. **Refill.** Anyone can send PROS to `refill`. Fleet adds it to its registry vault and pays the sender USDC at the Fleet price plus 5%.

```mermaid
flowchart LR
    A[1. User prepays USDC<br/>open] --> B[2. Node calls willPay<br/>charge moves to spent]
    B --> C[3. collect moves spent<br/>to earned]
    C --> D[4. Refiller sends PROS<br/>gets USDC at price + 5%]
    D -->|PROS goes to the vault| B
```

## Why the vault stays whole

- **The charge.** For each transaction, the charge is the worst-case PROS cost, `gasLimit x maxFeePerGas`, times the Fleet price, plus 10%, rounded up. Each transaction also carries a maximum USDC charge the user signed. If the charge would be higher, Fleet declines.
- **The refill.** Refillers receive USDC at the price plus 5%.
- **The margin.** At a constant price, each charge buys back at least the worst-case gas in PROS, with about 4.8% left over (1.10 / 1.05).
- **The limit.** A price rise between a charge and a refill can cost the vault. The signed maximum caps what a user is charged, but not the USDC value of the PROS the vault buys later. The owner can move the price by at most 20% once a day.

## Live run on Pharos Atlantic

The challenge proof is in [`SUBMISSION_PROOF.md`](SUBMISSION_PROOF.md). To recheck all of it against the chain without a key, run `node scripts/verify-evidence.mjs` in `client/`.

On 2026-12-15 Fleet ran end to end with a funded vault. Three team wallets appear here: **A** owns Fleet, **B** makes the challenge's control transaction, and the **test user** stands in for a normal person. The test user was a new wallet holding USDC and 1 wei of PROS, the amount that activates an address. In all six sponsored (`0x53`) transactions, the sender's PROS balance did not change and Fleet charged exactly the quoted USDC.

| Step | Transaction | Block | Result | Paid by Fleet | USDC charged |
|---|---|---|---|---|---|
| A gives the test user 5 USDC | [`0xd342667c`](https://atlantic.pharosscan.xyz/tx/0xd342667c520a6adf85984e40a820d81d93ad21d91093831a83189b3a4e11a362) | 34681834 | success | no | none |
| Website helper submits the user's signed deposit | [`0x1e45a8c6`](https://atlantic.pharosscan.xyz/tx/0x1e45a8c61de85769b35b6ccdb0699f016b1d18d9d99f66a4db7729230173dd8a) | 34681849 | success | no | none |
| User sends 0.5 USDC, fee paid by Fleet | [`0xefa9ff49`](https://atlantic.pharosscan.xyz/tx/0xefa9ff49c158757a1f66f4e923ed8b0d1e463de5d263b511e2a8c3f4bc7d7eda) | 34681866 | success | yes | 0.000069 |
| User calls an app that fails, fee paid by Fleet | [`0xd7e8af43`](https://atlantic.pharosscan.xyz/tx/0xd7e8af43c078a3daf91b8a3b910313e35069049108ddda35417bc0cf8465a304) | 34681882 | reverted, on purpose | yes | 0.000069 |
| A loads 2 USDC | [`0x7fa44199`](https://atlantic.pharosscan.xyz/tx/0x7fa44199826c1373ca49bf94c764acceb34e46b1e50fd8acc87bae0495275180) | 34681912 | success | no | none |
| A calls an app, fee paid by Fleet | [`0x2eec00a8`](https://atlantic.pharosscan.xyz/tx/0x2eec00a8cbad3815d875f372a6f14ce3d25ceda3b63771c89e136cc9039f79a4) | 34681928 | success | yes | 0.000045 |
| A calls an app that fails, fee paid by Fleet | [`0x29858355`](https://atlantic.pharosscan.xyz/tx/0x298583552f45d237bdb44cfa501859490c721109d66768adafc7e02e57359f03) | 34681947 | reverted, on purpose | yes | 0.000069 |
| A refills the vault for the collected USDC | [`0xc5867539`](https://atlantic.pharosscan.xyz/tx/0xc5867539211051293ca0d4639f63a90db3d70d02aa51a3c9b9addb43a8f3dd35) | 34681959 | success | no | none |
| User withdraws all credit, fee paid by Fleet | [`0x57fb2f87`](https://atlantic.pharosscan.xyz/tx/0x57fb2f87a6741addbfc1822743212060989bb2d55b33a1659bfbd417690651b8) | 34681975 | success | yes | 0.000113 |
| A withdraws all credit, fee paid by Fleet | [`0xdd0e52ca`](https://atlantic.pharosscan.xyz/tx/0xdd0e52ca51197d7ac5313d07a565d8587904f1d1a7b5a163fbb04d625b220ecf) | 34681990 | success | yes | 0.000113 |

The vault held 50.000000000 PROS before the run and 50.000091473 after it. The refill used the USDC from the first four sponsored transactions. It bought 0.000387 PROS, more than the 0.000296 PROS all six cost. The refiller was the team's own wallet, so this shows the mechanism works, not that outside sellers will show up. Balances before and after each step, with block heights, are in [`evidence/live-fleet.json`](evidence/live-fleet.json), written by `client/scripts/live-fleet.mjs`.

The same journey was then clicked through in a browser on the live app with a new account: load, send, a failing call, withdraw. Hashes are in [`evidence/live-site.json`](evidence/live-site.json).

### Account B control

Account B (`0xCbeF43F001Ebbae1C4850DFAfD7c5A8a20F4992f`) sent one control transaction, paid by Fleet: [`0x8b06af1e`](https://atlantic.pharosscan.xyz/tx/0x8b06af1ee027ba6eb415f4668781bd33952b667a27eece1e28c47ba9326af2a1), block 34682719, success. B paid 0 PROS and was charged 0.000045 USDC, exactly the quote. The vault paid 0.000033874 PROS and held 50.000057599 PROS after it.

- Before it, wallet A gave B 1 USDC ([`0x0d010624`](https://atlantic.pharosscan.xyz/tx/0x0d010624004d4b5a72cbe44d8c346ce8349ec3053a5850aa9f77f7af96621953)) and the website helper submitted B's signed deposit ([`0xa410af2a`](https://atlantic.pharosscan.xyz/tx/0xa410af2ae109ae05bbfa4d9727be2da2193e39bd631fa4a73a2486cf75ffee17)).
- B's account also shows one earlier transaction from 2026-12-13, a zero-value transfer to itself ([`0xf38038ee`](https://atlantic.pharosscan.xyz/tx/0xf38038ee6f2348d1cf6c63700b6989df67120277864e438517c4769f818475f9)). Account C made the same kind of transfer in the same block. Neither involves Fleet.
- B holds PROS, so this is a control for normal accounts. The no-PROS case is the test user above.

## What is proven and what is not

| Claim | Status | Evidence |
|---|---|---|
| Declined transactions charge nothing: low credit, over signed max, spoofed sender, bad `payerData`, saturated quote | Tested locally | `test_payoff_declined_*` in `test/Fleet.t.sol` |
| A charge never exceeds the signed maximum | Tested locally | `test_payoff_declined_overSignedMax_I5` |
| At a constant price, each charge buys back at least the worst-case PROS | Tested locally, fuzzed | `testFuzz_I3_chargeBuysBackWorstCasePROS` |
| USDC held covers all credit, spent and earned | Invariant test, local | `invariant_I1_solvent` |
| The owner cannot change credit or move USDC directly | Tested locally, invariant | `test_accessControl_ownerFunctions`, `invariant_I2_ownerCannotTouchCreditOrUSDC` |
| `willPay` writes the sender's storage slot and no other | Tested locally | `test_I4_willPayWritesExactlyOneSlot_theSenders` |
| A user with USDC and no spendable PROS can send a transaction paid by Fleet | Confirmed live | [`0xefa9ff49`](https://atlantic.pharosscan.xyz/tx/0xefa9ff49c158757a1f66f4e923ed8b0d1e463de5d263b511e2a8c3f4bc7d7eda) |
| Fleet keeps its USDC charge when the app call reverts | Confirmed live, twice | [`0xd7e8af43`](https://atlantic.pharosscan.xyz/tx/0xd7e8af43c078a3daf91b8a3b910313e35069049108ddda35417bc0cf8465a304), [`0x29858355`](https://atlantic.pharosscan.xyz/tx/0x298583552f45d237bdb44cfa501859490c721109d66768adafc7e02e57359f03) |
| An account without credit is declined: the vault pays nothing and no USDC is charged | Confirmed live | [`0x87a5791a`](https://atlantic.pharosscan.xyz/tx/0x87a5791ada6127367c1eeadbc529347eac4a6e1d259b5b3e4f959d953ea92081) |
| Someone outside the team can use it | Confirmed live, one person: a friend of the team sent USDC twice from the live app and paid 0 PROS | [`0x788b263e`](https://atlantic.pharosscan.xyz/tx/0x788b263e75986d68305f2291d6cdb1eb685fb43a9cabcb6b1d0e3c387329b73e), [`0x951be512`](https://atlantic.pharosscan.xyz/tx/0x951be512fab4d7513c9cd6fd16cbeaad4c1ef6466a4c6d0c018cb74a02437ecd) |
| Collected USDC refills the vault | Confirmed live, with the team as refiller | [`0xc5867539`](https://atlantic.pharosscan.xyz/tx/0xc5867539211051293ca0d4639f63a90db3d70d02aa51a3c9b9addb43a8f3dd35) |
| The client's `0x53` transactions are accepted by the network | Confirmed live before Fleet was funded, using the challenge's own sponsor, not Fleet | [`0x0d76f3ff`](https://atlantic.pharosscan.xyz/tx/0x0d76f3ff7f9a9e10a779e396c7212c63448590b9aa648edc78fd4c74de26419c), [`0x22acb898`](https://atlantic.pharosscan.xyz/tx/0x22acb898cb59899f6078b56925493e8d7c3436552fa7e8f223ad2feedfd10b38) |
| `open` works with a real USDC authorization | Fork test, live Atlantic with Circle test USDC | `test_fork_open_realUSDC_thenWithdraw` |
| `refill` works against the live registry | Fork test | `test_fork_refill_realRegistry_lockFor` |
| Direct `lockFor` works against the live registry | Fork test | `test_fork_directLockFor_realRegistry` |
| The owner's vault exit works against the live registry | Fork test | `test_fork_ownerExitVault_realRegistry` |
| USDC domain separator matches the expected name and version | Fork test | `test_fork_domainSeparatorMatchesNameUSDCVersion2` |
| Reentrancy is blocked through `open` and `refill` payouts | Tested locally | `test_reentrancy_throughOpenPROSForward`, `test_reentrancy_throughOpenHelperFeePayout`, `test_reentrancy_throughRefillPayout` |
| Independent review | Two AI reviews, no critical issues found. This is not a human audit | [`docs/REVIEW.md`](docs/REVIEW.md) |

Not proven yet:

- A refill by an outside PROS seller, or use by more than one person outside the team.
- How the vault performs when PROS moves a lot against the posted price.
- An external audit.

## Run the tests

Requirements: [Foundry](https://book.getfoundry.sh/getting-started/installation). Tested with 1.7.1; some other builds fail on the fork run because the Atlantic RPC rejects their block tag.

```bash
git clone --recurse-submodules https://github.com/Techkeyy/fleet.git
cd fleet
forge test
```

The local suite runs 41 tests. To run the fork tests against the live Atlantic registry and Circle's test USDC, use the fork profile from `foundry.toml`, which sets the `cancun` EVM version the registry needs:

```bash
FOUNDRY_PROFILE=fork forge test --match-path test/FleetFork.t.sol --fork-url https://atlantic.dplabs-internal.com
```

The fork run has 5 tests.

## Web app

[fleet-pharos.vercel.app/app](https://fleet-pharos.vercel.app/app) explains what Fleet does for a user in plain words, then runs the whole flow in a browser on Pharos Atlantic testnet: create a test account, load USDC, send without PROS, withdraw. The source is in `web/`.

The page reads the vault live and switches loading and sending off when it cannot pay. A small helper submits each first deposit for a fixed 0.01 USDC fee. While its small stock lasts, it also gives each new account 0.25 test USDC, so you can try Fleet when Circle's faucet is down. New accounts are free to make, so one person could use up that stock. It holds only test USDC, separate from Fleet's vault.

## Client

`client/` is a small JavaScript library and command line tool (ethers v6). It signs the USDC authorization, previews a sponsored transaction and explains why it would fail, sends it, and reports who paid.

```bash
cd client
npm ci
npm test
node bin/fleet.js doctor   # read-only check of the live contract
```

### Use your own account

You need an account with test USDC and a little PROS for the first deposit. Put its key in an environment variable and pass the variable's name, never the key. Without `--yes`, each command only shows what it would do.

```bash
export MY_KEY=...   # a testnet-only key
node bin/fleet.js open --key-env MY_KEY --amount 0.1 --yes
node bin/fleet.js send --key-env MY_KEY --yes \
  --to 0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983 \
  --data 0xa444f5e90000000000000000000000000000000000000000000000000000000000000001
node bin/fleet.js withdraw --key-env MY_KEY --yes
```

`send` calls `ReferenceApp.run(1)` and prints who paid. Change the last digit to `0` for a call that fails: the result is `TARGET_REVERTED` and the USDC charge stands. Skip `open` with a new account and the preview answers `NOT_ENOUGH_CREDIT`.

### Use Fleet in your app

No sign-up or approval is needed. For an account that has credit:

```js
import { ATLANTIC, prepare, preview, send } from './client/src/fleet.js';

const tx = await prepare(provider, ATLANTIC, { from: wallet.address, to: yourContract, data });
const check = await preview(provider, tx);   // check.ok, check.reasons
if (check.ok) console.log(await send(provider, wallet, tx)); // who paid, and the USDC charge
```

The wallet must be able to sign a `0x53` transaction. Browser wallets such as MetaMask cannot yet, so this suits apps that hold a key for the user.

If Circle's faucet is down for Pharos, claim test USDC on Arc Testnet and move it over with `scripts/bridge-usdc.mjs`, which uses Circle's CCTP bridge.

One test needs `anvil` and skips without it.

## Contract functions

| Function | Who can call it | What it does |
|---|---|---|
| `willPay(ctx)` | The Pharos node, as sender | Charges the quoted USDC from the sender's credit, or returns `false`. Never reverts for bad input. |
| `quote(gasLimit, maxFeePerGas)` | Anyone (view) | Returns the USDC charge. `willPay` uses the same function. |
| `open(...)` | Anyone | Pulls a signed USDC authorization, credits the user, pays the helper fee, and forwards any PROS to activate the user. |
| `withdraw(amount)` | The user, for their own credit | Returns credit in USDC. `type(uint256).max` withdraws all. Cannot be paused. |
| `collect(users)` | Anyone | Moves the `spent` balance of each user into `earned`. |
| `refill(users, minUsdcOut)` | Anyone | Collects, takes PROS, locks it in the registry vault for Fleet, and pays USDC at the price plus 5%. |
| `setPrice(newPrice)` | Owner | Sets the price. Non-zero, at most 20% from the current price, at most once a day. |
| `setMaxGasPrice(maxGasPrice)` | Owner | Sets the registry's gas price cap. This can stop sponsorship. |
| `exitVault()` | Owner | Starts the registry exit of the full locked PROS balance. |
| `claimVault()` | Owner | After the registry's exit delay, claims the PROS and sends it to the owner. |
| `supportsInterface(id)` | Anyone (view) | True for `0x01ffc9a7` and `0x1e0cf379`. |
| `receive()` | Registry | Accepts PROS from the registry and rejects other senders. |

## What the owner can and cannot do

The owner can:

- Move the price by up to 20%, at most once a day.
- Set the gas price cap. A low cap stops sponsorship.
- **Withdraw the whole PROS vault.** `exitVault` starts the registry exit of the full locked balance, and after the registry's exit delay `claimVault` sends the PROS to the owner. Sponsorship stops until the vault is refilled.
- Refill like anyone else, and so take the USDC Fleet has collected. With a vault exit afterwards, the owner gets that PROS back. User credit is not affected.

**If the owner stops sponsorship, your credit stays yours, but withdrawing it then costs a little PROS.** An account with none must get some first.

The owner cannot:

- Change any user's credit.
- Move users' credit or uncollected charges.
- Block withdrawals in the contract.
- Charge more than the maximum a user signed.

The owner address is fixed at deployment.

## Known limits

- Users pay for the gas they reserve, not the gas they use. In the live run a USDC transfer was charged about twice its real network cost. Keep the gas limit tight.
- A signed maximum far above the quote lets a price change charge more. Sign a maximum close to the quote.
- The price is set by the owner, not an oracle. The 0.62 USDC per PROS used here is a test value. If PROS rises faster than the price can move, the vault loses value.
- `open` can be copied by another helper, who then earns the helper fee. The user's credit and activation are the same either way.
- `collect` writes the charged user's storage slot, so calling it can serialise that user's own transactions. It does not affect other users.
- `open`, `withdraw` and `refill` share one lock slot, so Pharos may not run them in parallel with each other. Other sponsored calls never touch it.
- `Charged` can be emitted by calling `willPay` directly. It proves a USDC charge, not a sponsored transaction, so check the receipt too.
- Withdrawing needs gas. If the vault is down, the user needs a little PROS.
- New addresses must be activated. `open` does this when the helper forwards a little PROS.
- If Circle pauses USDC or blocks Fleet's address, balances are stuck until that is lifted.

## Addresses used

| Item | Value |
|---|---|
| Fleet | [`0x9DAA8C46A7E701c6c27D0fF81420E2b9dfe2F84B`](https://atlantic.pharosscan.xyz/address/0x9DAA8C46A7E701c6c27D0fF81420E2b9dfe2F84B) |
| SponsorRegistry | `0x6971878d08a820dcd2ac83a879752788ade4f6c5` |
| Test USDC (Circle) | `0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B` |
| Chain ID | `688689` |

## Status

- 41 local tests pass.
- 5 fork tests pass against the live Atlantic registry and Circle's test USDC.
- Two AI reviews found no critical issues. Findings and answers are in [`docs/REVIEW.md`](docs/REVIEW.md).
- Deployed on Atlantic with a 2 gwei gas price cap. Details are in [`deployments/688689.json`](deployments/688689.json).
- The vault is funded with 50 PROS from the challenge's Event Treasury, and Fleet paid for all twelve `0x53` transactions recorded in `evidence/` as sponsored: six in the run above, Account B's control, three from our own test of the live app and two by an outside tester.

## Specification

The full contract spec, with state, invariants and the payoff table, is in [`docs/SPEC.md`](docs/SPEC.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
