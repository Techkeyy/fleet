// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {ISponsor} from "../src/ISponsor.sol";
import {Fleet} from "../src/Fleet.sol";
import {AuthSigner, MockUSDC, MockRegistry, Attacker} from "./mocks/Mocks.sol";
import {Handler} from "./mocks/Handler.sol";

contract Target {
    uint256 public x;

    function ok() external {
        x = 1;
    }

    function boom() external pure {
        revert("boom");
    }
}

contract FleetTest is AuthSigner {
    Fleet fleet;
    MockUSDC usdc;
    MockRegistry reg;
    Target target;
    address owner = makeAddr("owner");
    address helper = makeAddr("helper");
    address refiller = makeAddr("refiller");
    address user;
    uint256 userPk;
    uint256 saltCtr;

    uint64 constant PRICE = 620000; // $0.62 per PROS
    uint64 constant GL = 1_000_000;
    uint128 constant MF = 10 gwei;
    uint256 constant W = uint256(GL) * MF; // worst-case PROS cost: 0.01 PROS
    uint256 constant CHARGE = 6820; // W * 0.62 * 1.10 = $0.00682
    uint256 constant ACCOUNTS_SLOT = 1;

    function setUp() public {
        usdc = new MockUSDC();
        reg = new MockRegistry();
        target = new Target();
        fleet = new Fleet(address(reg), address(usdc), owner, PRICE);
        (user, userPk) = makeAddrAndKey("user");
        vm.deal(refiller, 100 ether);
        vm.deal(helper, 100 ether);
    }

    // ---------------------------------------------------------------- helpers

    function _sigFor(uint256 pk, address u, uint256 amount, uint256 fee, bytes32 salt)
        internal
        view
        returns (uint8, bytes32, bytes32)
    {
        return _signAuth(
            pk, usdc.DOMAIN_SEPARATOR(), u, address(fleet), amount, 0, type(uint256).max, _nonce(u, fee, salt)
        );
    }

    function _open(address u, uint256 pk, uint256 amount, uint256 fee, uint256 value) internal {
        usdc.mint(u, amount);
        bytes32 salt = bytes32(++saltCtr);
        (uint8 v, bytes32 r, bytes32 s) = _sigFor(pk, u, amount, fee, salt);
        vm.prank(helper);
        fleet.open{value: value}(u, amount, fee, 0, type(uint256).max, salt, v, r, s);
    }

    /// Sets a price directly, skipping the owner's step and delay limits.
    function _forcePrice(uint64 p) internal {
        vm.store(address(fleet), bytes32(0), bytes32(uint256(fleet.priceSetAt()) << 64 | p));
        assertEq(fleet.price(), p);
    }

    function _fund(uint256 credit) internal {
        _open(user, userPk, credit, 0, 0);
    }

    function _ctx(address sender, uint64 gl, uint256 mf, bytes memory pd)
        internal
        view
        returns (ISponsor.PaymentContext memory c)
    {
        c.chainId = 688689;
        c.sender = sender;
        c.gasLimit = gl;
        c.maxFeePerGas = mf;
        c.calls = new ISponsor.Call[](1);
        c.calls[0] = ISponsor.Call(address(target), 0, abi.encodeCall(Target.ok, ()));
        c.payerData = pd;
    }

    function _std() internal view returns (ISponsor.PaymentContext memory) {
        return _ctx(user, GL, MF, abi.encode(CHARGE));
    }

    function _acct(address u) internal view returns (uint256 c, uint256 s) {
        (uint128 a, uint128 b) = fleet.accounts(u);
        return (a, b);
    }

    function _writes(Vm.AccountAccess[] memory d) internal pure returns (uint256 n) {
        for (uint256 i; i < d.length; i++) {
            for (uint256 j; j < d[i].storageAccesses.length; j++) {
                if (d[i].storageAccesses[j].isWrite) n++;
            }
        }
    }

    /// willPay must return false, write nothing, emit nothing.
    function _assertDeclined(address caller, ISponsor.PaymentContext memory c) internal {
        (uint256 cr, uint256 sp) = _acct(user);
        uint256 er = fleet.earned();
        vm.recordLogs();
        vm.startStateDiffRecording();
        vm.prank(caller);
        bool ok = fleet.willPay(c);
        Vm.AccountAccess[] memory d = vm.stopAndReturnStateDiff();
        assertFalse(ok, "should decline");
        assertEq(_writes(d), 0, "declined call wrote storage");
        assertEq(vm.getRecordedLogs().length, 0, "declined call emitted");
        (uint256 cr2, uint256 sp2) = _acct(user);
        assertEq(cr2, cr);
        assertEq(sp2, sp);
        assertEq(fleet.earned(), er);
    }

    function _refill(uint256 value) internal returns (uint256 out) {
        address[] memory us = new address[](1);
        us[0] = user;
        uint256 before = usdc.balanceOf(refiller);
        vm.prank(refiller);
        fleet.refill{value: value}(us, 0);
        out = usdc.balanceOf(refiller) - before;
    }

    // ------------------------------------------------------------ basics

    function test_quote_exactAndRoundsUp() public view {
        assertEq(fleet.quote(GL, MF), CHARGE);
        assertEq(fleet.quote(1, 1), 1); // 6.82e9 / 1e22 rounds up to 1
        assertEq(fleet.quote(0, 5), 0);
    }

    function test_interfaceIds() public view {
        assertEq(ISponsor.willPay.selector, bytes4(0x1e0cf379));
        assertTrue(fleet.supportsInterface(0x01ffc9a7));
        assertTrue(fleet.supportsInterface(0x1e0cf379));
        assertFalse(fleet.supportsInterface(0xffffffff));
    }

    function test_constructorRejectsZeroPrice() public {
        vm.expectRevert("zero price");
        new Fleet(address(reg), address(usdc), owner, 0);
    }

    // ------------------------------------------------- payoff table rows

    function test_payoff_appCallSucceeds_userCharged_fleetWhole() public {
        _fund(1_000_000);
        vm.prank(user);
        assertTrue(fleet.willPay(_std()));
        target.ok();
        (uint256 cr, uint256 sp) = _acct(user);
        assertEq(cr, 1_000_000 - CHARGE);
        assertEq(sp, CHARGE);

        uint256 out = _refill(W); // refiller sells the worst-case PROS
        assertEq(out, 6510);
        assertEq(reg.lockedBalanceOf(address(fleet)), W);
        assertEq(fleet.earned(), CHARGE - out); // fleet keeps the margin
        (cr, sp) = _acct(user);
        assertGe(usdc.balanceOf(address(fleet)), cr + sp + fleet.earned());
    }

    /// LOCAL MODEL ONLY: this does not prove that Pharos persists writes when the target reverts.
    /// It only shows Fleet's willPay state does not depend on what happens to the target afterwards.
    function test_localModel_approvedThenTargetReverts_chargeStays() public {
        _fund(1_000_000);
        vm.prank(user);
        assertTrue(fleet.willPay(_std()));
        vm.expectRevert(bytes("boom"));
        target.boom();
        (uint256 cr, uint256 sp) = _acct(user);
        assertEq(cr, 1_000_000 - CHARGE);
        assertEq(sp, CHARGE);
        _refill(W);
        assertGe(usdc.balanceOf(address(fleet)), fleet.earned() + 1_000_000 - CHARGE);
    }

    function test_payoff_declined_lowCredit() public {
        _fund(CHARGE - 1);
        _assertDeclined(user, _std());
        assertEq(usdc.balanceOf(address(fleet)), CHARGE - 1); // nothing spent
    }

    function test_payoff_boundary_exactCreditApproved() public {
        _fund(CHARGE);
        vm.prank(user);
        assertTrue(fleet.willPay(_std()));
        (uint256 cr,) = _acct(user);
        assertEq(cr, 0);
    }

    function test_payoff_declined_overSignedMax_I5() public {
        _fund(1_000_000);
        _assertDeclined(user, _ctx(user, GL, MF, abi.encode(CHARGE - 1)));
        vm.prank(user);
        assertTrue(fleet.willPay(_ctx(user, GL, MF, abi.encode(CHARGE)))); // exact max passes
    }

    function test_payoff_declined_spoofedSender() public {
        _fund(1_000_000);
        _assertDeclined(makeAddr("attacker"), _std());
    }

    function test_payoff_declined_badPayerData() public {
        _fund(1_000_000);
        _assertDeclined(user, _ctx(user, GL, MF, ""));
        _assertDeclined(user, _ctx(user, GL, MF, new bytes(31)));
        _assertDeclined(user, _ctx(user, GL, MF, new bytes(33)));
        _assertDeclined(user, _ctx(user, GL, MF, abi.encode(CHARGE, CHARGE)));
    }

    function test_payoff_declined_maxFeeAboveUint128() public {
        _fund(1_000_000);
        _assertDeclined(user, _ctx(user, GL, uint256(type(uint128).max) + 1, abi.encode(type(uint256).max)));
    }

    function test_payoff_declined_quoteOverflowSaturates() public {
        _fund(1_000_000);
        _forcePrice(type(uint64).max);
        assertEq(fleet.quote(type(uint64).max, type(uint128).max), type(uint256).max);
        _assertDeclined(user, _ctx(user, type(uint64).max, type(uint128).max, abi.encode(type(uint256).max)));
    }

    function test_payoff_declined_spentWouldOverflow() public {
        _fund(1_000_000);
        bytes32 slot = keccak256(abi.encode(user, ACCOUNTS_SLOT));
        vm.store(address(fleet), slot, bytes32((uint256(type(uint128).max) << 128) | 1_000_000));
        _assertDeclined(user, _std());
    }

    function test_payoff_vaultEmptyOrExiting_userCanStillWithdraw() public {
        _fund(1_000_000);
        // vault empty: user withdraws, fleet pays nothing
        vm.prank(user);
        fleet.withdraw(400_000);
        assertEq(usdc.balanceOf(user), 400_000);
        // vault funded then exiting
        vm.prank(user);
        fleet.willPay(_std());
        _refill(W);
        vm.prank(owner);
        fleet.exitVault();
        (uint256 exiting,) = reg.withdrawalOf(address(fleet));
        assertEq(exiting, W);
        vm.prank(user);
        fleet.withdraw(type(uint256).max);
        assertEq(usdc.balanceOf(user), 1_000_000 - CHARGE);
    }

    function test_payoff_nobodyRefills_userCanWithdraw_laterRefillWorks() public {
        _fund(1_000_000);
        vm.prank(user);
        fleet.willPay(_std());
        vm.prank(user);
        fleet.withdraw(type(uint256).max);
        assertEq(usdc.balanceOf(user), 1_000_000 - CHARGE);
        assertEq(usdc.balanceOf(address(fleet)), CHARGE); // only the charge remains
        assertEq(_refill(W), 6510); // anyone can refill later
    }

    function test_payoff_priceRises_signedMaxProtectsUser_fleetCanLose() public {
        _fund(1_000_000);
        vm.prank(user);
        fleet.willPay(_std()); // charged at 0.62
        _forcePrice(1_000_000); // price rises to $1.00
        // the user is protected: the same signed max no longer covers the new quote
        _assertDeclined(user, _std());
        // fleet can lose: full refill of W now costs 10500 > earned 6820
        address[] memory us = new address[](1);
        us[0] = user;
        vm.prank(refiller);
        vm.expectRevert("not enough earned");
        fleet.refill{value: W}(us, 0);
        // a partial refill is the most it can buy: fewer PROS than were budgeted
        uint256 pros = uint256(6820) * 1e22 / (uint256(1_000_000) * 10500);
        _refill(pros);
        assertLt(reg.lockedBalanceOf(address(fleet)), W);
    }

    // ----------------------------------------------------- I3 / rounding fuzz

    function testFuzz_I3_chargeBuysBackWorstCasePROS(uint64 price_, uint64 gl, uint256 mf) public {
        price_ = uint64(bound(price_, 1, type(uint64).max));
        mf = bound(mf, 0, 1e24);
        _forcePrice(price_);
        uint256 w = uint256(gl) * mf;
        uint256 charge = fleet.quote(gl, uint128(mf));
        // pure inequality: refill pays out <= charge for w wei
        uint256 out = w * price_ * 10500 / 1e22;
        assertGe(charge, out);

        // end to end through willPay and refill
        usdc.mint(user, charge);
        bytes32 salt = bytes32(uint256(1));
        (uint8 v, bytes32 r, bytes32 s) = _sigFor(userPk, user, charge, 0, salt);
        if (charge > type(uint128).max) return;
        fleet.open(user, charge, 0, 0, type(uint256).max, salt, v, r, s);
        vm.prank(user);
        assertTrue(fleet.willPay(_ctx(user, gl, mf, abi.encode(charge))));
        if (w == 0) return;
        vm.deal(refiller, w);
        uint256 got = _refill(w);
        assertEq(got, out);
        assertEq(reg.lockedBalanceOf(address(fleet)), w);
        assertGe(fleet.earned() + got, charge); // nothing lost to rounding
    }

    function testFuzz_rounding(uint64 price_, uint64 gl, uint128 mf, uint256 value) public {
        price_ = uint64(bound(price_, 1, type(uint64).max));
        mf = uint128(bound(mf, 0, 1e24));
        value = bound(value, 0, 1e30);
        _forcePrice(price_);
        // quote = ceil(exact): q*S >= exact and (q-1)*S < exact
        uint256 exact = uint256(gl) * mf * price_ * 11000;
        uint256 q = fleet.quote(gl, mf);
        assertGe(q * 1e22, exact);
        if (q > 0) assertLt((q - 1) * 1e22, exact);
        // refill payout = floor(exact)
        uint256 num = value * price_ * 10500;
        uint256 out = num / 1e22;
        assertLe(out * 1e22, num);
        assertGt((out + 1) * 1e22, num);
    }

    // ------------------------------------------------------------------- I4

    function test_I4_willPayWritesExactlyOneSlot_theSenders() public {
        _fund(1_000_000);
        bytes32 slot = keccak256(abi.encode(user, ACCOUNTS_SLOT));
        // sanity: the assumed layout is right (credit sits in the low 128 bits of that slot)
        assertEq(vm.load(address(fleet), slot), bytes32(uint256(1_000_000)));

        ISponsor.PaymentContext memory c = _std();
        vm.startStateDiffRecording();
        vm.prank(user);
        assertTrue(fleet.willPay(c));
        Vm.AccountAccess[] memory d = vm.stopAndReturnStateDiff();

        assertEq(_writes(d), 1, "exactly one write");
        for (uint256 i; i < d.length; i++) {
            for (uint256 j; j < d[i].storageAccesses.length; j++) {
                Vm.StorageAccess memory a = d[i].storageAccesses[j];
                if (a.isWrite) {
                    assertEq(a.account, address(fleet));
                    assertEq(a.slot, slot);
                    assertFalse(a.reverted);
                }
            }
        }
        assertEq(vm.load(address(fleet), slot), bytes32((CHARGE << 128) | (1_000_000 - CHARGE)));
    }

    // ----------------------------------------------------------------- open()

    function test_open_credits_paysHelper_forwardsPROS() public {
        uint256 userBefore = user.balance;
        _open(user, userPk, 1_000_000, 5_000, 1 ether);
        (uint256 cr,) = _acct(user);
        assertEq(cr, 995_000);
        assertEq(usdc.balanceOf(helper), 5_000);
        assertEq(usdc.balanceOf(address(fleet)), 995_000);
        assertEq(user.balance - userBefore, 1 ether);
        assertEq(address(fleet).balance, 0);
    }

    function test_open_topUpAccumulates() public {
        _fund(100);
        _fund(250);
        (uint256 cr,) = _acct(user);
        assertEq(cr, 350);
    }

    function test_open_changedHelperFee_failsSignature() public {
        usdc.mint(user, 1_000_000);
        (uint8 v, bytes32 r, bytes32 s) = _sigFor(userPk, user, 1_000_000, 100, bytes32(uint256(7)));
        vm.startPrank(helper);
        vm.expectRevert("invalid signature");
        fleet.open{value: 1}(user, 1_000_000, 101, 0, type(uint256).max, bytes32(uint256(7)), v, r, s);
        vm.expectRevert("invalid signature");
        fleet.open(user, 1_000_000, 0, 0, type(uint256).max, bytes32(uint256(7)), v, r, s);
        fleet.open{value: 1}(user, 1_000_000, 100, 0, type(uint256).max, bytes32(uint256(7)), v, r, s); // the signed fee works
        vm.stopPrank();
    }

    function test_open_changedUserOrAmountOrSalt_failsSignature() public {
        usdc.mint(user, 1_000_000);
        address other = makeAddr("other");
        usdc.mint(other, 1_000_000);
        (uint8 v, bytes32 r, bytes32 s) = _sigFor(userPk, user, 1_000_000, 100, bytes32(uint256(7)));
        vm.startPrank(helper);
        vm.expectRevert("invalid signature");
        fleet.open{value: 1}(other, 1_000_000, 100, 0, type(uint256).max, bytes32(uint256(7)), v, r, s);
        vm.expectRevert("invalid signature");
        fleet.open{value: 1}(user, 1_000_001, 100, 0, type(uint256).max, bytes32(uint256(7)), v, r, s);
        vm.expectRevert("invalid signature");
        fleet.open{value: 1}(user, 1_000_000, 100, 0, type(uint256).max, bytes32(uint256(8)), v, r, s);
        vm.stopPrank();
    }

    function test_open_replayFails() public {
        usdc.mint(user, 2_000_000);
        bytes32 salt = bytes32(uint256(9));
        (uint8 v, bytes32 r, bytes32 s) = _sigFor(userPk, user, 1_000_000, 0, salt);
        vm.startPrank(helper);
        fleet.open(user, 1_000_000, 0, 0, type(uint256).max, salt, v, r, s);
        vm.expectRevert("authorization used");
        fleet.open(user, 1_000_000, 0, 0, type(uint256).max, salt, v, r, s);
        vm.stopPrank();
    }

    function test_open_paidHelperMustActivateUser() public {
        usdc.mint(user, 1_000_000);
        (uint8 v, bytes32 r, bytes32 s) = _sigFor(userPk, user, 1_000_000, 100, bytes32(uint256(7)));
        vm.prank(helper);
        vm.expectRevert("paid helper must activate");
        fleet.open(user, 1_000_000, 100, 0, type(uint256).max, bytes32(uint256(7)), v, r, s);
        assertEq(usdc.balanceOf(helper), 0);
    }

    /// Parallel execution: open, withdraw and refill must not write any slot that another user's willPay reads.
    function test_depositsAndExitsDoNotTouchSlotsOthersRead() public {
        (address bob, uint256 bobPk) = makeAddrAndKey("bob");
        _fund(1_000_000);
        _open(bob, bobPk, 1_000_000, 0, 0);

        vm.record();
        vm.prank(bob);
        assertTrue(fleet.willPay(_ctx(bob, GL, MF, abi.encode(CHARGE))));
        (bytes32[] memory reads,) = vm.accesses(address(fleet));

        vm.record();
        _fund(1_000_000);
        vm.prank(user);
        fleet.withdraw(1);
        vm.prank(user);
        assertTrue(fleet.willPay(_std()));
        address[] memory users = new address[](1);
        users[0] = user;
        vm.prank(refiller);
        fleet.refill{value: 0.001 ether}(users, 0);
        (, bytes32[] memory writes) = vm.accesses(address(fleet));

        assertGt(reads.length, 0);
        assertGt(writes.length, 0);
        for (uint256 i; i < reads.length; i++) {
            for (uint256 j; j < writes.length; j++) {
                assertTrue(reads[i] != writes[j], "shared slot");
            }
        }
    }

    function test_open_helperFeeAboveAmount_fails() public {
        usdc.mint(user, 100);
        (uint8 v, bytes32 r, bytes32 s) = _sigFor(userPk, user, 100, 101, bytes32(uint256(1)));
        vm.prank(helper);
        vm.expectRevert("fee > amount");
        fleet.open(user, 100, 101, 0, type(uint256).max, bytes32(uint256(1)), v, r, s);
    }

    function test_open_creditOverflow_fails() public {
        uint256 big = uint256(type(uint128).max) + 1;
        usdc.mint(user, big);
        (uint8 v, bytes32 r, bytes32 s) = _sigFor(userPk, user, big, 0, bytes32(uint256(1)));
        vm.prank(helper);
        vm.expectRevert("credit overflow");
        fleet.open(user, big, 0, 0, type(uint256).max, bytes32(uint256(1)), v, r, s);
    }

    // --------------------------------------------------------- access control

    function test_accessControl_ownerFunctions() public {
        address bad = makeAddr("bad");
        vm.startPrank(bad);
        vm.expectRevert("not owner");
        fleet.setPrice(1);
        vm.expectRevert("not owner");
        fleet.setMaxGasPrice(1);
        vm.expectRevert("not owner");
        fleet.exitVault();
        vm.expectRevert("not owner");
        fleet.claimVault();
        vm.stopPrank();

        vm.startPrank(owner);
        vm.expectRevert("zero price");
        fleet.setPrice(0);
        skip(1 days);
        fleet.setPrice(PRICE + 1);
        assertEq(fleet.price(), PRICE + 1);
        fleet.setMaxGasPrice(77);
        assertEq(reg.maxGasPriceOf(address(fleet)), 77);
        vm.stopPrank();
    }

    function test_ownerExitAndClaim_sendPROSToOwner_creditUntouched() public {
        _fund(1_000_000);
        vm.prank(user);
        fleet.willPay(_std());
        _refill(W);
        uint256 bal = usdc.balanceOf(address(fleet));
        (uint256 cr,) = _acct(user);
        vm.startPrank(owner);
        fleet.exitVault();
        vm.roll(block.number + 1);
        fleet.claimVault();
        vm.stopPrank();
        assertEq(owner.balance, W);
        assertEq(address(fleet).balance, 0);
        assertEq(usdc.balanceOf(address(fleet)), bal);
        (uint256 cr2,) = _acct(user);
        assertEq(cr2, cr);
    }

    function test_cannotWithdrawOthersCredit() public {
        _fund(1_000_000);
        address bad = makeAddr("bad");
        vm.startPrank(bad);
        vm.expectRevert("insufficient credit");
        fleet.withdraw(1);
        fleet.withdraw(type(uint256).max); // withdraws the attacker's own (zero) credit only
        vm.stopPrank();
        assertEq(usdc.balanceOf(bad), 0);
        (uint256 cr,) = _acct(user);
        assertEq(cr, 1_000_000);
    }

    function test_receive_registryOnly() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(fleet).call{value: 1}("");
        assertFalse(ok);
        vm.deal(address(reg), 1);
        vm.prank(address(reg));
        (ok,) = address(fleet).call{value: 1}("");
        assertTrue(ok);
    }

    // ------------------------------------------------------------ reentrancy

    /// An EOA with code (EIP-7702 style) receives the forwarded PROS and tries to reenter.
    function test_setPrice_stepAndDelayLimits() public {
        vm.startPrank(owner);
        vm.expectRevert("price set too recently");
        fleet.setPrice(PRICE);
        skip(1 days);
        vm.expectRevert("price step too big");
        fleet.setPrice(744_001);
        vm.expectRevert("price step too big");
        fleet.setPrice(495_999);
        fleet.setPrice(744_000); // exactly +20%
        vm.expectRevert("price set too recently");
        fleet.setPrice(744_000);
        skip(1 days);
        fleet.setPrice(595_200); // exactly -20%
        vm.stopPrank();
        assertEq(fleet.price(), 595_200);
    }

    /// quote saturates while the account already has `spent`: must decline, not revert.
    function test_payoff_declined_quoteSaturates_withSpentNonZero() public {
        _fund(1_000_000);
        vm.prank(user);
        assertTrue(fleet.willPay(_std()));
        _forcePrice(type(uint64).max);
        _assertDeclined(user, _ctx(user, type(uint64).max, type(uint128).max, abi.encode(type(uint256).max)));
    }

    function test_collect_duplicateUsersCountOnce() public {
        _fund(1_000_000);
        vm.prank(user);
        assertTrue(fleet.willPay(_std()));
        address[] memory us = new address[](2);
        us[0] = user;
        us[1] = user;
        fleet.collect(us);
        assertEq(fleet.earned(), CHARGE);
    }

    function test_chargeThenWithdrawAll_chargeNotRecoverable() public {
        _fund(1_000_000);
        vm.prank(user);
        assertTrue(fleet.willPay(_std()));
        vm.prank(user);
        fleet.withdraw(type(uint256).max);
        assertEq(usdc.balanceOf(user), 1_000_000 - CHARGE);
        assertEq(usdc.balanceOf(address(fleet)), CHARGE);
    }

    function test_reentrancy_throughOpenPROSForward() public {
        Attacker tpl = new Attacker(address(fleet));
        vm.etch(user, address(tpl).code);
        vm.deal(user, 5 ether);
        _open(user, userPk, 1_000_000, 0, 1 ether);
        Attacker a = Attacker(payable(user));
        assertEq(a.blocked(), 3);
        assertEq(a.breached(), 0);
        (uint256 cr,) = _acct(user);
        assertEq(cr, 1_000_000); // credit intact, nothing withdrawn mid-call
        assertEq(usdc.balanceOf(user), 0);
    }

    function test_reentrancy_throughOpenHelperFeePayout() public {
        Attacker a = new Attacker(address(fleet));
        vm.deal(address(a), 5 ether);
        usdc.mint(user, 1_000_000);
        (uint8 v, bytes32 r, bytes32 s) = _sigFor(userPk, user, 1_000_000, 1000, bytes32(uint256(3)));
        a.callOpen{value: 1}(user, 1_000_000, 1000, 0, type(uint256).max, bytes32(uint256(3)), v, r, s);
        assertEq(a.blocked(), 3);
        assertEq(a.breached(), 0);
        assertEq(usdc.balanceOf(address(a)), 1000);
    }

    function test_reentrancy_throughRefillPayout() public {
        _fund(1_000_000);
        vm.prank(user);
        fleet.willPay(_std());
        Attacker a = new Attacker(address(fleet));
        vm.deal(address(a), 5 ether);
        address[] memory us = new address[](1);
        us[0] = user;
        a.callRefill{value: W}(us);
        assertEq(a.blocked(), 3);
        assertEq(a.breached(), 0);
        assertEq(usdc.balanceOf(address(a)), 6510);
        assertEq(fleet.earned(), CHARGE - 6510);
    }
}

contract FleetInvariantTest is StdInvariant, Test {
    Fleet fleet;
    MockUSDC usdc;
    Handler handler;

    function setUp() public {
        usdc = new MockUSDC();
        MockRegistry reg = new MockRegistry();
        address owner = makeAddr("owner");
        fleet = new Fleet(address(reg), address(usdc), owner, 620000);
        handler = new Handler(fleet, usdc, owner);
        targetContract(address(handler));
    }

    /// I1: the USDC held covers everything owed.
    function invariant_I1_solvent() public view {
        assertGe(usdc.balanceOf(address(fleet)), handler.liabilities());
    }

    /// I2: no owner function changed any credit or moved USDC.
    function invariant_I2_ownerCannotTouchCreditOrUSDC() public view {
        assertFalse(handler.ownerBrokeIt());
    }
}
