// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {LaunchBase} from "./LaunchBase.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchFactory} from "../../src/launchpad/LaunchFactory.sol";
import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchOperations} from "../../src/launchpad/LaunchOperations.sol";
import {LaunchValidation} from "../../src/launchpad/LaunchValidation.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {LaunchToken} from "../../src/launchpad/LaunchToken.sol";
import {AnnouncementRegistry} from "../../src/launchpad/AnnouncementRegistry.sol";
import {FeeMath} from "../../src/launchpad/FeeMath.sol";
import {IQuoteRegistry} from "../../src/launchpad/interfaces/IQuoteRegistry.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {TestSwapper} from "../utils/TestSwapper.sol";
import {MockLaunchBuyAdapter} from "../mocks/MockLaunchBuyAdapter.sol";

contract AdminTest is LaunchBase {
    address internal priceBot = makeAddr("priceBot");

    function notOwner(address who) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, who);
    }

    /// @dev Expect exactly one configVersion bump with its event around the call made by the caller afterwards.
    function expectBump() internal {
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.ConfigVersionUpdated(factory.configVersion() + 1);
    }

    // ============================================================
    //                        OWNERSHIP
    // ============================================================

    function test_ownable2Step() public {
        assertEq(factory.owner(), address(this));
        factory.transferOwnership(stranger);
        assertEq(factory.pendingOwner(), stranger);
        assertEq(factory.owner(), address(this), "two-step: not yet");
        vm.prank(creatorA);
        vm.expectRevert(notOwner(creatorA));
        factory.acceptOwnership();
        vm.prank(stranger);
        factory.acceptOwnership();
        assertEq(factory.owner(), stranger);
        vm.expectRevert(notOwner(address(this)));
        factory.setNativeLaunchFee(1);
        vm.prank(stranger);
        factory.setNativeLaunchFee(1);
    }

    function test_onlyOwnerSetters() public {
        vm.startPrank(stranger);
        vm.expectRevert(notOwner(stranger));
        factory.registerQuote(address(weth), ETH_START_TICK);
        vm.expectRevert(notOwner(stranger));
        factory.unregisterQuote(NATIVE);
        vm.expectRevert(LaunchFactory.UnauthorizedPriceUpdater.selector);
        factory.setQuoteStartTick(NATIVE, ETH_START_TICK, 1);
        vm.expectRevert(notOwner(stranger));
        factory.setPriceUpdater(stranger);
        vm.expectRevert(notOwner(stranger));
        factory.setLaunchCreationEnabled(false);
        vm.expectRevert(notOwner(stranger));
        factory.setLaunchSupply(1e25);
        vm.expectRevert(notOwner(stranger));
        factory.setTickSpacing(100);
        vm.expectRevert(notOwner(stranger));
        factory.setBandTemplate(new LaunchFactoryCore.Band[](0));
        vm.expectRevert(notOwner(stranger));
        factory.setTaxPolicy(basePolicy());
        vm.expectRevert(notOwner(stranger));
        factory.setTaxFeeBounds(basePolicy().taxFeeBounds);
        vm.expectRevert(notOwner(stranger));
        factory.setProtocolFeeConfiguration(basePolicy().protocolFeeConfiguration);
        vm.expectRevert(notOwner(stranger));
        factory.setAntiSnipeConfiguration(basePolicy().antiSnipeConfiguration);
        vm.expectRevert(notOwner(stranger));
        factory.setMinimumDividendHoldingRequirement(1);
        vm.expectRevert(notOwner(stranger));
        factory.setNativeLaunchFee(1);
        vm.expectRevert(notOwner(stranger));
        factory.setAnnouncementRegistry(stranger);
        vm.expectRevert(notOwner(stranger));
        factory.setLaunchBuyAdapter(stranger);
        vm.expectRevert(notOwner(stranger));
        factory.setDefaultDividendExclusion(stranger, true);
        vm.expectRevert(notOwner(stranger));
        factory.transferCreatorAdmin(stranger);
        vm.expectRevert(notOwner(stranger));
        factory.cancelCreatorAdminTransfer();
        vm.expectRevert(notOwner(stranger));
        factory.revokeCreatorAdmin();
        vm.expectRevert(notOwner(stranger));
        factory.renounceOwnership();
        vm.stopPrank();
    }

    function test_renounceGuard() public {
        vm.expectRevert(LaunchFactoryCore.UnsafeOwnershipRenunciation.selector);
        factory.renounceOwnership(); // creation enabled
        factory.setLaunchCreationEnabled(false);
        factory.setPriceUpdater(priceBot);
        vm.expectRevert(LaunchFactoryCore.UnsafeOwnershipRenunciation.selector);
        factory.renounceOwnership();
        factory.setPriceUpdater(address(0));
        factory.transferCreatorAdmin(stranger);
        vm.expectRevert(LaunchFactoryCore.UnsafeOwnershipRenunciation.selector);
        factory.renounceOwnership(); // pending creator admin
        vm.prank(stranger);
        factory.acceptCreatorAdmin();
        vm.expectRevert(LaunchFactoryCore.UnsafeOwnershipRenunciation.selector);
        factory.renounceOwnership(); // creator admin set
        factory.revokeCreatorAdmin();
        MockLaunchBuyAdapter adapter =
            new MockLaunchBuyAdapter(address(factory), address(hook), address(poolManager), swapper, swapper);
        factory.setLaunchBuyAdapter(address(adapter));
        vm.expectRevert(LaunchFactoryCore.UnsafeOwnershipRenunciation.selector);
        factory.renounceOwnership(); // adapter set
        factory.setLaunchBuyAdapter(address(0));
        factory.renounceOwnership();
        assertEq(factory.owner(), address(0));
    }

    // ============================================================
    //                        QUOTES
    // ============================================================

    function test_quotes_registerUnregisterRevisions() public {
        ERC20Mock q = new ERC20Mock(8);
        assertEq(factory.quoteRevision(address(q)), 0);
        vm.expectRevert(LaunchFactory.InvalidQuoteToken.selector);
        factory.registerQuote(stranger, ETH_START_TICK);
        vm.expectRevert(LaunchFactoryCore.QuoteAlreadyRegistered.selector);
        factory.registerQuote(NATIVE, ETH_START_TICK);
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        factory.registerQuote(address(q), TickMath.MIN_TICK + TICK_SPACING - 1);
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        factory.registerQuote(address(q), TickMath.MAX_TICK - TICK_SPACING + 1);
        vm.expectRevert(LaunchFactory.MisalignedStartTick.selector);
        factory.registerQuote(address(q), -100);

        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.QuoteRegistered(address(q), 8, -200_000, 1);
        expectBump();
        factory.registerQuote(address(q), -200_000);
        (bool registered, uint8 dec, int24 tick) = factory.quoteConfig(address(q));
        assertTrue(registered);
        assertEq(dec, 8);
        assertEq(tick, -200_000);
        assertEq(factory.quoteRevision(address(q)), 1);

        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.QuoteUnregistered(address(q), 2);
        expectBump();
        factory.unregisterQuote(address(q));
        (registered, dec, tick) = factory.quoteConfig(address(q));
        assertFalse(registered);
        assertEq(dec, 0);
        assertEq(tick, 0);
        vm.expectRevert(LaunchFactoryCore.QuoteNotRegistered.selector);
        factory.unregisterQuote(address(q));
        // re-registration continues the revision counter
        factory.registerQuote(address(q), -200_000);
        assertEq(factory.quoteRevision(address(q)), 3);
        // the edges are allowed
        ERC20Mock q2 = new ERC20Mock(18);
        factory.registerQuote(
            address(q2), (TickMath.MIN_TICK + TICK_SPACING) / TICK_SPACING * TICK_SPACING + TICK_SPACING
        );
    }

    function test_quotes_startTickUpdates_withRevisionAndPriceUpdater() public {
        uint64 version = factory.configVersion();
        vm.expectRevert(LaunchFactoryCore.QuoteNotRegistered.selector);
        factory.setQuoteStartTick(address(weth), -200_000, 0);
        vm.expectRevert(abi.encodeWithSelector(LaunchFactory.StaleQuoteRevision.selector, NATIVE, 7, 1));
        factory.setQuoteStartTick(NATIVE, -200_000, 7);
        vm.expectRevert(LaunchFactory.MisalignedStartTick.selector);
        factory.setQuoteStartTick(NATIVE, -200_001, 1);
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        factory.setQuoteStartTick(NATIVE, TickMath.MAX_TICK, 1);

        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.QuoteStartTickUpdated(NATIVE, ETH_START_TICK, -200_000, 2);
        factory.setQuoteStartTick(NATIVE, -200_000, 1);
        (,, int24 tick) = factory.quoteConfig(NATIVE);
        assertEq(tick, -200_000);
        assertEq(factory.quoteRevision(NATIVE), 2);
        // a re-peg does not bump configVersion (quoted launches stay valid; the revision guards the bot instead)
        assertEq(factory.configVersion(), version, "tick re-peg leaves configVersion alone");
        // same tick: no revision bump, no event
        vm.recordLogs();
        factory.setQuoteStartTick(NATIVE, -200_000, 2);
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(factory.quoteRevision(NATIVE), 2);

        // price updater role
        vm.prank(priceBot);
        vm.expectRevert(LaunchFactory.UnauthorizedPriceUpdater.selector);
        factory.setQuoteStartTick(NATIVE, -200_200, 2);
        expectBump();
        vm.expectEmit(address(factory));
        emit LaunchFactory.PriceUpdaterUpdated(address(0), priceBot);
        factory.setPriceUpdater(priceBot);
        vm.prank(priceBot);
        factory.setQuoteStartTick(NATIVE, -200_200, 2);
        assertEq(factory.quoteRevision(NATIVE), 3);
        // the bot cannot register or unregister
        vm.prank(priceBot);
        vm.expectRevert(notOwner(priceBot));
        factory.unregisterQuote(NATIVE);
        // the new tick is used by the next launch
        (,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        assertEq(currentTick(k), 200_200);
        // no-op setter
        vm.recordLogs();
        factory.setPriceUpdater(priceBot);
        assertEq(vm.getRecordedLogs().length, 0);
    }

    function test_quotes_batches() public {
        ERC20Mock a = ERC20Mock(address(0x2222));
        ERC20Mock b = ERC20Mock(address(0x3333));
        vm.etch(address(a), address(quote6).code);
        vm.etch(address(b), address(quote6).code);
        IQuoteRegistry.QuoteRegistration[] memory regs = new IQuoteRegistry.QuoteRegistration[](2);
        regs[0] = IQuoteRegistry.QuoteRegistration(address(b), -200_000);
        regs[1] = IQuoteRegistry.QuoteRegistration(address(a), -200_000);
        vm.expectRevert(LaunchFactory.QuoteBatchNotSorted.selector);
        factory.batchRegisterQuotes(regs);
        vm.expectRevert(LaunchFactory.QuoteBatchOutOfBounds.selector);
        factory.batchRegisterQuotes(new IQuoteRegistry.QuoteRegistration[](0));
        vm.expectRevert(LaunchFactory.QuoteBatchOutOfBounds.selector);
        factory.batchRegisterQuotes(new IQuoteRegistry.QuoteRegistration[](65));
        (regs[0], regs[1]) = (regs[1], regs[0]);
        uint64 version = factory.configVersion();
        factory.batchRegisterQuotes(regs);
        assertEq(factory.configVersion(), version + 1, "one bump per batch");
        (bool ra,,) = factory.quoteConfig(address(a));
        (bool rb,,) = factory.quoteConfig(address(b));
        assertTrue(ra && rb);
        // duplicates inside a batch fail as a whole (strictly ascending addresses)
        address c = address(0x4444);
        vm.etch(c, address(quote6).code);
        regs[0] = IQuoteRegistry.QuoteRegistration(c, -200_000);
        regs[1] = IQuoteRegistry.QuoteRegistration(c, -200_000);
        vm.expectRevert(LaunchFactory.QuoteBatchNotSorted.selector);
        factory.batchRegisterQuotes(regs);

        IQuoteRegistry.QuoteTickUpdate[] memory ups = new IQuoteRegistry.QuoteTickUpdate[](2);
        ups[0] = IQuoteRegistry.QuoteTickUpdate(address(a), -200_200, 1);
        ups[1] = IQuoteRegistry.QuoteTickUpdate(address(b), -200_400, 0);
        vm.expectRevert(abi.encodeWithSelector(LaunchFactory.StaleQuoteRevision.selector, address(b), 0, 1));
        factory.batchSetQuoteStartTicks(ups);
        ups[1].expectedRevision = 1;
        factory.setPriceUpdater(priceBot);
        vm.prank(priceBot);
        factory.batchSetQuoteStartTicks(ups);
        (,, int24 ta) = factory.quoteConfig(address(a));
        (,, int24 tb) = factory.quoteConfig(address(b));
        assertEq(ta, -200_200);
        assertEq(tb, -200_400);
        vm.expectRevert(LaunchFactory.QuoteBatchOutOfBounds.selector);
        factory.batchSetQuoteStartTicks(new IQuoteRegistry.QuoteTickUpdate[](0));

        address[] memory del = new address[](2);
        del[0] = address(b);
        del[1] = address(a);
        vm.expectRevert(LaunchFactory.QuoteBatchNotSorted.selector);
        factory.batchUnregisterQuotes(del);
        (del[0], del[1]) = (del[1], del[0]);
        version = factory.configVersion();
        factory.batchUnregisterQuotes(del);
        assertEq(factory.configVersion(), version + 1);
        (ra,,) = factory.quoteConfig(address(a));
        assertFalse(ra);
        vm.expectRevert(LaunchFactory.QuoteBatchOutOfBounds.selector);
        factory.batchUnregisterQuotes(new address[](0));
    }

    // ============================================================
    //                        SUPPLY / SPACING / BANDS
    // ============================================================

    function test_launchSupply_bounds() public {
        uint256 minSupply = factory.MIN_SUPPLY();
        uint256 maxSupply = factory.MAX_SUPPLY();
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        factory.setLaunchSupply(minSupply - 1);
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        factory.setLaunchSupply(maxSupply + 1);
        vm.recordLogs();
        factory.setLaunchSupply(SUPPLY);
        assertEq(vm.getRecordedLogs().length, 0, "same value is a no-op");
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.LaunchSupplyUpdated(SUPPLY, 5e26);
        expectBump();
        factory.setLaunchSupply(5e26);
        assertEq(factory.launchSupply(), 5e26);
        (address t,,) = launchDefault(creatorA, NATIVE);
        assertEq(LaunchToken(t).totalSupply(), 5e26, "new launches use the new supply");
        // the supply cannot fall under the minimum dividend holding requirement
        factory.setMinimumDividendHoldingRequirement(5e26);
        vm.expectRevert(LaunchFactoryCore.InvalidMinimumDividendHoldingRequirement.selector);
        factory.setLaunchSupply(4e26);
        factory.setLaunchSupply(minSupply + 5e26);
    }

    function test_tickSpacing_boundsAndBandAlignment() public {
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        factory.setTickSpacing(0);
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        factory.setTickSpacing(-200);
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        factory.setTickSpacing(16_385);
        vm.recordLogs();
        factory.setTickSpacing(TICK_SPACING);
        assertEq(vm.getRecordedLogs().length, 0);
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.TickSpacingUpdated(TICK_SPACING, 16_384);
        expectBump();
        factory.setTickSpacing(16_384);
        factory.setTickSpacing(TICK_SPACING);

        LaunchFactoryCore.Band[] memory bands = new LaunchFactoryCore.Band[](2);
        bands[0] = LaunchFactoryCore.Band(0, 2000, 5000);
        bands[1] = LaunchFactoryCore.Band(2000, TAIL, 5000);
        factory.setBandTemplate(bands);
        vm.expectRevert(LaunchFactoryCore.MisalignedOffset.selector);
        factory.setTickSpacing(300); // 2000 % 300 != 0
        factory.setTickSpacing(400);
        assertEq(factory.tickSpacing(), 400);
        // the band template must itself be aligned to the live spacing
        bands[0] = LaunchFactoryCore.Band(0, 2200, 5000);
        bands[1] = LaunchFactoryCore.Band(2200, TAIL, 5000);
        vm.expectRevert(LaunchValidation.MisalignedOffset.selector);
        factory.setBandTemplate(bands);
    }

    function test_bandTemplate_validation() public {
        vm.expectRevert(LaunchValidation.OutOfBounds.selector);
        factory.setBandTemplate(new LaunchFactoryCore.Band[](0));
        LaunchFactoryCore.Band[] memory bands = new LaunchFactoryCore.Band[](11);
        vm.expectRevert(LaunchValidation.OutOfBounds.selector);
        factory.setBandTemplate(bands);

        bands = new LaunchFactoryCore.Band[](1);
        bands[0] = LaunchFactoryCore.Band(200, TAIL, 10_000);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setBandTemplate(bands); // first band must start at 0
        bands[0] = LaunchFactoryCore.Band(0, TAIL, 0);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setBandTemplate(bands); // zero share
        bands[0] = LaunchFactoryCore.Band(0, TAIL, 9999);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setBandTemplate(bands); // sum != 10_000
        bands[0] = LaunchFactoryCore.Band(0, 0, 10_000);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setBandTemplate(bands); // upper <= lower
        bands[0] = LaunchFactoryCore.Band(0, 2100, 10_000);
        vm.expectRevert(LaunchValidation.MisalignedOffset.selector);
        factory.setBandTemplate(bands);

        bands = new LaunchFactoryCore.Band[](2);
        bands[0] = LaunchFactoryCore.Band(0, TAIL, 5000);
        bands[1] = LaunchFactoryCore.Band(2000, 4000, 5000);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setBandTemplate(bands); // TAIL only on the last band
        bands[0] = LaunchFactoryCore.Band(0, 2000, 5000);
        bands[1] = LaunchFactoryCore.Band(-200, TAIL, 5000);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setBandTemplate(bands); // negative offset

        // ten bands, exactly 10_000 bps
        bands = new LaunchFactoryCore.Band[](10);
        for (uint256 i; i < 10; ++i) {
            int24 lower = int24(int256(i)) * 1000;
            bands[i] = LaunchFactoryCore.Band(lower, i == 9 ? TAIL : lower + 1000, 1000);
        }
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.BandTemplateUpdated(10);
        expectBump();
        factory.setBandTemplate(bands);
        LaunchFactoryCore.Band[] memory stored = factory.bandTemplate();
        assertEq(stored.length, 10);
        assertEq(stored[9].upperOffset, TAIL);
        assertEq(stored[3].lowerOffset, 3000);
        // a launch under the new template seeds ten positions
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        int24 start = startTickFor(NATIVE, false);
        for (uint256 i; i < 10; ++i) {
            int24 upper = start - bands[i].lowerOffset;
            int24 lower = i == 9 ? (TickMath.MIN_TICK / TICK_SPACING) * TICK_SPACING : start - bands[i].upperOffset;
            assertGt(positionLiquidity(k, lower, upper), 0);
        }
        assertLt(IERC20(t).balanceOf(address(hook)), 1e6);
    }

    // ============================================================
    //                        TAX POLICY
    // ============================================================

    function test_taxPolicy_setAndBump() public {
        FeeMath.TaxPolicy memory policy = basePolicy();
        vm.recordLogs();
        factory.setTaxPolicy(policy);
        assertEq(vm.getRecordedLogs().length, 0, "unchanged policy: no bump, no event");

        policy.taxFeeBounds.maximumBuyTaxRate = 20 * PCT;
        uint64 next = factory.configVersion() + 1;
        expectBump();
        vm.expectEmit(address(factory));
        emit LaunchOperations.TaxPolicyUpdated(next, policy);
        factory.setTaxPolicy(policy);
        assertEq(factory.taxPolicy().taxFeeBounds.maximumBuyTaxRate, 20 * PCT);
        assertEq(factory.configVersion(), next);

        // focused setters touch one section each
        factory.setTaxFeeBounds(FeeMath.TaxFeeBounds(2 * PCT, 8 * PCT, 2 * PCT, 8 * PCT));
        assertEq(factory.taxPolicy().taxFeeBounds.minimumSellTaxRate, 2 * PCT);
        factory.setMinimumDividendHoldingRequirement(5e22);
        assertEq(factory.taxPolicy().minimumDividendHoldingRequirement, 5e22);
        factory.setAntiSnipeConfiguration(FeeMath.AntiSnipeConfiguration(50 * PCT, 60));
        assertEq(factory.taxPolicy().antiSnipeConfiguration.windowSeconds, 60);
        address newRecipient = makeAddr("newProtocol");
        factory.setProtocolFeeConfiguration(FeeMath.ProtocolFeeConfiguration(20 * PCT, PCT, 2 * PCT, newRecipient));
        assertEq(factory.taxPolicy().protocolFeeConfiguration.protocolFeeRecipient, newRecipient);
        // the new policy is what the next launch freezes
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.taxConfiguration.buyTaxRate = 8 * PCT;
        p.taxConfiguration.sellTaxRate = 8 * PCT;
        (, PoolId id,) = launch(creatorA, p);
        assertEq(poolCfg(id).protocolFeeConfiguration.protocolFeeRecipient, newRecipient);
        assertEq(poolCfg(id).antiSnipeConfiguration.windowSeconds, 60);
        FeeMath.Rates memory r = ratesFor(id, true);
        assertEq(r.protocolRate, 16e21, "20% of 8% = 1.6%, within [1%, 2%]");
    }

    function test_taxPolicy_validation() public {
        (address t,,) = launchDefault(creatorA, NATIVE);
        FeeMath.TaxFeeBounds memory b = basePolicy().taxFeeBounds;
        b.minimumBuyTaxRate = b.maximumBuyTaxRate + 1;
        vm.expectRevert(FeeMath.InvalidTaxBounds.selector);
        factory.setTaxFeeBounds(b);
        b = basePolicy().taxFeeBounds;
        b.maximumSellTaxRate = uint32(LaunchHookMax.MAX_TOTAL_FEE_RATE) + 1;
        vm.expectRevert(FeeMath.InvalidTaxBounds.selector);
        factory.setTaxFeeBounds(b);
        b.maximumSellTaxRate = uint32(LaunchHookMax.MAX_TOTAL_FEE_RATE); // 99% exactly is admitted
        factory.setAntiSnipeConfiguration(FeeMath.AntiSnipeConfiguration(ANTI_SNIPE_START, 0));
        factory.setTaxFeeBounds(b);
        b.minimumBuyTaxRate = PROTOCOL_MIN - 1; // below the protocol floor
        vm.expectRevert(FeeMath.InvalidTaxBounds.selector);
        factory.setTaxFeeBounds(b);
        b.minimumBuyTaxRate = 0; // zero admits an untaxed side
        b.maximumBuyTaxRate = 0;
        factory.setTaxFeeBounds(b);

        FeeMath.ProtocolFeeConfiguration memory pcfg = basePolicy().protocolFeeConfiguration;
        pcfg.protocolTaxShare = uint32(SCALE) + 1;
        vm.expectRevert(FeeMath.InvalidProtocolFeeConfiguration.selector);
        factory.setProtocolFeeConfiguration(pcfg);
        pcfg = basePolicy().protocolFeeConfiguration;
        pcfg.minimumProtocolFeeRate = pcfg.maximumProtocolFeeRate + 1;
        vm.expectRevert(FeeMath.InvalidProtocolFeeConfiguration.selector);
        factory.setProtocolFeeConfiguration(pcfg);
        pcfg = basePolicy().protocolFeeConfiguration;
        pcfg.maximumProtocolFeeRate = uint32(LaunchHookMax.MAX_TOTAL_FEE_RATE) + 1;
        vm.expectRevert(FeeMath.InvalidProtocolFeeConfiguration.selector);
        factory.setProtocolFeeConfiguration(pcfg);
        // protocol recipient deny list, including launched tokens
        pcfg = basePolicy().protocolFeeConfiguration;
        pcfg.protocolFeeRecipient = address(hook);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setProtocolFeeConfiguration(pcfg);
        pcfg.protocolFeeRecipient = address(0);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setProtocolFeeConfiguration(pcfg);
        pcfg.protocolFeeRecipient = t;
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setProtocolFeeConfiguration(pcfg);

        factory.setTaxFeeBounds(basePolicy().taxFeeBounds);
        vm.expectRevert(FeeMath.InvalidFeeSchedule.selector);
        factory.setAntiSnipeConfiguration(
            FeeMath.AntiSnipeConfiguration(uint32(LaunchHookMax.MAX_TOTAL_FEE_RATE) + 1, 20)
        );
        vm.expectRevert(FeeMath.InvalidFeeSchedule.selector);
        factory.setAntiSnipeConfiguration(FeeMath.AntiSnipeConfiguration(MAX_TAX - 1, 20)); // below the max tax
        factory.setAntiSnipeConfiguration(FeeMath.AntiSnipeConfiguration(MAX_TAX, 20)); // equal is fine
        factory.setAntiSnipeConfiguration(FeeMath.AntiSnipeConfiguration(0, 0)); // window 0 disables it

        vm.expectRevert(FeeMath.InvalidMinimumDividendHoldingRequirement.selector);
        factory.setMinimumDividendHoldingRequirement(SUPPLY + 1);
        factory.setMinimumDividendHoldingRequirement(SUPPLY);
    }

    function test_previewTaxConfiguration() public view {
        FeeMath.TaxConfiguration memory tc = taxConfig(5 * PCT, 8 * PCT, 50 * PCT, 0, 50 * PCT, 0, MIN_DIVIDEND_HOLDING);
        FeeMath.TaxConfigurationPreview memory pv = factory.previewTaxConfiguration(tc);
        assertEq(pv.configVersion, factory.configVersion());
        assertTrue(pv.dividendsEnabled);
        assertEq(pv.minimumDividendHoldingRequirement, MIN_DIVIDEND_HOLDING);
        assertEq(pv.buyRates.quoteRate, 5e22);
        assertEq(pv.buyRates.protocolRate, 5e21);
        assertEq(pv.buyRates.dividendRate, (5e22 - 5e21) / 2);
        assertEq(pv.sellRates.quoteRate, 8e22);
        assertEq(pv.sellRates.protocolRate, 8e21);
        assertEq(pv.sellRates.surchargeRate, 0);
    }

    function test_previewTaxConfiguration_rejectsInvalid() public {
        FeeMath.TaxConfiguration memory tc = taxConfig(MAX_TAX + 1, 5 * PCT, uint32(SCALE), 0, 0, 0, 0);
        vm.expectRevert(FeeMath.InvalidTaxConfiguration.selector);
        factory.previewTaxConfiguration(tc);
    }

    // ============================================================
    //                        MISC SETTERS
    // ============================================================

    function test_nativeLaunchFee() public {
        vm.recordLogs();
        factory.setNativeLaunchFee(0);
        assertEq(vm.getRecordedLogs().length, 0);
        expectBump();
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.NativeLaunchFeeUpdated(0, 1 ether);
        factory.setNativeLaunchFee(1 ether);
        assertEq(factory.nativeLaunchFee(), 1 ether);
    }

    function test_announcementRegistry_setOnce() public {
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.setAnnouncementRegistry(address(registry));
        AnnouncementRegistry fresh = new AnnouncementRegistry(address(factory));
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.setAnnouncementRegistry(address(fresh));
        assertEq(factory.announcementRegistry(), address(registry));
        vm.expectRevert(AnnouncementRegistry.ZeroAddress.selector);
        new AnnouncementRegistry(address(0));
        vm.expectRevert(AnnouncementRegistry.ZeroAddress.selector);
        new AnnouncementRegistry(stranger);
    }

    function test_launchBuyAdapter_setUnset() public {
        vm.recordLogs();
        factory.setLaunchBuyAdapter(address(0));
        assertEq(vm.getRecordedLogs().length, 0, "unset when none: no-op");
        MockLaunchBuyAdapter adapter =
            new MockLaunchBuyAdapter(address(factory), address(hook), address(poolManager), swapper, swapper);
        expectBump();
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.LaunchBuyAdapterUpdated(address(0), address(adapter));
        factory.setLaunchBuyAdapter(address(adapter));
        // the adapter, its router and swap caller join the recipient deny list
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.creatorFeeRecipient = address(adapter);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        vm.prank(creatorA);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.createLaunch(p);
        p.creatorFeeRecipient = address(swapper);
        vm.prank(creatorA);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.createLaunch(p);
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.LaunchBuyAdapterUpdated(address(adapter), address(0));
        factory.setLaunchBuyAdapter(address(0));
        assertEq(hook.launchBuyAdapter(), address(0));
    }

    function test_defaultDividendExclusions_limitAndOrdering() public {
        vm.expectRevert(LaunchOperations.InvalidConfig.selector);
        factory.setDefaultDividendExclusion(address(0), true);
        address[] memory list = new address[](64);
        for (uint256 i; i < 64; ++i) {
            list[i] = address(uint160(0x10000 + i));
            if (i == 0) {
                vm.expectEmit(address(factory));
                emit LaunchFactoryCore.DefaultDividendExclusionUpdated(list[0], true, factory.configVersion() + 1);
            }
            factory.setDefaultDividendExclusion(list[i], true);
        }
        assertEq(factory.defaultDividendExclusions().length, 64);
        vm.expectRevert(LaunchOperations.OutOfBounds.selector);
        factory.setDefaultDividendExclusion(address(0x20000), true);
        // adding an existing entry or removing a missing one is a no-op without a bump
        uint64 version = factory.configVersion();
        factory.setDefaultDividendExclusion(list[3], true);
        factory.setDefaultDividendExclusion(address(0x20000), false);
        assertEq(factory.configVersion(), version);
        // swap-and-pop removal
        factory.setDefaultDividendExclusion(list[3], false);
        address[] memory after_ = factory.defaultDividendExclusions();
        assertEq(after_.length, 63);
        assertEq(after_[3], list[63]);
        factory.setDefaultDividendExclusion(list[63], false);
        assertEq(factory.defaultDividendExclusions().length, 62);
        assertEq(factory.defaultDividendExclusions()[3], list[62], "last entry moved into the hole");
        assertEq(factory.defaultDividendExclusions()[4], list[4]);
        factory.setDefaultDividendExclusion(list[63], true); // can be re-added after removal
        assertEq(factory.configVersion(), version + 3);
    }

    function test_creatorAdmin_twoStep() public {
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.transferCreatorAdmin(address(hook));
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.transferCreatorAdmin(address(0));
        (address t,,) = launchDefault(creatorA, NATIVE);
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.transferCreatorAdmin(t);

        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.CreatorAdminTransferStarted(address(0), stranger);
        factory.transferCreatorAdmin(stranger);
        assertEq(factory.pendingCreatorAdmin(), stranger);
        assertEq(factory.creatorAdmin(), address(0));
        vm.recordLogs();
        factory.transferCreatorAdmin(stranger);
        assertEq(vm.getRecordedLogs().length, 0, "same pending: no-op");
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.NotPendingCreatorAdmin.selector);
        factory.acceptCreatorAdmin();
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.CreatorAdminTransferred(address(0), stranger);
        vm.prank(stranger);
        factory.acceptCreatorAdmin();
        assertEq(factory.creatorAdmin(), stranger);
        assertEq(factory.pendingCreatorAdmin(), address(0));
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.transferCreatorAdmin(stranger); // already the admin
        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotPendingCreatorAdmin.selector);
        factory.acceptCreatorAdmin();

        // cancel a pending handover
        factory.transferCreatorAdmin(creatorB);
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.CreatorAdminTransferCancelled(stranger, creatorB);
        factory.cancelCreatorAdminTransfer();
        assertEq(factory.pendingCreatorAdmin(), address(0));
        vm.recordLogs();
        factory.cancelCreatorAdminTransfer();
        assertEq(vm.getRecordedLogs().length, 0);

        // revoke clears both
        factory.transferCreatorAdmin(creatorB);
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.CreatorAdminTransferCancelled(stranger, creatorB);
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.CreatorAdminRevoked(stranger);
        factory.revokeCreatorAdmin();
        assertEq(factory.creatorAdmin(), address(0));
        assertEq(factory.pendingCreatorAdmin(), address(0));
        vm.recordLogs();
        factory.revokeCreatorAdmin();
        assertEq(vm.getRecordedLogs().length, 0);
    }

    function test_launchCreationEnabled_toggle() public {
        vm.recordLogs();
        factory.setLaunchCreationEnabled(true);
        assertEq(vm.getRecordedLogs().length, 0, "same value: no-op");
        expectBump();
        vm.expectEmit(address(factory));
        emit LaunchFactory.LaunchCreationEnabledUpdated(false);
        factory.setLaunchCreationEnabled(false);
        assertFalse(factory.launchCreationEnabled());
        expectBump();
        factory.setLaunchCreationEnabled(true);
        assertTrue(factory.launchCreationEnabled());
    }

    // ============================================================
    //                        CONFIG VERSION
    // ============================================================

    function test_configVersion_bumpsOnEveryChange_andInvalidatesQuotedLaunch() public {
        uint64 v = factory.configVersion();
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);

        factory.setPriceUpdater(priceBot);
        assertEq(factory.configVersion(), ++v);
        factory.setNativeLaunchFee(1);
        assertEq(factory.configVersion(), ++v);
        factory.setNativeLaunchFee(0);
        assertEq(factory.configVersion(), ++v);
        factory.setLaunchSupply(2e27);
        assertEq(factory.configVersion(), ++v);
        factory.setTickSpacing(100);
        assertEq(factory.configVersion(), ++v);
        LaunchFactoryCore.Band[] memory bands = new LaunchFactoryCore.Band[](1);
        bands[0] = LaunchFactoryCore.Band(0, TAIL, 10_000);
        factory.setBandTemplate(bands);
        assertEq(factory.configVersion(), ++v, "band template re-set always bumps");
        factory.setMinimumDividendHoldingRequirement(2e22);
        assertEq(factory.configVersion(), ++v);
        factory.setDefaultDividendExclusion(stranger, true);
        assertEq(factory.configVersion(), ++v);
        factory.registerQuote(address(weth), ETH_START_TICK);
        assertEq(factory.configVersion(), ++v);
        factory.unregisterQuote(address(weth));
        assertEq(factory.configVersion(), ++v);
        factory.setLaunchCreationEnabled(false);
        assertEq(factory.configVersion(), ++v);
        factory.setLaunchCreationEnabled(true);
        assertEq(factory.configVersion(), ++v);
        // creator-admin and ownership changes are not economics and do not bump
        factory.transferCreatorAdmin(stranger);
        factory.transferOwnership(stranger);
        assertEq(factory.configVersion(), v);

        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(LaunchFactoryCore.StaleConfig.selector, p.expectedConfigVersion, v));
        factory.createLaunch(p);
        p.expectedConfigVersion = v;
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        vm.prank(creatorA);
        (address t,) = factory.createLaunch(p);
        assertEq(LaunchToken(t).totalSupply(), 2e27);
    }
}

library LaunchHookMax {
    uint32 internal constant MAX_TOTAL_FEE_RATE = 99_000_000;
}
