// SPDX-License-Identifier: MIT
// Ported from an MIT-licensed launch suite deployed on Base (2026); mechanics unchanged.
pragma solidity 0.8.26;
import {LaunchConstants} from "./LaunchConstants.sol";
import {LaunchFactoryCore as Core} from "./LaunchFactoryCore.sol";
import {LaunchValidation} from "./LaunchValidation.sol";
import {FeeMath} from "./FeeMath.sol";

import {LaunchHook} from "./LaunchHook.sol";
import {LaunchToken} from "./LaunchToken.sol";
import {LaunchTokenDeployer} from "./LaunchTokenDeployer.sol";
import {DividendDeployer} from "./DividendDeployer.sol";
import {Dividend} from "./Dividend.sol";
import {FeeEscrow} from "./FeeEscrow.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

/// @notice Statically linked launch execution. Delegate execution preserves factory-only wiring and atomic rollback.
/// @dev No mutable implementation, selector dispatcher, generic executor, or independently held launch assets.
library LaunchOperations {
    struct PolicyState {
        FeeMath.TaxPolicy policy;
    }
    event TaxPolicyUpdated(uint64 indexed configVersion, FeeMath.TaxPolicy policy);
    event CreatorFeeRecipientUpdated(
        address indexed token, address indexed previousCreatorFeeRecipient, address indexed newCreatorFeeRecipient
    );
    event CreatorRightsTransferred(
        address indexed token,
        address indexed previousCreator,
        address indexed newCreator,
        address previousCreatorFeeRecipient,
        address newCreatorFeeRecipient
    );

    function setCreatorFeeRecipient(
        Core.CreatorRights storage rights,
        address token,
        address recipient,
        LaunchValidation validation,
        LaunchHook hook
    ) public {
        validation.validateFeeRecipient(recipient, Core(address(this)));
        address previousRecipient = rights.creatorFeeRecipient;
        if (previousRecipient == recipient) return;
        rights.creatorFeeRecipient = recipient;
        hook.updateCreatorRights(rights.poolId, rights.currentCreator, recipient);
        emit CreatorFeeRecipientUpdated(token, previousRecipient, recipient);
    }

    function transferCreatorRights(
        Core.CreatorRights storage rights,
        address token,
        address newCreator,
        LaunchValidation validation,
        LaunchHook hook
    ) public {
        validation.validateFeeRecipient(newCreator, Core(address(this)));
        address previousCreator = rights.currentCreator;
        address previousRecipient = rights.creatorFeeRecipient;
        _applyCreatorRightsTransition(rights, newCreator, newCreator, hook);
        emit CreatorRightsTransferred(token, previousCreator, newCreator, previousRecipient, newCreator);
    }

    function _applyCreatorRightsTransition(
        Core.CreatorRights storage rights,
        address newCreator,
        address recipient,
        LaunchHook hook
    ) private {
        rights.currentCreator = newCreator;
        rights.creatorFeeRecipient = recipient;
        rights.pendingCreator = address(0);
        hook.updateCreatorRights(rights.poolId, newCreator, recipient);
    }

    function applyTaxPolicy(
        PolicyState storage state,
        FeeMath.TaxPolicy memory policy,
        LaunchValidation validation,
        LaunchHook hook,
        uint256 supply
    ) public returns (bool) {
        validation.validateTaxPolicy(policy, supply, address(this), hook);
        return _storeTaxPolicy(state, policy);
    }

    function initializeTaxPolicy(
        PolicyState storage state,
        FeeMath.TaxPolicy memory policy,
        LaunchValidation validation,
        LaunchHook hook,
        uint256 supply
    ) public {
        validation.validateInitialTaxPolicy(policy, supply, address(this), hook);
        _storeTaxPolicy(state, policy);
    }

    function _storeTaxPolicy(PolicyState storage state, FeeMath.TaxPolicy memory policy) private returns (bool) {
        // Validation precedes comparison, including recipient checks for previously valid settings.
        if (keccak256(abi.encode(state.policy)) == keccak256(abi.encode(policy))) return false;
        state.policy = policy;
        return true;
    }

    function emitTaxPolicy(PolicyState storage state, uint64 configVersion) public {
        emit TaxPolicyUpdated(configVersion, state.policy);
    }

    function setDefaultExclusion(
        address[] storage accounts,
        mapping(address => uint256) storage indices,
        address account,
        bool excluded
    ) public returns (bool) {
        if (account == address(0)) revert InvalidConfig();
        uint256 index = indices[account];
        if (excluded) {
            if (index != 0) return false;
            if (accounts.length == LaunchConstants.MAX_BATCH_SIZE) revert OutOfBounds();
            accounts.push(account);
            indices[account] = accounts.length;
        } else {
            if (index == 0) return false;
            address last = accounts[accounts.length - 1];
            accounts[index - 1] = last;
            indices[last] = index;
            accounts.pop();
            delete indices[account];
        }
        return true;
    }

    struct Context {
        LaunchHook hook;
        LaunchTokenDeployer tokenDeployer;
        DividendDeployer dividendDeployer;
        FeeMath.TaxPolicy admittedPolicy;
    }
    error InvalidConfig();
    error TokenMismatch();
    error NotImmutable();
    error OutOfBounds();

    function create(
        Context memory context,
        Core.LaunchParams calldata params,
        Core.LaunchPreparation memory preparation,
        address[] storage defaultExclusions,
        address originalCreator
    ) public returns (address token, PoolId poolId, PoolKey memory key) {
        LaunchToken.GenesisParams memory genesis = tokenParams(params, preparation.supply, context.hook);
        token = context.tokenDeployer.deploy(preparation.scopedSalt, genesis);
        if (token != preparation.predictedToken) revert TokenMismatch();
        address dividend;
        if (params.taxConfiguration.dividendAllocationShare != 0) {
            dividend = context.dividendDeployer.deploy(preparation.scopedSalt);
            if (dividend == params.creatorFeeRecipient || dividend == params.integratorFeeRecipient) {
                revert InvalidConfig();
            }
            if (dividend == context.admittedPolicy.protocolFeeConfiguration.protocolFeeRecipient) {
                revert InvalidConfig();
            }
            Dividend(payable(dividend))
                .initialize(
                    Dividend.Initialization({
                        factory: address(this),
                        taxToken: token,
                        quoteToken: params.quoteToken,
                        hook: address(context.hook),
                        feeEscrow: FeeEscrow(payable(context.hook.feeEscrow())),
                        minimumDividendHolding: params.taxConfiguration.minimumDividendHolding,
                        defaultExclusions: defaultExclusions
                    })
                );
            LaunchToken(token).initializeDividend(dividend);
        }
        LaunchToken asset = LaunchToken(token);
        if (
            asset.factory() != address(this) || asset.totalSupply() != preparation.supply
                || asset.supplyCap() != preparation.supply || asset.decimals() != 18
                || asset.hasRole(asset.DEFAULT_ADMIN_ROLE(), originalCreator)
                || asset.metadataAuthority() != genesis.metadataAuthority
                || asset.hasRole(asset.METADATA_ROLE(), address(this)) != params.metadataEditable
        ) revert NotImmutable();
        Currency c0 = Currency.wrap(params.quoteToken);
        Currency c1 = Currency.wrap(token);
        if (preparation.tokenIsCurrency0) {
            c0 = Currency.wrap(token);
            c1 = Currency.wrap(params.quoteToken);
        }
        key = PoolKey(c0, c1, 0, preparation.spacing, IHooks(address(context.hook)));
        int24 initialTick = preparation.startTick;
        if (preparation.tokenIsCurrency0) initialTick -= preparation.spacing;
        if (initialTick < TickMath.MIN_TICK || initialTick > TickMath.MAX_TICK) revert OutOfBounds();
        context.hook.poolManager().initialize(key, TickMath.getSqrtPriceAtTick(initialTick));
        LaunchHook.PoolRegistration memory registration = LaunchHook.PoolRegistration({
            token: token,
            creator: originalCreator,
            launcher: msg.sender,
            creatorFeeRecipient: params.creatorFeeRecipient,
            feeSlots: params.feeSlots,
            integratorFeeRecipient: params.integratorFeeRecipient,
            dividend: dividend,
            launchTime: uint48(block.timestamp),
            antiSnipeEnabled: params.antiSnipeEnabled,
            admittedPolicy: context.admittedPolicy,
            taxConfiguration: params.taxConfiguration
        });
        context.hook.registerPool(key, registration);
        context.hook.seedLiquidity(key, preparation.seedPositions, preparation.tokenIsCurrency0);
        return (token, key.toId(), key);
    }

    function predictTokenAddress(
        LaunchTokenDeployer deployer,
        Core.LaunchParams calldata params,
        bytes32 salt,
        uint256 supply,
        LaunchHook hook
    ) public view returns (address) {
        return deployer.predictTokenAddress(salt, tokenParams(params, supply, hook));
    }

    function tokenInitCodeHash(
        LaunchTokenDeployer deployer,
        Core.LaunchParams calldata params,
        uint256 supply,
        LaunchHook hook
    ) public view returns (bytes32) {
        return deployer.tokenInitCodeHash(tokenParams(params, supply, hook));
    }

    function tokenParams(Core.LaunchParams calldata params, uint256 supply, LaunchHook hook)
        internal
        view
        returns (LaunchToken.GenesisParams memory genesis)
    {
        address metadataAuthority;
        if (params.metadataEditable) metadataAuthority = address(this);
        genesis.factory = address(this);
        genesis.dividendsEnabled = params.taxConfiguration.dividendAllocationShare != 0;
        genesis.tokenName = params.tokenName;
        genesis.tokenSymbol = params.tokenSymbol;
        genesis.tokenContractURI = params.tokenContractURI;
        genesis.metadataAuthority = metadataAuthority;
        genesis.initialRecipient = address(hook);
        genesis.initialSupply = supply;
        genesis.metadataKeys = params.metadataKeys;
        genesis.metadataValues = params.metadataValues;
    }
}
