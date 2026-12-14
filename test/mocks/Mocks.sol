// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ISponsorRegistry} from "../../src/ISponsor.sol";

/// Signs a USDC ReceiveWithAuthorization (EIP-3009) message.
abstract contract AuthSigner is Test {
    bytes32 constant RWA_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    function _nonce(address user, uint256 helperFee, bytes32 salt) internal pure returns (bytes32) {
        return keccak256(abi.encode(user, helperFee, salt));
    }

    function _signAuth(
        uint256 pk,
        bytes32 domainSep,
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce
    ) internal pure returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 structHash = keccak256(abi.encode(RWA_TYPEHASH, from, to, value, validAfter, validBefore, nonce));
        (v, r, s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", domainSep, structHash)));
    }
}

/// Minimal Circle-USDC lookalike: 6 decimals, EIP-712 domain "USDC"/"2", receiveWithAuthorization.
/// transfer() calls `onUSDC()` on contract recipients (ignoring failure) so tests can attempt reentrancy.
contract MockUSDC {
    uint8 public constant decimals = 6;
    bytes32 public immutable DOMAIN_SEPARATOR;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(bytes32 => bool)) public authorizationState;
    bytes32 constant RWA_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    constructor() {
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("USDC"),
                keccak256("2"),
                block.chainid,
                address(this)
            )
        );
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        if (to.code.length != 0) {
            (bool ignored,) = to.call(abi.encodeWithSignature("onUSDC()"));
            ignored;
        }
        return true;
    }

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
    ) external {
        require(to == msg.sender, "caller must be the payee");
        require(block.timestamp > validAfter, "not yet valid");
        require(block.timestamp < validBefore, "expired");
        require(!authorizationState[from][nonce], "authorization used");
        bytes32 structHash = keccak256(abi.encode(RWA_TYPEHASH, from, to, value, validAfter, validBefore, nonce));
        address signer = ecrecover(keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash)), v, r, s);
        require(signer != address(0) && signer == from, "invalid signature");
        authorizationState[from][nonce] = true;
        _move(from, to, value);
    }

    function _move(address from, address to, uint256 amount) internal {
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}

/// Registry stand-in: locks per sponsor, one-block exit delay.
contract MockRegistry is ISponsorRegistry {
    mapping(address => uint256) public lockedBalanceOf;
    mapping(address => uint256) public maxGasPriceOf;
    mapping(address => uint256) pending;
    mapping(address => uint256) readyAt;

    function lock() external payable {
        lockedBalanceOf[msg.sender] += msg.value;
    }

    function lockFor(address sponsor) external payable {
        lockedBalanceOf[sponsor] += msg.value;
    }

    function setMaxGasPrice(uint256 p) external {
        maxGasPriceOf[msg.sender] = p;
    }

    function withdraw(uint256 amount) external {
        require(amount == lockedBalanceOf[msg.sender], "full balance only");
        pending[msg.sender] = amount; // like the live registry, the locked balance stays until claim
        readyAt[msg.sender] = block.number + 1;
    }

    function claim() external {
        require(block.number >= readyAt[msg.sender] && pending[msg.sender] != 0, "not ready");
        uint256 a = pending[msg.sender];
        pending[msg.sender] = 0;
        lockedBalanceOf[msg.sender] -= a;
        (bool ok,) = msg.sender.call{value: a}("");
        require(ok);
    }

    function withdrawalOf(address s) external view returns (uint256, uint256) {
        return (pending[s], readyAt[s]);
    }

    function getWithdrawDelayBlocks() external pure returns (uint256) {
        return 1;
    }
}

interface IFleetLike {
    function withdraw(uint256) external;
    function refill(address[] calldata, uint256) external payable;
    function open(address, uint256, uint256, uint256, uint256, bytes32, uint8, bytes32, bytes32) external payable;
}

/// Tries to reenter Fleet from every callback it receives (PROS forward, USDC payout).
contract Attacker {
    IFleetLike public immutable fleet;
    uint256 public blocked;
    uint256 public breached;

    constructor(address _fleet) {
        fleet = IFleetLike(_fleet);
    }

    function _attack() internal {
        address[] memory none = new address[](0);
        try fleet.withdraw(type(uint256).max) {
            breached++;
        } catch Error(string memory why) {
            if (keccak256(bytes(why)) == keccak256("reentrant")) blocked++;
        }
        try fleet.refill{value: 1}(none, 0) {
            breached++;
        } catch Error(string memory why) {
            if (keccak256(bytes(why)) == keccak256("reentrant")) blocked++;
        }
        try fleet.open(address(this), 0, 0, 0, type(uint256).max, bytes32(0), 0, bytes32(0), bytes32(0)) {
            breached++;
        } catch Error(string memory why) {
            if (keccak256(bytes(why)) == keccak256("reentrant")) blocked++;
        }
    }

    receive() external payable {
        _attack();
    }

    function onUSDC() external {
        _attack();
    }

    function callOpen(
        address user,
        uint256 amount,
        uint256 helperFee,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 salt,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external payable {
        fleet.open{value: msg.value}(user, amount, helperFee, validAfter, validBefore, salt, v, r, s);
    }

    function callRefill(address[] calldata users) external payable {
        fleet.refill{value: msg.value}(users, 0);
    }
}
