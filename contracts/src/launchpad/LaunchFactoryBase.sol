// SPDX-License-Identifier: MIT
// Ported from an MIT-licensed launch suite deployed on Base (2026); mechanics unchanged.
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";

import {LaunchOperations} from "./LaunchOperations.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

import {DividendDeployer} from "./DividendDeployer.sol";

import {LaunchHook} from "./LaunchHook.sol";
import {LaunchTokenDeployer} from "./LaunchTokenDeployer.sol";
import {LaunchFactoryCore} from "./LaunchFactoryCore.sol";

/// @title LaunchFactoryBase
/// @notice Abstract token/deployer binding layer; only LaunchFactory is deployed.
/// @dev Keeps deterministic ERC20 creation separate from managed quote policy without adding a deployed factory.
abstract contract LaunchFactoryBase is LaunchFactoryCore {
    LaunchTokenDeployer public immutable tokenDeployer;
    DividendDeployer public immutable dividendDeployer;

    constructor(
        IPoolManager poolManagerAddress,
        LaunchHook launchHook,
        LaunchTokenDeployer launchTokenDeployer,
        DividendDeployer launchDividendDeployer,
        FactoryInitialization memory initialFactoryConfiguration
    ) LaunchFactoryCore(poolManagerAddress, launchHook, initialFactoryConfiguration) {
        if (
            address(launchTokenDeployer) == address(0) || address(launchTokenDeployer).code.length == 0
                || launchTokenDeployer.factory() != address(0)
        ) revert InvalidConfig();
        tokenDeployer = launchTokenDeployer;
        if (address(launchDividendDeployer).code.length == 0 || launchDividendDeployer.factory() != address(0)) {
            revert InvalidConfig();
        }
        dividendDeployer = launchDividendDeployer;
        launchValidation.validateInitialDeploymentRecipients(
            initialFactoryConfiguration.taxPolicy.protocolFeeConfiguration.protocolFeeRecipient,
            address(this),
            launchHook,
            address(launchTokenDeployer),
            launchDividendDeployer
        );
    }

    function _beforeCreateLaunch(LaunchParams calldata) internal view virtual override {}

    function _predictTokenAddress(LaunchParams calldata launchParams, bytes32 scopedSalt, uint256 currentLaunchSupply)
        internal
        view
        override
        returns (address)
    {
        return LaunchOperations.predictTokenAddress(tokenDeployer, launchParams, scopedSalt, currentLaunchSupply, hook);
    }

    function _createLaunchPool(LaunchParams calldata params, address creator, LaunchPreparation memory preparation)
        internal
        override
        returns (address token, PoolId poolId, PoolKey memory key)
    {
        return LaunchOperations.create(
            LaunchOperations.Context(hook, tokenDeployer, dividendDeployer, _policyState.policy),
            params,
            preparation,
            _defaultDividendExclusions,
            creator
        );
    }
}
