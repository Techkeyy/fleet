# Fleet

**Use Pharos with only USDC. Fleet pays the network fee in PROS and charges you in USDC.**

**[Live app](https://fleet-pharos.vercel.app/app)** · **[Demo video](https://youtu.be/jXltSs-GanI)** · **[Challenge proof](SUBMISSION_PROOF.md)** · **[A sponsored transaction on chain](https://atlantic.pharosscan.xyz/tx/0x8b06af1ee027ba6eb415f4668781bd33952b667a27eece1e28c47ba9326af2a1)** · [Contract](src/Fleet.sol) · [Evidence files](evidence/)

Pharos charges every network fee in PROS. Someone who holds USDC and no PROS cannot send that USDC, or even use an app to swap it.

> *"I have 50 USDC in my account. Why can't I send 5 of it?"*

Fleet is a gas sponsor for people in that position, and for apps that serve them. Users load a small USDC balance once. After that Fleet pays the PROS fee for each transaction and takes a USDC charge, shown before they confirm. Unused balance can be withdrawn.

<sub>Built for the Pharos "Build Gasless on Pharos" developer challenge, Track 1, custom `willPay` sponsor. Runs on Pharos Atlantic testnet with test money.</sub>

[![Watch the Fleet demo video, 83 seconds](docs/images/demo.jpg)](https://youtu.be/jXltSs-GanI)

<sub>Watch the 83-second demo. The app footage is the live site on testnet.</sub>

![Fleet's front page: "Out of PROS? Pay in USDC."](docs/images/home.png)

## Why this exists

A sponsor contract on Pharos decides in `willPay` whether to pay for a transaction. The usual policies are a quota per user or a list of approved apps. Both slow the spending, but every transaction still costs the sponsor money, including the ones that fail. When the vault is empty, someone has to fund it again.

Fleet charges for the gas inside `willPay`, before the app call runs. A failed call is paid for like any other, and the USDC collected buys the PROS that refills the vault.

```text
  QUOTA SPONSOR                          FLEET

  sponsor's PROS                         user's prepaid USDC
       |                                      |
       v                                      v
  pays for a transaction                 willPay charges it, or declines
       |                                      |
       v                                      v
  app call fails? sponsor loses          vault pays the PROS fee
       |                                 (app call fails? charge stands)
       v                                      |
  vault runs down, needs a donor              v
                                         anyone sells PROS to the vault
                                         for the collected USDC
```

| | Quota or allowlist | Fleet |
|---|---|---|
| Who bears the gas cost | The sponsor | The user, in USDC |
| A call that fails | Costs the sponsor | Still charged to the user |
| Who can use it | Accounts and apps the sponsor approves | Any account with a balance, calling any app |
| When the vault runs low | The sponsor adds funds | Anyone can refill it and receive the collected USDC |

## See it work

| Without Fleet | With Fleet |
|---|---|
| ![Without Fleet, a transfer stops at the network fee](docs/images/without-fleet.png) | ![With Fleet, the fee is paid and the transfer arrives](docs/images/with-fleet.png) |

The [live app](https://fleet-pharos.vercel.app/app) explains the idea, then lets you do it: get test USDC, load a card, send without PROS, watch a transaction fail, withdraw. It needs no wallet, and takes about two minutes.

![The live app after a full run, with the card, Fleet's vault level and the receipts](docs/images/app.png)

That picture is a real run on 2026-12-15. The account held 1 wei of PROS before and after [the send](https://atlantic.pharosscan.xyz/tx/0xa699107154a920c30d5cff5d93389bd30d79285690c69be5385fe7b1cec7212b), [the failing call](https://atlantic.pharosscan.xyz/tx/0xfa1146ee39331e97b5f005d767e628f9fcc9d35121deccd4f808c89f5ecb23d6) and [the withdrawal](https://atlantic.pharosscan.xyz/tx/0x1628a8cd92f59a33c64a88795c7e65913da69ba7f2a6ee5475a04701720a7e12).

## What it does

1. **Loads.** The user signs one USDC authorization, with no transaction of their own. Anyone can submit it to `open`, which credits the user's balance. A submitter can take a fee, but only the fee the user signed.
2. **Activates.** Pharos needs an address to have some PROS, or a past transaction, before it can send. A paid submitter must forward a little PROS with `open`, so a new account is ready at once.
3. **Charges or declines.** For each `0x53` transaction the node calls `willPay`. Fleet moves the quoted USDC from the user's credit to `spent`, or returns `false`. The user signs a maximum charge, and Fleet declines anything above it.
4. **Pays.** If `willPay` said yes, the network takes the PROS fee from Fleet's vault, whether the app call succeeds or not.
5. **Refills.** Anyone can send PROS to `refill`. Fleet locks it in its vault and pays the sender the collected USDC, at Fleet's price plus 5%.
6. **Returns.** The user withdraws unused credit at any time. Fleet pays the fee for that too while it is sponsoring.

```mermaid
flowchart LR
    A[User loads USDC<br/>open] --> B[Node calls willPay<br/>charge or decline]
    B --> C[Vault pays<br/>the PROS fee]
    C --> D[Anyone sells PROS<br/>refill]
    D -->|PROS into the vault| C
    B -->|USDC collected| D
```

### Why the vault stays whole

| | |
|---|---|
| Charge | `gasLimit x maxFeePerGas`, the most the transaction can cost, times Fleet's price, plus 10%, rounded up |
| Paid to a refiller | Fleet's price plus 5% |
| Left over | At a constant price, every charge buys back at least the worst-case PROS, with about 4.8% to spare (1.10 / 1.05) |
| What can break it | PROS rising between a charge and a refill. The owner can move the price by at most 20%, once a day |

## Quickstart

No key, no wallet, nothing sent. You need Node 20 or newer.

```bash
git clone --recurse-submodules https://github.com/Techkeyy/fleet.git
cd fleet/client
npm ci
node bin/fleet.js doctor              # is the live contract ready to sponsor?
node scripts/verify-evidence.mjs      # recheck every claim below against the chain
```

`verify-evidence` recomputes who paid for all 13 recorded `0x53` transactions from receipts, balances and the vault, then asks the live contract seven approve-or-decline questions at fixed blocks. It ends with:

```text
All checks passed: 13 transactions and 7 limits.
```

### Run the tests

With [Foundry](https://book.getfoundry.sh/getting-started/installation), tested on 1.7.1, from the repository root:

```bash
forge test                                        # 41 contract tests
FOUNDRY_PROFILE=fork forge test --match-path test/FleetFork.t.sol \
  --fork-url https://atlantic.dplabs-internal.com # 5 more, against the live registry and Circle's test USDC
(cd client && npm test)                           # 22 client tests
(cd web && npm ci && npm test)                    # 31 web tests
```

To check that the live contract is the one in this repository, run `forge build`, then `node scripts/verify-bytecode.mjs` in `client/`. It compares all 7,099 bytes and prints the three addresses set at deployment.

### Use your own account

You need test USDC and a little PROS for the first deposit. Put the key in an environment variable and pass the variable's name, never the key. Without `--yes`, each command only shows what it would do.

```bash
export MY_KEY=...   # a testnet-only key
node bin/fleet.js open --key-env MY_KEY --amount 0.1 --yes
node bin/fleet.js send --key-env MY_KEY --yes \
  --to 0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983 \
  --data 0xa444f5e90000000000000000000000000000000000000000000000000000000000000001
node bin/fleet.js withdraw --key-env MY_KEY --yes
```

`send` calls the challenge's `ReferenceApp.run(1)` and prints who paid. Change the last digit to `0` for a call that fails: the result is `TARGET_REVERTED` and the USDC charge stands. Skip `open` with a new account and the preview answers `NOT_ENOUGH_CREDIT`.

If Circle's faucet is down for Pharos, claim test USDC on Arc Testnet and move it with `scripts/bridge-usdc.mjs`, which uses Circle's CCTP bridge.

### Use Fleet in your app

There is no sign-up or approval. For an account that has credit:

```js
import { ATLANTIC, prepare, preview, send } from './client/src/fleet.js';

const tx = await prepare(provider, ATLANTIC, { from: wallet.address, to: yourContract, data });
const check = await preview(provider, tx);   // check.ok, check.reasons
if (check.ok) console.log(await send(provider, wallet, tx)); // who paid, and the USDC charge
```

`wallet` is an ethers v6 `Wallet`. Browser wallets such as MetaMask cannot sign `0x53` transactions yet, so this suits apps that hold a key for the user.

## Proven on Pharos Atlantic

Fleet's vault was funded with 50 PROS from the challenge's Event Treasury. It paid for twelve recorded transactions and declined one. In every sponsored transaction the sender paid 0 PROS and was charged exactly the quoted USDC.

| Claim | Transaction | What the chain shows |
|---|---|---|
| A new account with USDC and 1 wei of PROS can send | [`0xefa9ff49`](https://atlantic.pharosscan.xyz/tx/0xefa9ff49c158757a1f66f4e923ed8b0d1e463de5d263b511e2a8c3f4bc7d7eda) | Sent 0.5 USDC, charged 0.000069 USDC |
| A failing app call is still paid for | [`0xd7e8af43`](https://atlantic.pharosscan.xyz/tx/0xd7e8af43c078a3daf91b8a3b910313e35069049108ddda35417bc0cf8465a304) | Reverted on purpose, charged 0.000069 USDC |
| An account with no credit is declined | [`0x87a5791a`](https://atlantic.pharosscan.xyz/tx/0x87a5791ada6127367c1eeadbc529347eac4a6e1d259b5b3e4f959d953ea92081) | Vault paid nothing, no USDC charged |
| Account B control | [`0x8b06af1e`](https://atlantic.pharosscan.xyz/tx/0x8b06af1ee027ba6eb415f4668781bd33952b667a27eece1e28c47ba9326af2a1) | Success, B paid 0 PROS, charged 0.000045 USDC |
| Collected USDC refills the vault | [`0xc5867539`](https://atlantic.pharosscan.xyz/tx/0xc5867539211051293ca0d4639f63a90db3d70d02aa51a3c9b9addb43a8f3dd35) | Bought 0.000387 PROS. The six transactions of that run cost 0.000296 |
| Someone outside the team can use it | [`0x788b263e`](https://atlantic.pharosscan.xyz/tx/0x788b263e75986d68305f2291d6cdb1eb685fb43a9cabcb6b1d0e3c387329b73e) | A friend of the team, twice, from the live app |

[`SUBMISSION_PROOF.md`](SUBMISSION_PROOF.md) has the two boundaries, all 13 transactions, how each fee is attributed, and the vault settled to the last digit.

**Not proven yet:** a refill by an outside PROS seller (ours came from our own wallet), use by more than one person outside the team, and how the vault holds up when PROS moves a lot.

## How we tried to break it

| Attempt | Result | Checked by |
|---|---|---|
| Send with no credit | Declined, nothing charged | Live, [`0x87a5791a`](https://atlantic.pharosscan.xyz/tx/0x87a5791ada6127367c1eeadbc529347eac4a6e1d259b5b3e4f959d953ea92081) |
| Drain the vault with calls that fail | Each failed call is charged in full | Live, three times |
| Ask one gas more than the credit covers | Declined. One less is approved | Live contract, `verify-evidence` |
| Charge one unit above the signed maximum | Declined | Live contract, `verify-evidence` |
| Spend someone else's credit by naming them as sender | Declined | Live contract, `test_payoff_declined_spoofedSender` |
| Send malformed data, or a gas price too big to multiply | Declined without reverting | `test_payoff_declined_badPayerData`, `test_payoff_declined_quoteOverflowSaturates` |
| Replay a deposit, or change its fee, user or amount | The USDC signature fails | `test_open_replayFails`, `test_open_changedHelperFee_failsSignature`, `test_open_changedUserOrAmountOrSalt_failsSignature` |
| Reenter through a PROS or USDC payout | Blocked | `test_reentrancy_*` (3 tests) |
| Use owner powers to take user credit | Not possible in any tested sequence | `invariant_I2_ownerCannotTouchCreditOrUSDC` |
| Make Fleet owe more USDC than it holds | Not possible in any tested sequence | `invariant_I1_solvent` |
| Slow other users down by sharing storage | `willPay` writes one slot, the sender's | `test_I4_willPayWritesExactlyOneSlot_theSenders` |
| Drop the connection during a broadcast | The client never sends twice, and always gives the hash | `client/test/send.test.js` |
| Raise the PROS price between a charge and a refill | **The vault can lose.** The user is protected by the signed maximum | `test_payoff_priceRises_signedMaxProtectsUser_fleetCanLose` |

**Fleet never approves a transaction it has not already charged for.** The charge happens inside `willPay`, the same call that approves it.

Two AI reviews and our own audit are written up in [`docs/REVIEW.md`](docs/REVIEW.md). None of them is a human audit.

## Architecture

| Path | Job |
|---|---|
| [`src/Fleet.sol`](src/Fleet.sol) | The sponsor: credit, charges, refills, owner limits. No dependencies |
| [`src/ISponsor.sol`](src/ISponsor.sol) | Pharos sponsor and registry interfaces |
| [`client/src/fleet.js`](client/src/fleet.js) | Quotes, previews, sends and reports who paid |
| [`client/src/sponsored_tx.js`](client/src/sponsored_tx.js) | Signs `0x53` transactions. Unmodified from the Pharos starter kit |
| [`client/bin/fleet.js`](client/bin/fleet.js) | Command line, dry run by default |
| [`client/scripts/`](client/scripts) | Evidence and bytecode checks, the live run, the USDC bridge |
| [`web/`](web) | The live app. `web/api/open.js` submits first deposits for 0.01 USDC, `web/api/starter.js` gives new accounts 0.25 test USDC while stock lasts |
| [`docs/SPEC.md`](docs/SPEC.md) | State, invariants and who pays in each case |

### Contract functions

| Function | Who | What it does |
|---|---|---|
| `willPay(ctx)` | The node, as the sender | Charges the quote, or returns `false` |
| `quote(gasLimit, maxFeePerGas)` | Anyone | The USDC charge. `willPay` uses the same function |
| `open(...)` | Anyone, with the user's signature | Credits the user, pays the submitter's fee, activates the address |
| `withdraw(amount)` | The user | Returns their credit. The contract has no way to pause it |
| `collect(users)` | Anyone | Moves charged USDC to where refills are paid from |
| `refill(users, minUsdcOut)` | Anyone | Takes PROS for the vault, pays collected USDC |
| `setPrice`, `setMaxGasPrice` | Owner | Price, at most 20% once a day. The registry's gas price cap |
| `exitVault`, `claimVault` | Owner | Take the vault's PROS out, after the registry's delay |

### What the owner can and cannot do

| Can | Cannot |
|---|---|
| Move the price by up to 20%, once a day | Change any user's credit |
| Set the gas price cap. A low cap stops sponsorship | Charge more than the maximum a user signed |
| **Withdraw the whole PROS vault**, which stops sponsorship | Take credit or uncollected charges directly |
| Refill like anyone else, and so take the collected USDC | Block withdrawals in the contract |

**If sponsorship stops, your credit stays yours, but withdrawing it then costs a little PROS.** An account with none must get some first. The owner address is fixed at deployment.

## Known limits

- Users pay for the gas they reserve, not the gas they use. In the live run a USDC transfer was charged about twice its real network cost.
- The price is set by the owner, not an oracle. The 0.62 USDC per PROS used here is a test value.
- A signed maximum far above the quote lets a price change charge more. The client signs the quote plus 5%.
- Another submitter can copy an `open` and earn its fee. The user gets the same credit either way.
- `collect` writes the charged user's storage slot, so it can hold up that user's own next transaction, and nobody else's.
- `open`, `withdraw`, `refill` and `claimVault` share one lock slot, so Pharos may not run them in parallel. Other sponsored calls never touch it.
- `Charged` can be emitted by calling `willPay` directly. It proves a USDC charge, not a sponsored transaction, so check the receipt too.
- If Circle pauses USDC or blocks Fleet's address, balances are stuck until that is lifted.

## Addresses

Pharos Atlantic testnet, chain ID `688689`. Deployment details are in [`deployments/688689.json`](deployments/688689.json).

| | |
|---|---|
| Fleet | [`0x9DAA8C46A7E701c6c27D0fF81420E2b9dfe2F84B`](https://atlantic.pharosscan.xyz/address/0x9DAA8C46A7E701c6c27D0fF81420E2b9dfe2F84B) |
| SponsorRegistry | [`0x6971878d08a820dcd2ac83a879752788ade4f6c5`](https://atlantic.pharosscan.xyz/address/0x6971878d08a820dcd2ac83a879752788ade4f6c5) |
| Test USDC (Circle) | [`0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B`](https://atlantic.pharosscan.xyz/address/0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B) |

## License

Apache-2.0. See [LICENSE](LICENSE).
