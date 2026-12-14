# Fleet

Most gas sponsors limit how much they lose. Fleet gets paid: users prepay in USDC, and each sponsored transaction is charged in USDC inside `willPay`, even if the app call then reverts.

[![CI](https://github.com/Techkeyy/fleet/actions/workflows/test.yml/badge.svg)](https://github.com/Techkeyy/fleet/actions/workflows/test.yml)

Fleet is one Solidity contract, `src/Fleet.sol`, for Pharos transaction type `0x53`. It sponsors gas for users who hold a USDC credit, and it refills the Pharos sponsor vault by buying PROS back from anyone who sells it at a posted price.

## The problem

A sponsor that pays gas for users takes on the cost of every transaction. Failed calls cost it gas too. The usual answer is a quota or an allowlist, which slows the loss but still leaves the sponsor needing new funds.

Fleet moves the payment to the start. Users fund a USDC balance, the charge for each sponsored transaction is taken from that balance inside `willPay`, and the USDC collected is used to buy PROS for the vault. Users need no PROS to send a sponsored transaction.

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

## What is proven and what is not

| Claim | Status | Evidence |
|---|---|---|
| Declined transactions charge nothing: low credit, over signed max, spoofed sender, bad `payerData`, saturated quote | Tested locally | `test_payoff_declined_*` in `test/Fleet.t.sol` |
| A charge never exceeds the signed maximum | Tested locally | `test_payoff_declined_overSignedMax_I5` |
| At a constant price, each charge buys back at least the worst-case PROS | Tested locally, fuzzed | `testFuzz_I3_chargeBuysBackWorstCasePROS` |
| USDC held covers all credit, spent and earned | Invariant test, local | `invariant_I1_solvent` |
| The owner cannot change credit or move USDC directly | Tested locally, invariant | `test_accessControl_ownerFunctions`, `invariant_I2_ownerCannotTouchCreditOrUSDC` |
| `willPay` writes the sender's storage slot and no other | Tested locally | `test_I4_willPayWritesExactlyOneSlot_theSenders` |
| Pharos keeps a sponsor's charge when the app call reverts | Confirmed live on Pharos's own ChallengeSponsor: the call failed, the sender paid 0 PROS, the budget was still spent. Modelled locally for Fleet, not yet run through Fleet | [`evidence/live-envelope.json`](evidence/live-envelope.json), `test_localModel_approvedThenTargetReverts_chargeStays` |
| The client's `0x53` transactions are accepted by the network | Confirmed live, one succeeding call and one reverting call | [`0x0d76f3ff`](https://atlantic.pharosscan.xyz/tx/0x0d76f3ff7f9a9e10a779e396c7212c63448590b9aa648edc78fd4c74de26419c), [`0x22acb898`](https://atlantic.pharosscan.xyz/tx/0x22acb898cb59899f6078b56925493e8d7c3436552fa7e8f223ad2feedfd10b38) |
| `open` works with a real USDC authorization | Fork test, live Atlantic with Circle test USDC | `test_fork_open_realUSDC_thenWithdraw` |
| `refill` works against the live registry | Fork test | `test_fork_refill_realRegistry_lockFor` |
| Direct `lockFor` works against the live registry | Fork test | `test_fork_directLockFor_realRegistry` |
| The owner's vault exit works against the live registry | Fork test | `test_fork_ownerExitVault_realRegistry` |
| USDC domain separator matches the expected name and version | Fork test | `test_fork_domainSeparatorMatchesNameUSDCVersion2` |
| Reentrancy is blocked through `open` and `refill` payouts | Tested locally | `test_reentrancy_throughOpenPROSForward`, `test_reentrancy_throughOpenHelperFeePayout`, `test_reentrancy_throughRefillPayout` |
| Independent review | An AI agent reviewed the code and found no critical issues. Its fixes are in. This is not a human audit | Review notes, not linked |

Not proven yet:

- A `0x53` transaction sent through Fleet on Pharos. None has been sent.
- That Fleet's own USDC charge survives a reverting call on the live network.
- Fleet with a funded vault. The contract is deployed, but the vault holds no PROS yet, so it cannot sponsor anything.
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

[fleet-pharos.vercel.app](https://fleet-pharos.vercel.app) runs the whole flow in a browser on Pharos Atlantic testnet: create a test account, load USDC, send without PROS, withdraw. The source is in `web/`.

Loading and sending stay off until Fleet's vault is funded. The page reads the vault live and switches on by itself. A small helper submits each first deposit for a fixed 0.01 USDC fee.

## Client

`client/` is a small JavaScript library and command line tool (ethers v6). It signs the USDC authorization, previews a sponsored transaction and explains why it would fail, sends it, and reports who paid.

```bash
cd client
npm ci
npm test
node bin/fleet.js doctor   # read-only check of the live contract
```

Until the vault is funded, `doctor` reports it as empty. One test needs `anvil` and skips without it.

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
- Refill like anyone else.

The owner cannot:

- Change any user's credit.
- Move USDC directly.
- Pause withdrawals.
- Charge more than the maximum a user signed.

The owner address is fixed at deployment.

## Known limits

- Users pay for the gas they reserve, not the gas they use. Keep the gas limit tight.
- A signed maximum far above the quote lets a price change charge more. Sign a maximum close to the quote.
- The price is set by the owner, not an oracle. If PROS rises faster than the price can move, the vault loses value.
- `open` can be copied by another helper, who then earns the helper fee. The user's credit and activation are the same either way.
- `collect` writes the charged user's storage slot, so calling it can serialise that user's own transactions. It does not affect other users.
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
- An independent review by an AI agent found no critical issues, and its fixes are in.
- Deployed on Atlantic with a 2 gwei gas price cap. Details are in [`deployments/688689.json`](deployments/688689.json).
- The vault is not funded yet, so no `0x53` transaction has been sent through Fleet.

## Specification

The full contract spec, with state, invariants and the payoff table, is in [`docs/SPEC.md`](docs/SPEC.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
