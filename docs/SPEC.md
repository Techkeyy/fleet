# Fleet contract spec

One contract, `src/Fleet.sol`, Solidity 0.8.24, evm `paris`, optimizer 200. No dependencies except forge-std in tests.

## State
- immutable: `registry`, `usdc` (6 decimals), `owner`
- `uint64 price`: USDC base units per 1 PROS (1e18 wei). Example 620000 = $0.62
- `struct Account { uint128 credit; uint128 spent; }`, `mapping(address => Account) accounts`. One slot per user.
- `uint256 earned`: collected USDC available to refillers
- reentrancy lock on open, withdraw, refill, claimVault; stored away from `price` so it never conflicts with willPay reads
- constructor: `(registry, usdc, owner, price)`, price non-zero
- constants: `MARGIN_BPS = 1000`, `REFILL_BONUS_BPS = 500`

## Functions
1. `willPay(ctx) returns (bool)`: exact Pharos struct, selector 0x1e0cf379. Return false (never revert) when: `ctx.sender != msg.sender`; payerData is not exactly 32 bytes; maxFeePerGas > type(uint128).max; charge > signed max; credit < charge. Otherwise move `charge` from credit to spent in one slot write, emit `Charged(sender, charge, gasLimit, maxFeePerGas)`, return true. `payerData = abi.encode(uint256 maxCharge)`. No external calls, no block values, no target allowlist, no quota.
2. `quote(gasLimit, maxFeePerGas) view`: `ceil(gasLimit * maxFeePerGas * price * (10000 + MARGIN_BPS) / (1e18 * 10000))`. willPay uses the same function.
3. `open(user, amount, helperFee, validAfter, validBefore, salt, v, r, s) payable`: anyone may submit. `nonce = keccak256(abi.encode(user, helperFee, salt))`, so one USDC signature also fixes the helper fee. Calls `usdc.receiveWithAuthorization(user, address(this), amount, ...)`. Requires helperFee <= amount, and msg.value > 0 when helperFee > 0 (a paid helper must activate the user). Credits `amount - helperFee`, pays helperFee to msg.sender, forwards msg.value to user (activates a new address). Also the top-up path.
4. `withdraw(uint256 amount)`: msg.sender's credit only; `type(uint256).max` means all. Never pausable.
5. `collect(address[] users)`: anyone; moves each `spent` into `earned`.
6. `refill(address[] users, uint256 minUsdcOut) payable`: collect, then `out = msg.value * price * (10000 + REFILL_BONUS_BPS) / (1e18 * 10000)` rounded down; require out <= earned and out >= minUsdcOut; `registry.lockFor{value}(address(this))`; pay out to msg.sender.
7. Owner only: `setPrice(uint64)` (non-zero, at most 20% up or down, at most once per day), `setMaxGasPrice(uint256)`, `exitVault()` (registry.withdraw of full locked balance), `claimVault()` (registry.claim, then send the received PROS to owner).
8. `supportsInterface`: true for 0x01ffc9a7 and 0x1e0cf379, false for 0xffffffff. `receive()` accepts PROS from the registry only.

## Invariants
- I1 `usdc.balanceOf(fleet) >= sum(credit) + sum(spent) + earned`
- I2 no owner function changes any credit or moves USDC directly
- I3 at a constant price, USDC charged for a transaction always buys back at least `gasLimit * maxFeePerGas` PROS through `refill`
- I4 willPay writes exactly one storage slot, the sender's
- I5 charge never exceeds the signed maximum

## Payoff table (each row needs a test)
| State | User | Fleet |
|---|---|---|
| App call succeeds | charged the quote | whole |
| App call reverts | charged the quote | whole |
| Declined: low credit, over max, spoofed sender, bad payerData | nothing charged | nothing spent |
| Vault empty or exiting | can still withdraw credit | no cost |
| Nobody refills | can still withdraw credit | owner or anyone can refill later |
| Price rises between charge and refill | protected by signed max | can lose; disclosed limit |

## What the owner can and cannot do
Can: move the price up to 20% once a day; set the gas price cap, which can stop sponsorship; take the whole PROS vault out through `exitVault` and `claimVault`; refill like anyone else, and so take the collected USDC.
Cannot: touch a user's credit, block withdrawals in the contract, or charge above the maximum a user signed. The owner address is fixed at deployment.

## Known limits
- Users pay for the gas they reserve, not the gas they use. Size the gas limit tightly.
- Sign a maximum close to the quote. A loose maximum lets a price change charge more.
- The price is set by the owner, not an oracle. If PROS rises faster than the price moves, the vault loses money.
- `open` can be copied by another helper, who then earns the helper fee. The user's credit and activation are the same either way.
- `collect` writes the charged user's slot, so calling it can serialise that user's own transactions. It does not affect other users.
- `Charged` can be emitted by calling `willPay` directly. It is proof of a USDC charge, not of a sponsored transaction. Check the receipt too.
- Withdrawing needs gas. If the vault is down, or the owner has taken it out, the user needs a little PROS.
- `open`, `withdraw`, `refill` and `claimVault` share one lock slot, so Pharos may not run them in parallel with each other. Other sponsored calls never touch it.
- If Circle pauses USDC or blocks Fleet's address, balances are stuck until that is lifted.
