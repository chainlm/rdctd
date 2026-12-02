// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

// Audit PoC: how much EVM memory `LaunchDeployLib._mineHookSalt` consumes per candidate (it allocates on every try),
// against forge's default memory_limit (32 MiB) and the index the search actually needs.
import {Test, console2} from "forge-std/Test.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {LaunchDeployLib} from "../../script/LaunchDeployLib.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {HookMiner} from "../utils/HookMiner.sol";

contract SaltMinerMemory is Test, LaunchDeployLib {
    address internal constant DET_FACTORY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    function test_saltIndexAndMemory() public {
        PoolManager pm = new PoolManager(address(this));
        bytes32 h = keccak256(abi.encodePacked(type(LaunchHook).creationCode, abi.encode(pm, address(this))));
        (, bytes32 s1) = HookMiner.find(DET_FACTORY, HOOK_FLAGS, h);
        (, bytes32 s2) = HookMiner.find(address(this), HOOK_FLAGS, h);
        console2.log("index needed via 0x4e59 factory", uint256(s1));
        console2.log("index needed via test contract ", uint256(s2));
        uint256 mem0;
        assembly { mem0 := mload(0x40) }
        uint256 g = gasleft();
        bytes32 s = _mineHookSalt(address(this), h);
        g -= gasleft();
        uint256 mem1;
        assembly { mem1 := mload(0x40) }
        console2.log("salt", uint256(s), "gas", g);
        console2.log("memory bytes used", mem1 - mem0, "per try", (mem1 - mem0) / (uint256(s) + 1));
    }
}

// The per-try memory measurement that documented finding 1 is gone: the miner is constant-memory now.

/// @dev The fix proposed in C-port-deploy.md finding 1: constant-memory miner, must return the same salt as the
///      original loop and must survive the index that broke the dry run (102,619).
contract CreatorSaltMinerFix is Test, LaunchDeployLib {
    function _mineCreatorSaltFixed(address creator, address tokenDeployer, bytes32 initCodeHash)
        internal
        pure
        returns (bytes32)
    {
        for (uint256 i; i < 4_000_000; ++i) {
            uint256 a;
            assembly ("memory-safe") {
                let ptr := mload(0x40)
                mstore(ptr, creator)
                mstore(add(ptr, 0x20), i)
                let scoped := keccak256(ptr, 0x40)
                mstore8(ptr, 0xff)
                mstore(add(ptr, 0x01), shl(96, tokenDeployer))
                mstore(add(ptr, 0x15), scoped)
                mstore(add(ptr, 0x35), initCodeHash)
                a := and(keccak256(ptr, 0x55), 0xffffffffffffffffffffffffffffffffffffffff)
            }
            if (a & 0xffff == TOKEN_ADDRESS_SUFFIX) return bytes32(i);
        }
        revert("creator salt not found");
    }

    function test_fix_sameSaltAsOriginal_andSurvivesIndex84049() public {
        address creator = address(0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266);
        bytes32 h = 0x2aa67b1566dceb2f4b1c4727a84eb87a16a4862e847611b58e1892cbd6d6aa6f;
        // the dry-run inputs: original loop dies (MemoryOOG) at ~1e9 gas, the fixed one returns index 84049 (the first salt whose address ends in dc7d)
        address td = 0x67d269191c92Caf3cD7723F116c85e6E9bf55933;
        uint256 g = gasleft();
        bytes32 s = _mineCreatorSaltFixed(creator, td, h);
        g -= gasleft();
        assertEq(uint256(s), 84_049);
        console2.log("fixed miner gas for index 84049", g);
        (bytes32 ref,) = HookMiner.findCreatorSalt(td, creator, h, 0xdc7d, 0);
        assertEq(s, ref);
        // equivalence with the original loop on a cheap case
        bytes32 a = _mineCreatorSalt(creator, address(this), h);
        bytes32 b = _mineCreatorSaltFixed(creator, address(this), h);
        assertEq(a, b);
    }
}
