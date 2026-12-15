# Review notes

Two AI agents reviewed Fleet without having written it: one read the contract on 2026-12-14 before deployment, the other read the public repository, the source and the chain evidence on 2026-12-15 as a challenge judge would. Neither found a critical bug. This is not a human audit.

## Before deployment

| Finding | Result |
|---|---|
| The owner could set any price | Fixed. At most 20% a day |
| `willPay` reverted when the quote overflowed | Fixed. The quote saturates and `willPay` returns `false` |
| A paid helper could skip activating the user | Fixed. `open` requires a paid helper to forward PROS. Found by the author |
| The reentrancy lock shared the `price` slot, which every sponsored transaction reads | Fixed. The lock has its own slot. Found by the author |
| The reentrancy test was too weak | Fixed |
| Another helper can copy an `open` and earn the fee | Accepted, disclosed |
| `collect` can conflict with the charged user's own transactions | Accepted, disclosed |
| `Charged` can be emitted by calling `willPay` directly | Accepted, disclosed |

## After deployment

The deployed contract holds the challenge's PROS, so it was not redeployed. These are described in the README instead.

| Finding | Result |
|---|---|
| If the owner stops sponsorship, a user with no PROS cannot withdraw until they get some | Disclosed. A future version should give notice before a vault exit |
| The owner can refill to take the collected USDC, then exit the vault to get the PROS back | Disclosed. Collected USDC is Fleet's income, not user credit |
| `open`, `withdraw`, `refill` and `claimVault` share one lock slot, so they can conflict with each other | Disclosed. Other sponsored calls never touch it |
| The decline in Boundary 1 was inferred from the receipt, not asked of the contract | Fixed. `verify-evidence.mjs` now asks `willPay` with the same inputs one block earlier |
| The README did not say that two early test transactions used a different sponsor | Fixed |
| The README used Account A and "test user" before explaining them | Fixed |

## Our own audit before submitting

On 2026-12-15 we checked every file, every claim and the live site against the code. The contract needed no change.

| Finding | Result |
|---|---|
| The explorer does not show verified source for Fleet | Added `client/scripts/verify-bytecode.mjs`. The live code matches this repository byte for byte |
| The client could lose a transaction's hash if the connection dropped after sending | Fixed, with tests. It still never sends twice |
| The site could say loading was online when its wallet was too low to submit | Fixed, with a test |
| A deposit for an account with its own code could use more of the site wallet's gas than expected | Fixed. The site now sets a gas limit |
| Bad command line input printed a stack trace | Fixed, with tests |
| `ws`, used by ethers, had a published advisory | Updated |
