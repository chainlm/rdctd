// SPDX-License-Identifier: MIT
// Ported from an MIT-licensed launch suite deployed on Base (2026); mechanics unchanged.
pragma solidity 0.8.26;

interface IDividendClaimHelper {
    struct Claim {
        address token;
        bool unwrapWrappedNative;
    }

    function hook() external view returns (address);
    function factory() external view returns (address);
    function claimDividends(Claim[] calldata claims) external returns (uint256 paidCount, bool[] memory paid);
}
