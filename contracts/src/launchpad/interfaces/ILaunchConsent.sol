// SPDX-License-Identifier: MIT
// Ported from an MIT-licensed launch suite deployed on Base (2026); mechanics unchanged.
pragma solidity 0.8.26;

import {FeeMath} from "../FeeMath.sol";

/// @notice Optional interface for an integrator contract that wants a say in launches that name it.
/// @dev The hook asks once, when it registers the pool. Wallet integrators are never asked.
interface ILaunchConsent {
    struct LaunchContext {
        address token;
        address quoteToken;
        address creator;
        bool antiSnipeEnabled;
        FeeMath.TaxConfiguration taxConfiguration;
    }

    /// @return verdict `LaunchConsent.REJECTED` blocks the launch. Every other outcome allows it:
    ///         another value, a revert, no code for this selector, or no answer within the gas limit.
    function launchConsent(LaunchContext calldata context) external view returns (bytes4 verdict);
}
