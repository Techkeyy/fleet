// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {ISponsor, ISponsorRegistry} from "./ISponsor.sol";

interface IUSDC {
    function transfer(address to, uint256 amount) external returns (bool);
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @notice Gas sponsor for Pharos tx type 0x53. Users prepay USDC credit; each sponsored
/// transaction moves its quoted charge from credit to spent; anyone can sell PROS to the
/// contract at a fixed price to refill the registry vault and receive the collected USDC.
contract Fleet is ISponsor {
    uint256 public constant MARGIN_BPS = 1000; // charge = worst-case gas cost + 10%
    uint256 public constant REFILL_BONUS_BPS = 500; // refillers get 5% more USDC than the PROS price
    uint256 public constant MAX_PRICE_STEP_BPS = 2000; // one price change moves at most 20%
    uint256 public constant PRICE_DELAY = 1 days; // and at most once a day
    uint256 private constant SCALE = 1e18 * 10000; // 1e18 wei per PROS, 10000 bps

    struct Account {
        uint128 credit; // USDC the user can withdraw or have charged
        uint128 spent; // USDC charged, not yet collected into `earned`
    }

    ISponsorRegistry public immutable registry;
    IUSDC public immutable usdc;
    address public immutable owner;

    uint64 public price; // USDC base units per 1 PROS (1e18 wei)
    uint64 public priceSetAt; // timestamp of the last price change
    mapping(address => Account) public accounts;
    uint256 public earned; // collected USDC that refillers can claim
    /// Reentrancy lock. Kept out of the `price` slot: willPay reads that slot, so writing it on every
    /// open or withdraw would stop Pharos running sponsored transactions in parallel.
    bool private busy;

    event Charged(address indexed sender, uint256 charge, uint64 gasLimit, uint256 maxFeePerGas);
    event Opened(address indexed user, address indexed helper, uint256 credited, uint256 helperFee);
    event Withdrawn(address indexed user, uint256 amount);
    event Refilled(address indexed refiller, uint256 pros, uint256 usdcOut);
    event PriceSet(uint64 price);

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    modifier lock() {
        require(!busy, "reentrant");
        busy = true;
        _;
        busy = false;
    }

    constructor(address _registry, address _usdc, address _owner, uint64 _price) {
        require(_price != 0, "zero price");
        registry = ISponsorRegistry(_registry);
        usdc = IUSDC(_usdc);
        owner = _owner;
        price = _price;
        priceSetAt = uint64(block.timestamp);
    }

    /// @dev Called by the node as the transaction sender. Never reverts for bad input: it returns
    /// false instead, which rolls everything back. Writes exactly one slot: the sender's account.
    function willPay(PaymentContext calldata ctx) external returns (bool) {
        if (ctx.sender != msg.sender || ctx.payerData.length != 32 || ctx.maxFeePerGas > type(uint128).max) {
            return false;
        }
        uint256 charge = quote(ctx.gasLimit, uint128(ctx.maxFeePerGas));
        Account memory a = accounts[msg.sender];
        if (charge > abi.decode(ctx.payerData, (uint256)) || charge > a.credit) return false;
        uint256 spent = uint256(a.spent) + charge; // cannot overflow: charge <= a.credit
        if (spent > type(uint128).max) return false;
        a.credit -= uint128(charge);
        a.spent = uint128(spent);
        accounts[msg.sender] = a;
        emit Charged(msg.sender, charge, ctx.gasLimit, ctx.maxFeePerGas);
        return true;
    }

    /// @notice USDC charge for a transaction: worst-case PROS cost at `price`, plus MARGIN_BPS, rounded up.
    /// Saturates at uint256 max when the exact value would overflow (willPay then declines).
    function quote(uint64 gasLimit, uint128 maxFeePerGas) public view returns (uint256 q) {
        uint256 f = uint256(price) * (10000 + MARGIN_BPS);
        uint256 n = uint256(gasLimit) * maxFeePerGas;
        if (n > type(uint256).max / f) return type(uint256).max;
        n *= f;
        q = n / SCALE + (n % SCALE == 0 ? 0 : 1);
    }

    /// @notice Anyone may submit a user's signed USDC authorization. The signed nonce commits to
    /// the helper fee, so the helper cannot raise it. `msg.value` is forwarded to the user,
    /// which activates a new address. A paid helper must forward some.
    function open(
        address user,
        uint256 amount,
        uint256 helperFee,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 salt,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external payable lock {
        require(helperFee <= amount, "fee > amount");
        require(helperFee == 0 || msg.value != 0, "paid helper must activate");
        bytes32 nonce = keccak256(abi.encode(user, helperFee, salt));
        usdc.receiveWithAuthorization(user, address(this), amount, validAfter, validBefore, nonce, v, r, s);

        uint256 credit = uint256(accounts[user].credit) + (amount - helperFee);
        require(credit <= type(uint128).max, "credit overflow");
        accounts[user].credit = uint128(credit);
        emit Opened(user, msg.sender, amount - helperFee, helperFee);

        if (helperFee != 0) require(usdc.transfer(msg.sender, helperFee), "fee transfer");
        if (msg.value != 0) {
            (bool ok,) = user.call{value: msg.value}("");
            require(ok, "PROS forward failed");
        }
    }

    /// @notice Withdraw your own credit. Never pausable. `type(uint256).max` withdraws all.
    function withdraw(uint256 amount) external lock {
        Account storage a = accounts[msg.sender];
        if (amount == type(uint256).max) amount = a.credit;
        require(amount <= a.credit, "insufficient credit");
        a.credit -= uint128(amount);
        require(usdc.transfer(msg.sender, amount), "transfer");
        emit Withdrawn(msg.sender, amount);
    }

    /// @notice Move charged USDC into `earned`.
    function collect(address[] calldata users) public {
        uint256 total;
        for (uint256 i; i < users.length; i++) {
            uint128 s = accounts[users[i]].spent;
            if (s != 0) {
                accounts[users[i]].spent = 0;
                total += s;
            }
        }
        earned += total;
    }

    /// @notice Send PROS, it goes into this contract's registry vault; receive USDC at `price` plus a bonus.
    function refill(address[] calldata users, uint256 minUsdcOut) external payable lock {
        collect(users);
        uint256 out = msg.value * price * (10000 + REFILL_BONUS_BPS) / SCALE;
        require(out >= minUsdcOut, "below min out");
        require(out <= earned, "not enough earned");
        earned -= out;
        registry.lockFor{value: msg.value}(address(this));
        require(usdc.transfer(msg.sender, out), "transfer");
        emit Refilled(msg.sender, msg.value, out);
    }

    /// @notice Moves the price by at most 20%, at most once a day, so the owner cannot spike or crash it.
    function setPrice(uint64 newPrice) external onlyOwner {
        require(newPrice != 0, "zero price");
        require(block.timestamp >= priceSetAt + PRICE_DELAY, "price set too recently");
        uint256 step = uint256(price) * MAX_PRICE_STEP_BPS / 10000;
        require(newPrice <= price + step && newPrice >= price - step, "price step too big");
        price = newPrice;
        priceSetAt = uint64(block.timestamp);
        emit PriceSet(newPrice);
    }

    function setMaxGasPrice(uint256 maxGasPrice) external onlyOwner {
        registry.setMaxGasPrice(maxGasPrice);
    }

    /// @notice Start the registry exit of the full vault. Sponsorship stops until refilled.
    function exitVault() external onlyOwner {
        registry.withdraw(registry.lockedBalanceOf(address(this)));
    }

    /// @notice After the exit delay: claim the vault and forward the PROS to the owner.
    function claimVault() external onlyOwner lock {
        uint256 before = address(this).balance;
        registry.claim();
        (bool ok,) = owner.call{value: address(this).balance - before}("");
        require(ok, "PROS send failed");
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 || id == 0x1e0cf379;
    }

    receive() external payable {
        require(msg.sender == address(registry), "registry only");
    }
}
