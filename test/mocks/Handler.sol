// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {ISponsor} from "../../src/ISponsor.sol";
import {Fleet} from "../../src/Fleet.sol";
import {AuthSigner, MockUSDC, MockRegistry} from "./Mocks.sol";

/// Random sequence of user, helper, refiller, owner and donor actions for the invariant tests.
contract Handler is AuthSigner {
    Fleet public fleet;
    MockUSDC public usdc;
    address public owner;
    uint256[3] pks;
    address[3] public actors;
    address[] users;
    address constant REFILLER = address(0xFEED);
    uint256 saltCtr;
    bool public ownerBrokeIt;

    constructor(Fleet _fleet, MockUSDC _usdc, address _owner) {
        fleet = _fleet;
        usdc = _usdc;
        owner = _owner;
        for (uint256 i; i < 3; i++) {
            pks[i] = 0xA11CE + i;
            actors[i] = vm.addr(pks[i]);
            users.push(actors[i]);
        }
        vm.deal(REFILLER, type(uint128).max);
    }

    function _sign(uint256 who, uint256 amount, uint256 fee, bytes32 salt)
        internal
        view
        returns (uint8, bytes32, bytes32)
    {
        address u = actors[who];
        return _signAuth(
            pks[who], usdc.DOMAIN_SEPARATOR(), u, address(fleet), amount, 0, type(uint256).max, _nonce(u, fee, salt)
        );
    }

    function open(uint256 who, uint256 amount, uint256 fee) external {
        vm.deal(address(0xBEEF), 1);
        who %= 3;
        amount = bound(amount, 1, 1e12);
        fee = bound(fee, 0, amount);
        usdc.mint(actors[who], amount);
        bytes32 salt = bytes32(++saltCtr);
        (uint8 v, bytes32 r, bytes32 s) = _sign(who, amount, fee, salt);
        vm.prank(address(0xBEEF));
        fleet.open{value: 1}(actors[who], amount, fee, 0, type(uint256).max, salt, v, r, s);
    }

    function charge(uint256 who, uint256 gasLimit, uint256 maxFee, uint256 maxCharge) external {
        who %= 3;
        ISponsor.PaymentContext memory c;
        c.sender = actors[who];
        c.gasLimit = uint64(bound(gasLimit, 0, 5e6));
        c.maxFeePerGas = bound(maxFee, 0, 1e11);
        c.calls = new ISponsor.Call[](0);
        c.payerData = abi.encode(bound(maxCharge, 0, 1e10));
        vm.prank(actors[who]);
        fleet.willPay(c);
    }

    function withdraw(uint256 who, uint256 amount) external {
        who %= 3;
        (uint128 credit,) = fleet.accounts(actors[who]);
        vm.prank(actors[who]);
        fleet.withdraw(bound(amount, 0, credit));
    }

    function collect() external {
        fleet.collect(users);
    }

    function refill(uint256 value) external {
        value = bound(value, 0, 1e18);
        vm.prank(REFILLER);
        try fleet.refill{value: value}(users, 0) {} catch {}
    }

    function donate(uint256 amount) external {
        usdc.mint(address(fleet), bound(amount, 0, 1e9));
    }

    function ownerOp(uint256 op, uint256 x) external {
        (bytes32 h0, uint256 b0) = _snap();
        vm.startPrank(owner);
        op %= 4;
        if (op == 0) {
            skip(1 days);
            uint256 p = fleet.price();
            fleet.setPrice(uint64(bound(x, p - p / 5, p + p / 5)));
        }
        else if (op == 1) fleet.setMaxGasPrice(x);
        else if (op == 2) try fleet.exitVault() {} catch {}
        else {
            vm.roll(block.number + 1);
            try fleet.claimVault() {} catch {}
        }
        vm.stopPrank();
        (bytes32 h1, uint256 b1) = _snap();
        if (h0 != h1 || b0 != b1) ownerBrokeIt = true;
    }

    function _snap() internal view returns (bytes32 h, uint256 bal) {
        for (uint256 i; i < 3; i++) {
            (uint128 c,) = fleet.accounts(actors[i]);
            h = keccak256(abi.encode(h, c));
        }
        bal = usdc.balanceOf(address(fleet));
    }

    /// Sum of everything Fleet owes in USDC.
    function liabilities() external view returns (uint256 t) {
        for (uint256 i; i < 3; i++) {
            (uint128 c, uint128 s) = fleet.accounts(actors[i]);
            t += uint256(c) + s;
        }
        t += fleet.earned();
    }
}
