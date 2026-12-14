// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {ISponsor, ISponsorRegistry} from "../src/ISponsor.sol";
import {Fleet} from "../src/Fleet.sol";
import {AuthSigner} from "./mocks/Mocks.sol";

interface IRealUSDC {
    function balanceOf(address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// Run with: forge test --match-path test/FleetFork.t.sol --fork-url https://atlantic.dplabs-internal.com
/// Without a fork URL every test skips, so plain `forge test` passes offline.
contract FleetForkTest is AuthSigner {
    address constant REGISTRY = 0x6971878D08a820dCd2ac83a879752788aDE4F6C5;
    address constant USDC = 0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B;

    Fleet fleet;
    address owner = makeAddr("owner");
    address helper = makeAddr("helper");
    address refiller = makeAddr("refiller");
    address user;
    uint256 userPk;

    modifier forkOnly() {
        if (block.chainid != 688689 || REGISTRY.code.length == 0) vm.skip(true);
        _;
    }

    function _setup() internal {
        fleet = new Fleet(REGISTRY, USDC, owner, 620000);
        (user, userPk) = makeAddrAndKey("forkuser");
        vm.deal(helper, 10 ether);
        vm.deal(refiller, 10 ether);
    }

    function _open(uint256 amount, uint256 fee, uint256 value) internal {
        deal(USDC, user, amount);
        bytes32 salt = bytes32(uint256(1));
        (uint8 v, bytes32 r, bytes32 s) = _signAuth(
            userPk, IRealUSDC(USDC).DOMAIN_SEPARATOR(), user, address(fleet), amount, 0, type(uint256).max,
            _nonce(user, fee, salt)
        );
        vm.prank(helper);
        fleet.open{value: value}(user, amount, fee, 0, type(uint256).max, salt, v, r, s);
    }

    function test_fork_domainSeparatorMatchesNameUSDCVersion2() public forkOnly {
        bytes32 expected = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("USDC"),
                keccak256("2"),
                block.chainid,
                USDC
            )
        );
        assertEq(IRealUSDC(USDC).DOMAIN_SEPARATOR(), expected);
    }

    function test_fork_open_realUSDC_thenWithdraw() public forkOnly {
        _setup();
        uint256 userPros = user.balance;
        _open(1_000_000, 5_000, 0.5 ether);
        (uint128 credit,) = fleet.accounts(user);
        assertEq(credit, 995_000);
        assertEq(IRealUSDC(USDC).balanceOf(helper), 5_000);
        assertEq(IRealUSDC(USDC).balanceOf(address(fleet)), 995_000);
        assertEq(user.balance - userPros, 0.5 ether);

        vm.prank(user);
        fleet.withdraw(type(uint256).max);
        assertEq(IRealUSDC(USDC).balanceOf(user), 995_000);
        assertEq(IRealUSDC(USDC).balanceOf(address(fleet)), 0);
    }

    function test_fork_refill_realRegistry_lockFor() public forkOnly {
        _setup();
        _open(1_000_000, 0, 0);
        uint64 gl = 1_000_000;
        uint256 mf = 10 gwei;
        ISponsor.PaymentContext memory c;
        c.chainId = block.chainid;
        c.sender = user;
        c.gasLimit = gl;
        c.maxFeePerGas = mf;
        c.calls = new ISponsor.Call[](0);
        c.payerData = abi.encode(uint256(6820));
        vm.prank(user);
        assertTrue(fleet.willPay(c));

        uint256 w = uint256(gl) * mf;
        uint256 before = ISponsorRegistry(REGISTRY).lockedBalanceOf(address(fleet));
        address[] memory us = new address[](1);
        us[0] = user;
        vm.prank(refiller);
        fleet.refill{value: w}(us, 6510);
        assertEq(ISponsorRegistry(REGISTRY).lockedBalanceOf(address(fleet)), before + w);
        assertEq(IRealUSDC(USDC).balanceOf(refiller), 6510);
    }

    function test_fork_directLockFor_realRegistry() public forkOnly {
        _setup();
        ISponsorRegistry reg = ISponsorRegistry(REGISTRY);
        uint256 before = reg.lockedBalanceOf(address(fleet));
        vm.deal(address(this), 1 ether);
        reg.lockFor{value: 1 ether}(address(fleet));
        assertEq(reg.lockedBalanceOf(address(fleet)), before + 1 ether);
    }

    function test_fork_ownerExitVault_realRegistry() public forkOnly {
        _setup();
        ISponsorRegistry reg = ISponsorRegistry(REGISTRY);
        vm.deal(address(this), 1 ether);
        reg.lockFor{value: 1 ether}(address(fleet));
        vm.prank(owner);
        fleet.exitVault();
        (uint256 amount, uint256 readyBlock) = reg.withdrawalOf(address(fleet));
        assertEq(amount, 1 ether);
        assertGt(readyBlock, block.number);

        vm.roll(readyBlock + 1);
        uint256 before = owner.balance;
        vm.prank(owner);
        fleet.claimVault();
        assertEq(owner.balance - before, 1 ether);
        assertEq(reg.lockedBalanceOf(address(fleet)), 0);
    }
}
