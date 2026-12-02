// SPDX-License-Identifier: MIT
// Ported from an MIT-licensed launch suite deployed on Base (2026); mechanics unchanged.
pragma solidity 0.8.26;
import {LaunchOperations} from "./LaunchOperations.sol";
import {IDividendClaimHelper} from "./interfaces/IDividendClaimHelper.sol";
import {LaunchConstants} from "./LaunchConstants.sol";
import {LaunchFactoryCore} from "./LaunchFactoryCore.sol";
import {LaunchHook} from "./LaunchHook.sol";
import {LaunchToken} from "./LaunchToken.sol";
import {ILaunchTokenFactory} from "./LaunchTokenDeployer.sol";
import {IDividendFactory, DividendDeployer} from "./DividendDeployer.sol";
import {FeeMath} from "./FeeMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {LiquidityAmounts} from "v4-periphery/libraries/LiquidityAmounts.sol";
import {AnnouncementRegistry} from "./AnnouncementRegistry.sol";
import {ILaunchBuyAdapter} from "./interfaces/ILaunchBuyAdapter.sol";

/// @notice Stateless validation and genesis calculations, with no asset forwarding or recovery functionality.
contract LaunchValidation {
    uint256 private constant BPS = LaunchConstants.BPS;
    int24 private constant TAIL = type(int24).max;
    uint256 private constant MAX_BANDS = LaunchConstants.MAX_BANDS;
    error InvalidConfig();
    error OutOfBounds();
    error MisalignedOffset();
    error AntiSnipeUnavailable();

    struct RecipientContext {
        address factory;
        LaunchHook hook;
        address tokenDeployer;
        address dividendDeployer;
        address dividendImplementation;
        address dividendClaimHelper;
        address announcementRegistry;
        address launchBuyAdapter;
        address launchBuyRouter;
        address launchBuySwapCaller;
        bool checkLaunchRecords;
    }

    function validatePoolRegistration(LaunchHook.PoolRegistration calldata registration)
        external
        view
        returns (uint8 creatorSlotIndex)
    {
        LaunchHook hook = LaunchHook(msg.sender);
        bool enabled = FeeMath.validateTax(
            registration.taxConfiguration, registration.admittedPolicy, LaunchToken(registration.token).totalSupply()
        );
        if (registration.antiSnipeEnabled && registration.admittedPolicy.antiSnipeConfiguration.windowSeconds == 0) {
            revert LaunchHook.AntiSnipeUnavailable();
        }
        if (enabled != (registration.dividend != address(0)) || registration.creator == address(0)) {
            revert LaunchHook.InvalidFeeConfig();
        }
        _validateHookRecipient(registration.creatorFeeRecipient, hook);
        _validateHookRecipient(registration.admittedPolicy.protocolFeeConfiguration.protocolFeeRecipient, hook);
        if (registration.integratorFeeRecipient != address(0)) {
            _validateHookRecipient(registration.integratorFeeRecipient, hook);
        } else if (registration.taxConfiguration.integratorAllocationShare != 0) {
            revert LaunchHook.InvalidFeeConfig();
        }
        if (
            registration.dividend != address(0)
                && (registration.creatorFeeRecipient == registration.dividend
                    || registration.integratorFeeRecipient == registration.dividend
                    || registration.admittedPolicy.protocolFeeConfiguration.protocolFeeRecipient
                        == registration.dividend)
        ) revert LaunchHook.InvalidFeeConfig();
        if (registration.feeSlots.length != 0) {
            creatorSlotIndex = _validateFeeSlots(registration, LaunchFactoryCore(hook.factory()));
        }
    }

    function _validateHookRecipient(address recipient, LaunchHook hook) private view {
        if (
            recipient == address(0) || recipient == address(hook) || recipient == hook.factory()
                || recipient == hook.feeEscrow() || recipient == address(hook.poolManager())
                || hook.isDividendContract(recipient)
        ) revert LaunchHook.InvalidFeeConfig();
    }

    function _validateFeeSlots(LaunchHook.PoolRegistration calldata registration, LaunchFactoryCore factory)
        private
        view
        returns (uint8 creatorSlotIndex)
    {
        LaunchHook.FeeSlotInput[] calldata slots = registration.feeSlots;
        if (slots.length > 7) revert LaunchHook.InvalidFeeSlots();
        RecipientContext memory context = _recipientContext(factory, factory.hook());
        uint256 totalWeight;
        for (uint256 i; i < slots.length; ++i) {
            LaunchHook.FeeSlotInput calldata slot = slots[i];
            if (slot.relativeWeightBps == 0) revert LaunchHook.InvalidFeeSlots();
            totalWeight += slot.relativeWeightBps;
            _validateRecipient(slot.recipient, context);
            _validateRecipient(slot.admin, context);
            if (slot.recipient == registration.token || slot.admin == registration.token) {
                revert LaunchHook.InvalidFeeConfig();
            }
            if (slot.recipient == registration.dividend || slot.admin == registration.dividend) {
                revert InvalidConfig();
            }
            if (slot.isCreator) {
                if (
                    creatorSlotIndex != 0 || slot.recipient != registration.creatorFeeRecipient
                        || slot.admin != registration.creator
                ) {
                    revert LaunchHook.InvalidFeeSlots();
                }
                creatorSlotIndex = uint8(i + 1);
            }
        }
        if (totalWeight != BPS) revert LaunchHook.InvalidFeeSlots();
    }

    function validateFeeRecipient(address recipient, LaunchFactoryCore factory) external view {
        _validateRecipient(recipient, _recipientContext(factory, factory.hook()));
    }

    function validateLaunchRecipients(
        LaunchFactoryCore factory,
        address creatorFeeRecipient,
        address integratorFeeRecipient,
        address predictedToken,
        bytes32 scopedSalt,
        bool dividendsEnabled
    ) external view {
        RecipientContext memory context = _recipientContext(factory, factory.hook());
        address predictedDividend;
        if (dividendsEnabled) {
            predictedDividend = DividendDeployer(context.dividendDeployer).predictDividendAddress(scopedSalt);
        }
        _validateLaunchRecipient(creatorFeeRecipient, context, predictedToken, predictedDividend);
        if (integratorFeeRecipient != address(0)) {
            _validateLaunchRecipient(integratorFeeRecipient, context, predictedToken, predictedDividend);
        }
        _validateConfiguredRecipients(factory, context, predictedToken, predictedDividend);
    }

    function validateFactoryWiring(LaunchFactoryCore factory) external view {
        LaunchHook hook = factory.hook();
        address registry = factory.announcementRegistry();
        address escrow = hook.feeEscrow();
        if (
            registry == address(0) || registry.code.length == 0
                || AnnouncementRegistry(registry).factory() != address(factory) || !hook.wired()
                || hook.factory() != address(factory) || escrow == address(0) || escrow.code.length == 0
        ) revert InvalidConfig();
        RecipientContext memory context = _recipientContext(factory, hook);
        if (IDividendClaimHelper(context.dividendClaimHelper).factory() != address(factory)) revert InvalidConfig();
        _validateConfiguredRecipients(factory, context, address(0), address(0));
    }

    /// @dev The derived constructor supplies bindings explicitly; the factory has no runtime getters yet.
    function validateInitialDeploymentRecipients(
        address protocolFeeRecipient,
        address factory,
        LaunchHook hook,
        address tokenDeployer,
        DividendDeployer dividendDeployer
    ) external view {
        RecipientContext memory context = _initialRecipientContext(factory, hook);
        context.tokenDeployer = tokenDeployer;
        context.dividendDeployer = address(dividendDeployer);
        context.dividendImplementation = address(dividendDeployer.implementation());
        context.dividendClaimHelper = dividendDeployer.implementation().claimHelper();
        if (IDividendClaimHelper(context.dividendClaimHelper).hook() != address(hook)) revert InvalidConfig();
        _validateRecipient(protocolFeeRecipient, context);
    }

    function validateLaunchTax(
        FeeMath.TaxConfiguration calldata tax,
        FeeMath.TaxPolicy calldata policy,
        uint256 supply,
        bool antiSnipeEnabled
    ) external pure {
        FeeMath.validateTax(tax, policy, supply);
        if (antiSnipeEnabled && policy.antiSnipeConfiguration.windowSeconds == 0) revert AntiSnipeUnavailable();
    }

    function previewTaxConfiguration(
        FeeMath.TaxConfiguration calldata tax,
        FeeMath.TaxPolicy calldata policy,
        uint256 supply,
        uint64 configVersion
    ) external pure returns (FeeMath.TaxConfigurationPreview memory preview) {
        preview.dividendsEnabled = FeeMath.validateTax(tax, policy, supply);
        preview.configVersion = configVersion;
        preview.minimumDividendHoldingRequirement = policy.minimumDividendHoldingRequirement;
        preview.buyRates = FeeMath.rates(tax.buyTaxRate, policy.protocolFeeConfiguration, tax, 0);
        preview.sellRates = FeeMath.rates(tax.sellTaxRate, policy.protocolFeeConfiguration, tax, 0);
    }

    function resolveSeedPositions(
        LaunchFactoryCore.Band[] memory tmpl,
        int24 startTick,
        int24 spacing,
        bool tokenIsCurrency0,
        uint256 supply
    ) external pure returns (LaunchHook.SeedPosition[] memory positions) {
        positions = new LaunchHook.SeedPosition[](tmpl.length);
        // forge-lint: disable-next-line(divide-before-multiply) the truncation IS the alignment
        int24 maxUsable = (TickMath.MAX_TICK / spacing) * spacing;
        // forge-lint: disable-next-line(divide-before-multiply) the truncation IS the alignment
        int24 minUsable = (TickMath.MIN_TICK / spacing) * spacing;

        for (uint256 i = 0; i < tmpl.length; i++) {
            if (tmpl[i].lowerOffset % spacing != 0) revert MisalignedOffset();
            if (tmpl[i].upperOffset != TAIL && tmpl[i].upperOffset % spacing != 0) revert MisalignedOffset();

            int24 tickLower;
            int24 tickUpper;
            if (tokenIsCurrency0) {
                tickLower = startTick + tmpl[i].lowerOffset;
                tickUpper = tmpl[i].upperOffset == TAIL ? maxUsable : startTick + tmpl[i].upperOffset;
            } else {
                tickUpper = startTick - tmpl[i].lowerOffset;
                tickLower = tmpl[i].upperOffset == TAIL ? minUsable : startTick - tmpl[i].upperOffset;
            }
            if (tickLower >= tickUpper) revert OutOfBounds();

            uint256 amount = supply * tmpl[i].supplyShareBps / BPS;
            uint160 sqrtA = TickMath.getSqrtPriceAtTick(tickLower);
            uint160 sqrtB = TickMath.getSqrtPriceAtTick(tickUpper);
            uint128 liquidity = tokenIsCurrency0
                ? LiquidityAmounts.getLiquidityForAmount0(sqrtA, sqrtB, amount)
                : LiquidityAmounts.getLiquidityForAmount1(sqrtA, sqrtB, amount);
            if (liquidity == 0 || liquidity >= uint128(type(int128).max)) revert OutOfBounds();

            positions[i] = LaunchHook.SeedPosition({tickLower: tickLower, tickUpper: tickUpper, liquidity: liquidity});
        }
    }

    function validateBandTemplate(LaunchFactoryCore.Band[] memory newBands, int24 spacing) external pure {
        if (newBands.length == 0 || newBands.length > MAX_BANDS) revert OutOfBounds();
        if (newBands[0].lowerOffset != 0) revert InvalidConfig();
        uint256 totalBps;
        for (uint256 i = 0; i < newBands.length; i++) {
            bool isTail = newBands[i].upperOffset == TAIL;
            if (
                newBands[i].lowerOffset < 0 || newBands[i].supplyShareBps == 0 || (isTail && i != newBands.length - 1)
                    || (!isTail && newBands[i].upperOffset <= newBands[i].lowerOffset)
            ) {
                revert InvalidConfig();
            }
            if (newBands[i].lowerOffset % spacing != 0 || (!isTail && newBands[i].upperOffset % spacing != 0)) {
                revert MisalignedOffset();
            }
            totalBps += newBands[i].supplyShareBps;
        }
        if (totalBps != BPS) revert InvalidConfig();
    }

    function validateTaxPolicy(FeeMath.TaxPolicy calldata policy, uint256 supply, address factory, LaunchHook hook)
        external
        view
    {
        FeeMath.validatePolicy(policy, supply);
        _validateRecipient(
            policy.protocolFeeConfiguration.protocolFeeRecipient, _recipientContext(LaunchFactoryCore(factory), hook)
        );
    }

    /// @dev Constructor validation uses explicit bindings before runtime getters exist.
    function validateInitialTaxPolicy(
        FeeMath.TaxPolicy calldata policy,
        uint256 supply,
        address factory,
        LaunchHook hook
    ) external view {
        FeeMath.validatePolicy(policy, supply);
        _validateRecipient(
            policy.protocolFeeConfiguration.protocolFeeRecipient, _initialRecipientContext(factory, hook)
        );
    }

    function _initialRecipientContext(address factory, LaunchHook hook)
        private
        view
        returns (RecipientContext memory context)
    {
        context.factory = factory;
        context.hook = hook;
        context.launchBuyAdapter = hook.launchBuyAdapter();
        if (context.launchBuyAdapter != address(0)) {
            if (context.launchBuyAdapter.code.length == 0) revert InvalidConfig();
            ILaunchBuyAdapter adapter = ILaunchBuyAdapter(context.launchBuyAdapter);
            context.launchBuyRouter = adapter.router();
            context.launchBuySwapCaller = adapter.swapCaller();
            if (
                context.launchBuyRouter == address(0) || context.launchBuyRouter.code.length == 0
                    || context.launchBuySwapCaller == address(0) || context.launchBuySwapCaller.code.length == 0
            ) revert InvalidConfig();
        }
    }

    function _recipientContext(LaunchFactoryCore factory, LaunchHook hook)
        private
        view
        returns (RecipientContext memory context)
    {
        context = _initialRecipientContext(address(factory), hook);
        context.tokenDeployer = ILaunchTokenFactory(address(factory)).tokenDeployer();
        context.dividendDeployer = IDividendFactory(address(factory)).dividendDeployer();
        context.dividendImplementation = address(DividendDeployer(context.dividendDeployer).implementation());
        context.dividendClaimHelper = DividendDeployer(context.dividendDeployer).implementation().claimHelper();
        context.announcementRegistry = factory.announcementRegistry();
        context.checkLaunchRecords = true;
    }

    function _validateConfiguredRecipients(
        LaunchFactoryCore factory,
        RecipientContext memory context,
        address predictedToken,
        address predictedDividend
    ) private view {
        _validateLaunchRecipient(
            factory.taxPolicy().protocolFeeConfiguration.protocolFeeRecipient,
            context,
            predictedToken,
            predictedDividend
        );
    }

    function _validateLaunchRecipient(
        address recipient,
        RecipientContext memory context,
        address predictedToken,
        address predictedDividend
    ) private view {
        if (recipient == predictedToken || recipient == predictedDividend) {
            revert InvalidConfig();
        }
        _validateRecipient(recipient, context);
    }

    function _validateRecipient(address recipient, RecipientContext memory context) private view {
        LaunchHook hook = context.hook;
        if (
            recipient == address(0) || recipient == context.factory || recipient == address(hook)
                || recipient == address(hook.poolManager()) || recipient == hook.feeEscrow()
                || hook.isDividendContract(recipient) || recipient == address(this)
                || recipient == address(LaunchOperations) || recipient == context.tokenDeployer
                || recipient == context.dividendDeployer || recipient == context.dividendImplementation
                || recipient == context.dividendClaimHelper || recipient == context.announcementRegistry
                || recipient == context.launchBuyAdapter || recipient == context.launchBuyRouter
                || recipient == context.launchBuySwapCaller
        ) revert InvalidConfig();
        if (context.checkLaunchRecords && LaunchFactoryCore(context.factory).isLaunchToken(recipient)) {
            revert InvalidConfig();
        }
    }
}
