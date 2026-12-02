// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice CREATE2 salt mining for tests: hook permission bits and the 0xdc7d launch-token suffix.
/// @dev Pure assembly loops; ~200 gas per candidate so a 16-bit search (65k expected tries) stays cheap.
library HookMiner {
    uint160 internal constant ALL_HOOK_MASK = uint160((1 << 14) - 1);

    error SaltNotFound();

    /// @notice Find a salt such that CREATE2(deployer, salt, initCodeHash) has the low 14 bits equal to `flags`.
    function find(address deployer, uint160 flags, bytes32 initCodeHash)
        internal
        pure
        returns (address hookAddress, bytes32 salt)
    {
        return find(deployer, flags, initCodeHash, 0);
    }

    function find(address deployer, uint160 flags, bytes32 initCodeHash, uint256 startAt)
        internal
        pure
        returns (address hookAddress, bytes32 salt)
    {
        uint160 mask = ALL_HOOK_MASK;
        for (uint256 i = startAt; i < startAt + 2_000_000; ++i) {
            address candidate = computeAddress(deployer, bytes32(i), initCodeHash);
            if (uint160(candidate) & mask == flags) return (candidate, bytes32(i));
        }
        revert SaltNotFound();
    }

    /// @notice Find a `creatorSalt` such that the factory's scoped salt `keccak256(abi.encode(creator, creatorSalt))`
    ///         yields a token address (CREATE2 from `tokenDeployer`) whose low 16 bits equal `suffix`.
    function findCreatorSalt(
        address tokenDeployer,
        address creator,
        bytes32 initCodeHash,
        uint16 suffix,
        uint256 startAt
    ) internal pure returns (bytes32 creatorSalt, address predicted) {
        bytes32 scoped;
        for (uint256 i = startAt; i < startAt + 4_000_000; ++i) {
            assembly ("memory-safe") {
                mstore(0x00, creator)
                mstore(0x20, i)
                scoped := keccak256(0x00, 0x40)
            }
            address candidate = computeAddress(tokenDeployer, scoped, initCodeHash);
            if (uint160(candidate) & 0xffff == suffix) return (bytes32(i), candidate);
        }
        revert SaltNotFound();
    }

    function computeAddress(address deployer, bytes32 salt, bytes32 initCodeHash) internal pure returns (address a) {
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore8(ptr, 0xff)
            mstore(add(ptr, 0x01), shl(96, deployer))
            mstore(add(ptr, 0x15), salt)
            mstore(add(ptr, 0x35), initCodeHash)
            a := and(keccak256(ptr, 0x55), 0xffffffffffffffffffffffffffffffffffffffff)
        }
    }
}
