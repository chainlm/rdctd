// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {LaunchBase} from "./LaunchBase.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchFactory} from "../../src/launchpad/LaunchFactory.sol";
import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {LaunchToken} from "../../src/launchpad/LaunchToken.sol";
import {LaunchValidation} from "../../src/launchpad/LaunchValidation.sol";
import {FeeMath} from "../../src/launchpad/FeeMath.sol";
import {HookMiner} from "../utils/HookMiner.sol";
import {RevertingReceiver} from "../mocks/Receivers.sol";

contract LaunchTest is LaunchBase {
    using PoolIdLibrary for PoolKey;

    /// @dev Mine a valid salt first so the revert under test is reached (suffix check precedes slot/recipient checks).
    function expectLaunchRevert(address launcher, LaunchFactoryCore.LaunchParams memory p, bytes memory revertData)
        internal
    {
        (p.creatorSalt,) = mineCreatorSalt(launcher, p);
        vm.prank(launcher);
        vm.expectRevert(revertData);
        factory.createLaunch(p);
    }

    // ============================================================
    //                        HAPPY PATH
    // ============================================================

    function test_createLaunch_eth_happyPath() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (bytes32 salt, address predicted) = mineCreatorSalt(creatorA, p);
        p.creatorSalt = salt;
        PoolKey memory key = poolKeyFor(predicted, NATIVE);
        PoolId poolId = key.toId();
        assertFalse(uint160(predicted) < uint160(NATIVE), "token must be currency1 against ETH");

        (int24 tickLower, int24 tickUpper, uint128 liquidity) = expectedSeed(false, startTickFor(NATIVE, false));

        vm.expectEmit(address(hook));
        emit LaunchHook.FeeSlotCreated(poolId, 0, creatorFeeA, creatorA, 10_000, true);
        vm.expectEmit(address(hook));
        emit LaunchHook.IntegratorAttributed(poolId, address(0));
        vm.expectEmit(address(hook));
        emit LaunchHook.PoolRegistered(poolId, creatorA, creatorFeeA);
        vm.expectEmit(true, false, false, false, address(hook));
        emit LaunchHook.Seeded(poolId, 0);
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.LaunchTaxConfigured(
            poolId, predicted, factory.configVersion(), basePolicy(), p.taxConfiguration, address(0), false
        );
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.Launched(predicted, poolId, creatorA, NATIVE, SUPPLY, TICK_SPACING);

        vm.prank(creatorA);
        (address token, PoolId returnedId) = factory.createLaunch(p);

        assertEq(token, predicted, "predicted token");
        assertEq(PoolId.unwrap(returnedId), PoolId.unwrap(poolId), "pool id");
        assertEq(uint160(token) & 0xffff, 0xdc7d, "suffix");

        // token: fixed supply, all minted to the hook, then seeded into the pool
        LaunchToken t = LaunchToken(token);
        assertEq(t.totalSupply(), SUPPLY);
        assertEq(t.supplyCap(), SUPPLY);
        assertEq(t.decimals(), 18);
        assertEq(t.factory(), address(factory));
        assertEq(t.dividend(), address(0));
        assertFalse(t.dividendsEnabled());
        assertEq(t.metadataAuthority(), address(0));
        assertEq(t.name(), "Test Token");
        assertEq(t.symbol(), "TEST");
        assertEq(t.contractURI(), "ipfs://test");
        uint256 seeded = t.balanceOf(address(poolManager));
        assertEq(t.balanceOf(address(hook)) + seeded, SUPPLY, "hook + pool == supply");
        assertLe(SUPPLY - seeded, 1e6, "seed dust only");

        // pool initialised at the registered price (token is currency1, so startTick itself)
        int24 expectedTick = startTickFor(NATIVE, false);
        assertEq(expectedTick, 198_600);
        assertEq(currentTick(key), expectedTick, "initial tick");
        assertEq(sqrtPrice(key), TickMath.getSqrtPriceAtTick(expectedTick), "initial sqrt price");
        assertEq(positionLiquidity(key, tickLower, tickUpper), liquidity, "seed liquidity");
        assertEq(balanceOf(NATIVE, address(poolManager)), 0, "no quote seeded");

        // creator rights
        LaunchFactoryCore.CreatorRights memory rights = creatorRightsOf(token);
        assertEq(rights.originalCreator, creatorA);
        assertEq(rights.currentCreator, creatorA);
        assertEq(rights.pendingCreator, address(0));
        assertEq(rights.creatorFeeRecipient, creatorFeeA);
        assertEq(PoolId.unwrap(rights.poolId), PoolId.unwrap(poolId));
        assertFalse(rights.metadataEditable);
        assertTrue(factory.isLaunchToken(token));
        assertEq(factory.currentCreatorOf(token), creatorA);
        assertTrue(factory.isLaunchSaltUsed(keccak256(abi.encode(creatorA, salt))));
        assertTrue(registry.isTokenRegistered(token));

        // hook config frozen
        LaunchHook.PoolConfig memory cfg = poolCfg(poolId);
        assertTrue(cfg.initialized);
        assertFalse(cfg.tokenIsCurrency0);
        assertEq(cfg.token, token);
        assertEq(cfg.quoteToken, NATIVE);
        assertEq(cfg.currentCreator, creatorA);
        assertEq(cfg.creatorFeeRecipient, creatorFeeA);
        assertEq(cfg.protocolFeeConfiguration.protocolFeeRecipient, protocolRecipient);
        assertEq(cfg.antiSnipeConfiguration.windowSeconds, ANTI_SNIPE_WINDOW);
        assertEq(cfg.launchTime, uint48(block.timestamp));
        assertFalse(cfg.antiSnipeEnabled);
        assertEq(cfg.dividend, address(0));
        assertEq(cfg.taxConfiguration.buyTaxRate, 5 * PCT);

        LaunchHook.FeeSlot[] memory slots = hook.poolFeeSlots(poolId);
        assertEq(slots.length, 1);
        assertEq(slots[0].recipient, creatorFeeA);
        assertEq(slots[0].admin, creatorA);
        assertEq(slots[0].weightBps, 10_000);
        assertTrue(slots[0].isCreator);
    }

    function test_createLaunch_erc20_tokenIsCurrency0() public {
        (address token,, PoolKey memory key) = launchDefault(creatorA, address(quote18));
        assertTrue(tokenIsCurrency0(key));
        assertEq(Currency.unwrap(key.currency0), token);
        int24 startTick = startTickFor(address(quote18), true);
        assertEq(startTick, ETH_START_TICK);
        // token as currency0 opens one spacing below the band so the band is entirely token-side
        assertEq(currentTick(key), startTick - TICK_SPACING);
        (int24 tickLower, int24 tickUpper, uint128 liquidity) = expectedSeed(true, startTick);
        assertEq(positionLiquidity(key, tickLower, tickUpper), liquidity);
        assertEq(quote18.balanceOf(address(poolManager)), 0);
        assertEq(IERC20(token).balanceOf(address(hook)) + IERC20(token).balanceOf(address(poolManager)), SUPPLY);
    }

    function test_createLaunch_erc20_tokenIsCurrency1_sixDecimals() public {
        (,, PoolKey memory key) = launchDefault(creatorA, address(quote6));
        assertFalse(tokenIsCurrency0(key));
        assertEq(currentTick(key), -USDC_START_TICK);
        (, uint8 dec,) = factory.quoteConfig(address(quote6));
        assertEq(dec, 6);
    }

    function test_createLaunch_explicitCreatorBecomesRightsHolder() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.creator = creatorB;
        (address token,,) = launch(creatorA, p);
        LaunchFactoryCore.CreatorRights memory rights = creatorRightsOf(token);
        assertEq(rights.originalCreator, creatorB);
        assertEq(rights.currentCreator, creatorB);
        // the salt is still scoped to the sender
        assertTrue(factory.isLaunchSaltUsed(keccak256(abi.encode(creatorA, p.creatorSalt))));
        assertFalse(factory.isLaunchSaltUsed(keccak256(abi.encode(creatorB, p.creatorSalt))));
        assertEq(poolCfg(rights.poolId).currentCreator, creatorB);
    }

    function test_createLaunch_metadataAndExtraKeys() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.metadataEditable = true;
        p.metadataKeys = new string[](2);
        p.metadataValues = new string[](2);
        p.metadataKeys[0] = "website";
        p.metadataValues[0] = "https://example.org";
        p.metadataKeys[1] = "x";
        p.metadataValues[1] = "@handle";
        (address token,,) = launch(creatorA, p);
        LaunchToken t = LaunchToken(token);
        assertEq(t.metadataAuthority(), address(factory));
        assertTrue(t.hasRole(t.METADATA_ROLE(), address(factory)));
        assertFalse(t.hasRole(t.DEFAULT_ADMIN_ROLE(), creatorA));
        assertEq(t.extraMetadata("website"), "https://example.org");
        assertEq(t.extraMetadata("x"), "@handle");
        assertTrue(creatorRightsOf(token).metadataEditable);

        vm.prank(creatorA);
        factory.updateTokenName(token, "Renamed");
        assertEq(t.name(), "Renamed");
        // direct edits bypassing the factory are rejected by the token itself
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(LaunchToken.MetadataUnauthorized.selector, creatorA));
        t.updateName("Direct");
    }

    function test_createLaunch_metadataNotEditable() public {
        (address token,,) = launchDefault(creatorA, NATIVE);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.MetadataNotEditable.selector);
        factory.updateTokenName(token, "Renamed");
    }

    // ============================================================
    //                        SALT / SUFFIX
    // ============================================================

    function test_salt_reuseBySameSenderRejected() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (address token,,) = launch(creatorA, p);
        assertTrue(token != address(0));
        bytes32 scoped = keccak256(abi.encode(creatorA, p.creatorSalt));
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(LaunchFactoryCore.LaunchSaltUsed.selector, scoped));
        factory.createLaunch(p);
    }

    function test_salt_isScopedToSender() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (address token,,) = launch(creatorA, p);
        assertTrue(token != address(0));
        // another sender with the same creatorSalt gets a different scoped salt and a different (unmined) address
        bytes32 initCodeHash = factory.launchTokenInitCodeHash(p);
        address predictedForB = HookMiner.computeAddress(
            address(tokenDeployer), keccak256(abi.encode(creatorB, p.creatorSalt)), initCodeHash
        );
        assertFalse(factory.isLaunchSaltUsed(keccak256(abi.encode(creatorB, p.creatorSalt))));
        vm.prank(creatorB);
        if (uint160(predictedForB) & 0xffff == 0xdc7d) {
            factory.createLaunch(p);
        } else {
            vm.expectRevert(abi.encodeWithSelector(LaunchFactory.InvalidTokenAddressSuffix.selector, predictedForB));
            factory.createLaunch(p);
        }
    }

    function test_suffix_enforced() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        bytes32 initCodeHash = factory.launchTokenInitCodeHash(p);
        // pick the first salt whose predicted address does NOT end in 0xdc7d
        uint256 i;
        address predicted;
        while (true) {
            predicted = HookMiner.computeAddress(
                address(tokenDeployer), keccak256(abi.encode(creatorA, bytes32(i))), initCodeHash
            );
            if (uint160(predicted) & 0xffff != 0xdc7d) break;
            ++i;
        }
        p.creatorSalt = bytes32(i);
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(LaunchFactory.InvalidTokenAddressSuffix.selector, predicted));
        factory.createLaunch(p);
        // the failed attempt reverted, so the salt is still free
        assertFalse(factory.isLaunchSaltUsed(keccak256(abi.encode(creatorA, bytes32(i)))));
    }

    function test_initCodeHash_matchesDeployer() public view {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        LaunchToken.GenesisParams memory g;
        g.factory = address(factory);
        g.dividendsEnabled = false;
        g.tokenName = p.tokenName;
        g.tokenSymbol = p.tokenSymbol;
        g.tokenContractURI = p.tokenContractURI;
        g.metadataAuthority = address(0);
        g.initialRecipient = address(hook);
        g.initialSupply = SUPPLY;
        g.metadataKeys = p.metadataKeys;
        g.metadataValues = p.metadataValues;
        assertEq(factory.launchTokenInitCodeHash(p), tokenDeployer.tokenInitCodeHash(g));
        // tax rates do not influence the init code hash (only dividendsEnabled does)
        p.taxConfiguration.buyTaxRate = 7 * PCT;
        assertEq(factory.launchTokenInitCodeHash(p), tokenDeployer.tokenInitCodeHash(g));
        p.taxConfiguration =
            taxConfig(5 * PCT, 5 * PCT, uint32(SCALE) / 2, 0, uint32(SCALE) / 2, 0, MIN_DIVIDEND_HOLDING);
        assertTrue(factory.launchTokenInitCodeHash(p) != tokenDeployer.tokenInitCodeHash(g));
    }

    // ============================================================
    //                        CONFIG GUARDS
    // ============================================================

    function test_revert_staleConfigVersion() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        uint64 current = factory.configVersion();
        p.expectedConfigVersion = current - 1;
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(LaunchFactoryCore.StaleConfig.selector, current - 1, current));
        factory.createLaunch(p);
        // any governance change invalidates a quoted launch
        p.expectedConfigVersion = current;
        factory.setNativeLaunchFee(1 wei);
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(LaunchFactoryCore.StaleConfig.selector, current, current + 1));
        factory.createLaunch{value: 1 wei}(p);
    }

    function test_revert_deadlinePassed() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        p.deadline = uint64(block.timestamp - 1);
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(LaunchFactoryCore.LaunchExpired.selector, p.deadline));
        factory.createLaunch(p);
        // deadline == now is still valid
        p.deadline = uint64(block.timestamp);
        vm.prank(creatorA);
        factory.createLaunch(p);
    }

    function test_revert_emptyNameOrSymbol() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.tokenName = "";
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.EmptyTokenNameOrSymbol.selector);
        factory.createLaunch(p);
        p = defaultParams(NATIVE);
        p.tokenSymbol = "";
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.EmptyTokenNameOrSymbol.selector);
        factory.createLaunch(p);
    }

    function test_revert_metadataKeysMismatchOrEmpty() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.metadataKeys = new string[](1);
        p.metadataKeys[0] = "k";
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.createLaunch(p);
        p.metadataValues = new string[](1);
        p.metadataKeys[0] = "";
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.createLaunch(p);
    }

    function test_revert_launchCreationDisabled() public {
        factory.setLaunchCreationEnabled(false);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactory.LaunchCreationDisabled.selector);
        factory.createLaunch(p);
        factory.setLaunchCreationEnabled(true);
        p.expectedConfigVersion = factory.configVersion();
        vm.prank(creatorA);
        factory.createLaunch(p);
    }

    function test_revert_unregisteredQuote() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(address(weth));
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.QuoteNotRegistered.selector);
        factory.createLaunch(p);
        factory.unregisterQuote(address(quote6));
        p = defaultParams(address(quote6));
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.QuoteNotRegistered.selector);
        factory.createLaunch(p);
    }

    function test_revert_misalignedStartTickAfterSpacingChange() public {
        // 198600 % 7 != 0: the ETH quote's frozen start tick is no longer aligned to the new spacing
        factory.setTickSpacing(7);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactory.MisalignedStartTick.selector);
        factory.createLaunch(p);
        // re-registering the quote on an aligned tick restores launches
        factory.unregisterQuote(NATIVE);
        factory.registerQuote(NATIVE, -198_604); // 198604 = 7 * 28372
        p.expectedConfigVersion = factory.configVersion();
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        vm.prank(creatorA);
        (, PoolId poolId) = factory.createLaunch(p);
        assertTrue(poolCfg(poolId).initialized);
    }

    function test_revert_registerQuoteMisaligned() public {
        vm.expectRevert(LaunchFactory.MisalignedStartTick.selector);
        factory.registerQuote(address(weth), -198_601);
    }

    // ============================================================
    //                        TAX CONFIG GUARDS
    // ============================================================

    function test_revert_taxOutOfBounds() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.taxConfiguration.buyTaxRate = MIN_TAX - 1;
        vm.prank(creatorA);
        vm.expectRevert(FeeMath.InvalidTaxConfiguration.selector);
        factory.createLaunch(p);
        p.taxConfiguration.buyTaxRate = MAX_TAX + 1;
        vm.prank(creatorA);
        vm.expectRevert(FeeMath.InvalidTaxConfiguration.selector);
        factory.createLaunch(p);
        p.taxConfiguration.buyTaxRate = 5 * PCT;
        p.taxConfiguration.sellTaxRate = MAX_TAX + 1;
        vm.prank(creatorA);
        vm.expectRevert(FeeMath.InvalidTaxConfiguration.selector);
        factory.createLaunch(p);
    }

    function test_revert_sharesMustSumToScale() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.taxConfiguration.creatorAllocationShare = uint32(SCALE) - 1;
        vm.prank(creatorA);
        vm.expectRevert(FeeMath.InvalidTaxConfiguration.selector);
        factory.createLaunch(p);
        p.taxConfiguration.creatorAllocationShare = uint32(SCALE) / 2;
        p.taxConfiguration.burnAllocationShare = uint32(SCALE) / 2 + 1;
        vm.prank(creatorA);
        vm.expectRevert(FeeMath.InvalidTaxConfiguration.selector);
        factory.createLaunch(p);
    }

    function test_revert_minimumDividendHolding() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.taxConfiguration =
            taxConfig(5 * PCT, 5 * PCT, uint32(SCALE) / 2, 0, uint32(SCALE) / 2, 0, MIN_DIVIDEND_HOLDING - 1);
        vm.prank(creatorA);
        vm.expectRevert(FeeMath.InvalidMinimumDividendHoldingRequirement.selector);
        factory.createLaunch(p);
        p.taxConfiguration.minimumDividendHolding = SUPPLY + 1;
        vm.prank(creatorA);
        vm.expectRevert(FeeMath.InvalidMinimumDividendHoldingRequirement.selector);
        factory.createLaunch(p);
        // no dividends => holding must be zero
        p.taxConfiguration = taxConfig(5 * PCT, 5 * PCT, uint32(SCALE), 0, 0, 0, 1);
        vm.prank(creatorA);
        vm.expectRevert(FeeMath.InvalidTaxConfiguration.selector);
        factory.createLaunch(p);
    }

    function test_revert_integratorShareWithoutRecipient() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.taxConfiguration = taxConfig(5 * PCT, 5 * PCT, uint32(SCALE) / 2, 0, 0, uint32(SCALE) / 2, 0);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.createLaunch(p);
        p.integratorFeeRecipient = integratorEOA;
        (address token, PoolId poolId,) = launch(creatorA, p);
        assertTrue(token != address(0));
        assertEq(poolCfg(poolId).integratorFeeRecipient, integratorEOA);
    }

    function test_revert_antiSnipeUnavailableWhenWindowZero() public {
        factory.setAntiSnipeConfiguration(FeeMath.AntiSnipeConfiguration(ANTI_SNIPE_START, 0));
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.antiSnipeEnabled = true;
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.AntiSnipeUnavailable.selector);
        factory.createLaunch(p);
    }

    // ============================================================
    //                        FEE SLOTS
    // ============================================================

    function _slots(uint256 n) internal returns (LaunchHook.FeeSlotInput[] memory slots) {
        slots = new LaunchHook.FeeSlotInput[](n);
        uint16 total;
        for (uint256 i; i < n; ++i) {
            uint16 w = i + 1 == n ? 10_000 - total : uint16(10_000 / n);
            total += w;
            slots[i] = LaunchHook.FeeSlotInput({
                recipient: makeAddr(string.concat("slotRecipient", vm.toString(i))),
                admin: makeAddr(string.concat("slotAdmin", vm.toString(i))),
                relativeWeightBps: w,
                isCreator: false
            });
        }
    }

    function test_feeSlots_sevenSlotsStored() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.feeSlots = _slots(7);
        p.feeSlots[3].recipient = creatorFeeA;
        p.feeSlots[3].admin = creatorA;
        p.feeSlots[3].isCreator = true;
        (, PoolId poolId,) = launch(creatorA, p);
        LaunchHook.FeeSlot[] memory slots = hook.poolFeeSlots(poolId);
        assertEq(slots.length, 7);
        uint256 total;
        for (uint256 i; i < 7; ++i) {
            assertEq(slots[i].recipient, p.feeSlots[i].recipient);
            assertEq(slots[i].admin, p.feeSlots[i].admin);
            assertEq(slots[i].weightBps, p.feeSlots[i].relativeWeightBps);
            assertEq(slots[i].isCreator, i == 3);
            total += slots[i].weightBps;
        }
        assertEq(total, 10_000);
    }

    function test_feeSlots_eightSlotsRejected() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.feeSlots = _slots(8);
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchHook.InvalidFeeSlots.selector));
    }

    function test_feeSlots_weightsMustSumToBps() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.feeSlots = _slots(2);
        p.feeSlots[1].relativeWeightBps -= 1;
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchHook.InvalidFeeSlots.selector));
        p.feeSlots[1].relativeWeightBps += 2;
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchHook.InvalidFeeSlots.selector));
    }

    function test_feeSlots_zeroWeightRejected() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.feeSlots = _slots(2);
        p.feeSlots[0].relativeWeightBps = 0;
        p.feeSlots[1].relativeWeightBps = 10_000;
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchHook.InvalidFeeSlots.selector));
    }

    function test_feeSlots_atMostOneCreatorSlot() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.feeSlots = _slots(2);
        for (uint256 i; i < 2; ++i) {
            p.feeSlots[i].recipient = creatorFeeA;
            p.feeSlots[i].admin = creatorA;
            p.feeSlots[i].isCreator = true;
        }
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchHook.InvalidFeeSlots.selector));
    }

    function test_feeSlots_creatorSlotMustMatchRecipientAndCreator() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.feeSlots = _slots(1);
        p.feeSlots[0].isCreator = true; // recipient != creatorFeeRecipient
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchHook.InvalidFeeSlots.selector));
        p.feeSlots[0].recipient = creatorFeeA; // admin != creator
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchHook.InvalidFeeSlots.selector));
        p.feeSlots[0].admin = creatorA;
        (, PoolId poolId,) = launch(creatorA, p);
        assertTrue(hook.poolFeeSlots(poolId)[0].isCreator);
    }

    function test_feeSlots_noCreatorSlotMeansCreatorChangesDoNotTouchSlots() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.feeSlots = _slots(2);
        (address token, PoolId poolId,) = launch(creatorA, p);
        vm.prank(creatorA);
        factory.setCreatorFeeRecipient(token, creatorB);
        LaunchHook.FeeSlot[] memory slots = hook.poolFeeSlots(poolId);
        assertEq(slots[0].recipient, p.feeSlots[0].recipient);
        assertEq(slots[1].recipient, p.feeSlots[1].recipient);
        assertEq(poolCfg(poolId).creatorFeeRecipient, creatorB);
    }

    function test_feeSlots_protocolAddressesDenied() public {
        address[8] memory denied = [
            address(hook),
            address(factory),
            address(escrow),
            address(poolManager),
            address(tokenDeployer),
            address(dividendDeployer),
            address(dividendImpl),
            address(claimHelper)
        ];
        for (uint256 i; i < denied.length; ++i) {
            LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
            p.feeSlots = _slots(1);
            p.feeSlots[0].recipient = denied[i];
            expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchValidation.InvalidConfig.selector));
            p.feeSlots[0].recipient = makeAddr("ok");
            p.feeSlots[0].admin = denied[i];
            expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchValidation.InvalidConfig.selector));
        }
        // the announcement registry and validation contract too
        LaunchFactoryCore.LaunchParams memory q = defaultParams(NATIVE);
        q.feeSlots = _slots(1);
        q.feeSlots[0].recipient = address(registry);
        expectLaunchRevert(creatorA, q, abi.encodeWithSelector(LaunchValidation.InvalidConfig.selector));
        q.feeSlots[0].recipient = address(validation);
        expectLaunchRevert(creatorA, q, abi.encodeWithSelector(LaunchValidation.InvalidConfig.selector));
    }

    function test_feeSlots_launchedTokenAndSelfTokenDenied() public {
        (address first,,) = launchDefault(creatorA, NATIVE);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.feeSlots = _slots(1);
        p.feeSlots[0].recipient = first;
        expectLaunchRevert(creatorB, p, abi.encodeWithSelector(LaunchValidation.InvalidConfig.selector));
        // the token being launched cannot be its own fee recipient (slot recipients do not change the init code)
        (bytes32 salt, address predicted) = mineCreatorSalt(creatorB, p);
        p.creatorSalt = salt;
        p.feeSlots[0].recipient = predicted;
        vm.prank(creatorB);
        vm.expectRevert(LaunchHook.InvalidFeeConfig.selector);
        factory.createLaunch(p);
    }

    function test_creatorFeeRecipient_denyList() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.creatorFeeRecipient = address(hook);
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchValidation.InvalidConfig.selector));
        p.creatorFeeRecipient = address(0);
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchValidation.InvalidConfig.selector));
        // predicted token
        p.creatorFeeRecipient = creatorFeeA;
        (bytes32 salt, address predicted) = mineCreatorSalt(creatorA, p);
        p.creatorSalt = salt;
        p.creatorFeeRecipient = predicted;
        vm.prank(creatorA);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.createLaunch(p);
        // predicted dividend
        p.taxConfiguration =
            taxConfig(5 * PCT, 5 * PCT, uint32(SCALE) / 2, 0, uint32(SCALE) / 2, 0, MIN_DIVIDEND_HOLDING);
        p.creatorFeeRecipient = creatorFeeA;
        (salt,) = mineCreatorSalt(creatorA, p);
        p.creatorSalt = salt;
        p.creatorFeeRecipient = dividendDeployer.predictDividendAddress(keccak256(abi.encode(creatorA, salt)));
        vm.prank(creatorA);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.createLaunch(p);
        // integrator recipient goes through the same list
        p.creatorFeeRecipient = creatorFeeA;
        p.taxConfiguration = taxConfig(5 * PCT, 5 * PCT, uint32(SCALE) / 2, 0, 0, uint32(SCALE) / 2, 0);
        p.integratorFeeRecipient = address(escrow);
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchValidation.InvalidConfig.selector));
    }

    function test_creator_denyList() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.creator = address(hook);
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchFactoryCore.InvalidConfig.selector));
        p.creator = address(poolManager);
        expectLaunchRevert(creatorA, p, abi.encodeWithSelector(LaunchFactoryCore.InvalidConfig.selector));
    }

    // ============================================================
    //                        NATIVE LAUNCH FEE
    // ============================================================

    function test_nativeLaunchFee_paidAndForwarded() public {
        factory.setNativeLaunchFee(0.05 ether);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        uint256 before = protocolRecipient.balance;

        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.InvalidNativeLaunchFeePayment.selector);
        factory.createLaunch(p);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.InvalidNativeLaunchFeePayment.selector);
        factory.createLaunch{value: 0.05 ether + 1}(p);

        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.NativeLaunchFeePaid(creatorA, protocolRecipient, 0.05 ether);
        vm.prank(creatorA);
        factory.createLaunch{value: 0.05 ether}(p);
        assertEq(protocolRecipient.balance - before, 0.05 ether);
        assertEq(address(factory).balance, 0);
    }

    function test_nativeLaunchFee_transferFailureReverts() public {
        RevertingReceiver sink = new RevertingReceiver();
        FeeMath.ProtocolFeeConfiguration memory cfg =
            FeeMath.ProtocolFeeConfiguration(PROTOCOL_SHARE, PROTOCOL_MIN, PROTOCOL_MAX, address(sink));
        factory.setProtocolFeeConfiguration(cfg);
        factory.setNativeLaunchFee(1 ether);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.NativeLaunchFeeTransferFailed.selector);
        factory.createLaunch{value: 1 ether}(p);
    }

    // ============================================================
    //                        DIRECT HOOK / POOL ACCESS
    // ============================================================

    function test_hook_registerPoolOnlyFactory() public {
        (,, PoolKey memory key) = launchDefault(creatorA, NATIVE);
        LaunchHook.PoolRegistration memory reg;
        vm.prank(stranger);
        vm.expectRevert(LaunchHook.NotFactory.selector);
        hook.registerPool(key, reg);
    }

    function test_pool_initializeWithHookOnlyFactory() public {
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(NATIVE),
            currency1: Currency.wrap(address(quote18)),
            fee: 0,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(address(hook))
        });
        vm.prank(stranger);
        vm.expectRevert(hookRevert(IHooks.beforeInitialize.selector, LaunchHook.NotFactory.selector));
        poolManager.initialize(key, TickMath.getSqrtPriceAtTick(0));
    }

    function test_views_unknownToken() public {
        vm.expectRevert(LaunchFactoryCore.UnknownLaunchToken.selector);
        factory.creatorRights(address(0xBEEF));
        vm.expectRevert(LaunchFactoryCore.UnknownLaunchToken.selector);
        factory.currentCreatorOf(address(0xBEEF));
        assertFalse(factory.isLaunchToken(address(0xBEEF)));
    }

    function test_multipleLaunchesSameCreatorDistinctTokens() public {
        (address a,,) = launchDefault(creatorA, NATIVE);
        (address b,,) = launchDefault(creatorA, NATIVE);
        (address c,,) = launchDefault(creatorA, address(quote6));
        assertTrue(a != b && b != c && a != c);
        assertEq(uint160(b) & 0xffff, 0xdc7d);
        assertEq(uint160(c) & 0xffff, 0xdc7d);
    }
}
