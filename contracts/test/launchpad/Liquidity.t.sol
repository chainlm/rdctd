// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {LaunchBase} from "./LaunchBase.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LiquidityAmounts} from "v4-periphery/libraries/LiquidityAmounts.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {BaseHook} from "../../src/launchpad/BaseHook.sol";
import {LaunchValidation} from "../../src/launchpad/LaunchValidation.sol";

contract LiquidityTest is LaunchBase {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    address internal token;
    PoolId internal poolId;
    PoolKey internal key;
    uint256 internal hookDust;

    function setUp() public override {
        super.setUp();
        (token, poolId, key) = launchDefault(creatorA, NATIVE);
        hookDust = IERC20(token).balanceOf(address(hook));
    }

    function _poolLiquidity(PoolKey memory k) internal view returns (uint128) {
        return IPoolManager(address(poolManager)).getLiquidity(k.toId());
    }

    // ============================================================
    //                        LOCKED
    // ============================================================

    function test_thirdPartyAddLiquidityBlocked() public {
        (int24 lower, int24 upper,) = expectedSeed(false, startTickFor(NATIVE, false));
        ModifyLiquidityParams memory params = ModifyLiquidityParams(lower, upper, 1e18, bytes32(0));
        vm.deal(address(attacker), 10 ether);
        vm.expectRevert(hookRevert(IHooks.beforeAddLiquidity.selector, LaunchHook.LiquidityLocked.selector));
        attacker.modify(key, params);
        // any range, any salt
        params = ModifyLiquidityParams(-200, 200, 1e18, keccak256("x"));
        vm.expectRevert(hookRevert(IHooks.beforeAddLiquidity.selector, LaunchHook.LiquidityLocked.selector));
        attacker.modify(key, params);
    }

    function test_thirdPartyRemoveLiquidityBlocked() public {
        (int24 lower, int24 upper, uint128 liquidity) = expectedSeed(false, startTickFor(NATIVE, false));
        ModifyLiquidityParams memory params =
            ModifyLiquidityParams(lower, upper, -int256(uint256(liquidity)), bytes32(0));
        vm.expectRevert(hookRevert(IHooks.beforeRemoveLiquidity.selector, LaunchHook.LiquidityLocked.selector));
        attacker.modify(key, params);
        params.liquidityDelta = -1;
        vm.expectRevert(hookRevert(IHooks.beforeRemoveLiquidity.selector, LaunchHook.LiquidityLocked.selector));
        attacker.modify(key, params);
    }

    function test_hookLiquidityEntrypointsGated() public {
        LaunchHook.SeedPosition[] memory positions = new LaunchHook.SeedPosition[](0);
        vm.prank(stranger);
        vm.expectRevert(LaunchHook.NotFactory.selector);
        hook.seedLiquidity(key, positions, false);
        vm.prank(stranger);
        vm.expectRevert(BaseHook.NotPoolManager.selector);
        hook.unlockCallback(abi.encode(key, positions, false));
        // the owner of the factory cannot seed either; only the factory, only during a launch
        vm.expectRevert(LaunchHook.NotFactory.selector);
        hook.seedLiquidity(key, positions, false);
        // hook callbacks are PoolManager-only
        vm.prank(stranger);
        vm.expectRevert(BaseHook.NotPoolManager.selector);
        hook.beforeRemoveLiquidity(stranger, key, ModifyLiquidityParams(0, 1, -1, bytes32(0)), "");
    }

    function test_positionOwnedByHookOnly() public view {
        (int24 lower, int24 upper, uint128 liquidity) = expectedSeed(false, startTickFor(NATIVE, false));
        assertEq(positionLiquidity(key, lower, upper), liquidity, "hook position");
        (uint128 other,,) =
            IPoolManager(address(poolManager)).getPositionInfo(poolId, address(attacker), lower, upper, 0);
        assertEq(other, 0);
        (uint128 factoryPos,,) =
            IPoolManager(address(poolManager)).getPositionInfo(poolId, address(factory), lower, upper, 0);
        assertEq(factoryPos, 0);
    }

    // ============================================================
    //                        SEED MATH
    // ============================================================

    function test_seedIsTokenOnly_andMatchesBandMath() public view {
        (int24 lower, int24 upper, uint128 liquidity) = expectedSeed(false, startTickFor(NATIVE, false));
        uint256 seeded = IERC20(token).balanceOf(address(poolManager));
        assertEq(IERC20(token).balanceOf(address(hook)), SUPPLY - seeded, "hook keeps the dust");
        assertEq(address(poolManager).balance, 0, "no quote");
        // the amount the pool holds for that liquidity across the band is the full supply, up to rounding
        uint256 amount1 = SqrtPriceMath.getAmount1Delta(
            TickMath.getSqrtPriceAtTick(lower), TickMath.getSqrtPriceAtTick(upper), liquidity, true
        );
        assertLe(amount1, SUPPLY);
        assertEq(seeded, amount1, "seeded == band amount (pool rounds up)");
        // the price sits at the upper edge: the band is 100% token, not yet in range
        assertEq(currentTick(key), upper);
        assertEq(_poolLiquidity(key), 0, "out of range until the first buy");
    }

    function test_seed_erc20TokenIsCurrency0() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, address(quote18));
        (int24 lower, int24 upper, uint128 liquidity) = expectedSeed(true, startTickFor(address(quote18), true));
        assertEq(positionLiquidity(k, lower, upper), liquidity);
        uint256 seeded = IERC20(t).balanceOf(address(poolManager));
        uint256 amount0 = SqrtPriceMath.getAmount0Delta(
            TickMath.getSqrtPriceAtTick(lower), TickMath.getSqrtPriceAtTick(upper), liquidity, true
        );
        assertEq(seeded, amount0);
        assertEq(IERC20(t).balanceOf(address(hook)), SUPPLY - seeded);
        assertEq(quote18.balanceOf(address(poolManager)), 0);
        assertEq(currentTick(k), lower - TICK_SPACING);
        assertEq(_poolLiquidity(k), 0);
        fundQuote(trader1, address(quote18), 1 ether);
        buyExactIn(k, trader1, 1 ether);
        assertEq(_poolLiquidity(k), liquidity, "in range after the first buy");
    }

    function test_liquidityNeverDecreases_acrossTrading() public {
        (int24 lower, int24 upper, uint128 liquidity) = expectedSeed(false, startTickFor(NATIVE, false));
        for (uint256 i; i < 5; ++i) {
            buyExactIn(key, trader1, 1 ether);
            approveToken(trader1, token);
            sellExactIn(key, trader1, IERC20(token).balanceOf(trader1) / 3);
            buyExactOut(key, trader2, 1e21);
            assertEq(positionLiquidity(key, lower, upper), liquidity, "position liquidity constant");
            assertEq(_poolLiquidity(key), liquidity, "active liquidity");
        }
        // the hook never spends its leftover tokens
        assertEq(IERC20(token).balanceOf(address(hook)), hookDust);
    }

    function test_multiBandTemplate_seedsEveryBand() public {
        LaunchFactoryCore.Band[] memory bands = new LaunchFactoryCore.Band[](3);
        bands[0] = LaunchFactoryCore.Band(0, 2000, 3000);
        bands[1] = LaunchFactoryCore.Band(2000, 10_000, 3000);
        bands[2] = LaunchFactoryCore.Band(10_000, TAIL, 4000);
        factory.setBandTemplate(bands);

        // token = currency1 (ETH quote): offsets go downward from the start tick
        (address t1, PoolId id1, PoolKey memory k1) = launchDefault(creatorB, NATIVE);
        int24 start = startTickFor(NATIVE, false);
        int24 minUsable = (TickMath.MIN_TICK / TICK_SPACING) * TICK_SPACING;
        uint256 seededTotal;
        for (uint256 i; i < 3; ++i) {
            int24 upper = start - bands[i].lowerOffset;
            int24 lower = bands[i].upperOffset == TAIL ? minUsable : start - bands[i].upperOffset;
            uint128 expected = LiquidityAmounts.getLiquidityForAmount1(
                TickMath.getSqrtPriceAtTick(lower),
                TickMath.getSqrtPriceAtTick(upper),
                SUPPLY * bands[i].supplyShareBps / 10_000
            );
            assertEq(positionLiquidity(k1, lower, upper), expected, "band liquidity");
            seededTotal += SqrtPriceMath.getAmount1Delta(
                TickMath.getSqrtPriceAtTick(lower), TickMath.getSqrtPriceAtTick(upper), expected, true
            );
        }
        uint256 inPool = IERC20(t1).balanceOf(address(poolManager));
        assertEq(inPool, seededTotal);
        assertEq(IERC20(t1).balanceOf(address(hook)), SUPPLY - inPool);
        assertTrue(poolCfg(id1).initialized);

        // token = currency0 (quote18): offsets go upward
        (address t0,, PoolKey memory k0) = launchDefault(creatorB, address(quote18));
        int24 start0 = startTickFor(address(quote18), true);
        int24 maxUsable = (TickMath.MAX_TICK / TICK_SPACING) * TICK_SPACING;
        for (uint256 i; i < 3; ++i) {
            int24 lower = start0 + bands[i].lowerOffset;
            int24 upper = bands[i].upperOffset == TAIL ? maxUsable : start0 + bands[i].upperOffset;
            uint128 expected = LiquidityAmounts.getLiquidityForAmount0(
                TickMath.getSqrtPriceAtTick(lower),
                TickMath.getSqrtPriceAtTick(upper),
                SUPPLY * bands[i].supplyShareBps / 10_000
            );
            assertEq(positionLiquidity(k0, lower, upper), expected);
        }
        assertEq(quote18.balanceOf(address(poolManager)), 0);
        assertGt(IERC20(t0).balanceOf(address(poolManager)), SUPPLY * 999 / 1000);
        // trading crosses the band boundaries without touching any position
        buyExactIn(k1, trader1, 50 ether);
        assertLt(currentTick(k1), start - 2000, "crossed out of the first band");
        for (uint256 i; i < 3; ++i) {
            int24 upper = start - bands[i].lowerOffset;
            int24 lower = bands[i].upperOffset == TAIL ? minUsable : start - bands[i].upperOffset;
            assertGt(positionLiquidity(k1, lower, upper), 0);
        }
    }

    function testFuzz_resolveSeedPositions_matchesLiquidityAmounts(int24 startRaw, bool tokenIs0, uint16 shareA)
        public
        view
    {
        int24 start = int24(bound(int256(startRaw), -400_000, 400_000));
        start = (start / TICK_SPACING) * TICK_SPACING;
        shareA = uint16(bound(shareA, 1, 9999));
        LaunchFactoryCore.Band[] memory bands = new LaunchFactoryCore.Band[](2);
        bands[0] = LaunchFactoryCore.Band(0, 4000, shareA);
        bands[1] = LaunchFactoryCore.Band(4000, TAIL, 10_000 - shareA);
        LaunchHook.SeedPosition[] memory positions =
            validation.resolveSeedPositions(bands, start, TICK_SPACING, tokenIs0, SUPPLY);
        assertEq(positions.length, 2);
        int24 maxUsable = (TickMath.MAX_TICK / TICK_SPACING) * TICK_SPACING;
        int24 minUsable = (TickMath.MIN_TICK / TICK_SPACING) * TICK_SPACING;
        for (uint256 i; i < 2; ++i) {
            int24 lower;
            int24 upper;
            if (tokenIs0) {
                lower = start + bands[i].lowerOffset;
                upper = bands[i].upperOffset == TAIL ? maxUsable : start + bands[i].upperOffset;
            } else {
                upper = start - bands[i].lowerOffset;
                lower = bands[i].upperOffset == TAIL ? minUsable : start - bands[i].upperOffset;
            }
            assertEq(positions[i].tickLower, lower);
            assertEq(positions[i].tickUpper, upper);
            uint256 amount = SUPPLY * bands[i].supplyShareBps / 10_000;
            uint128 expected = tokenIs0
                ? LiquidityAmounts.getLiquidityForAmount0(
                    TickMath.getSqrtPriceAtTick(lower), TickMath.getSqrtPriceAtTick(upper), amount
                )
                : LiquidityAmounts.getLiquidityForAmount1(
                    TickMath.getSqrtPriceAtTick(lower), TickMath.getSqrtPriceAtTick(upper), amount
                );
            assertEq(positions[i].liquidity, expected);
            assertGt(positions[i].liquidity, 0);
        }
    }

    function test_resolveSeedPositions_rejectsMisalignedAndInverted() public {
        LaunchFactoryCore.Band[] memory bands = new LaunchFactoryCore.Band[](1);
        bands[0] = LaunchFactoryCore.Band(0, 2001, 10_000);
        vm.expectRevert(LaunchValidation.MisalignedOffset.selector);
        validation.resolveSeedPositions(bands, 0, TICK_SPACING, true, SUPPLY);
        bands[0] = LaunchFactoryCore.Band(200, 2000, 10_000);
        vm.expectRevert(LaunchValidation.MisalignedOffset.selector);
        validation.resolveSeedPositions(bands, 0, 300, true, SUPPLY);
        // a start tick so high that the TAIL band collapses
        bands[0] = LaunchFactoryCore.Band(0, TAIL, 10_000);
        int24 maxUsable = (TickMath.MAX_TICK / TICK_SPACING) * TICK_SPACING;
        vm.expectRevert(LaunchValidation.OutOfBounds.selector);
        validation.resolveSeedPositions(bands, maxUsable, TICK_SPACING, true, SUPPLY);
    }

    /// @dev Donations are not gated by this hook (no donate permissions). They accrue to the hook's position, which
    ///      never collects, so a donation is simply lost to the pool; documented here, not a fund risk.
    function test_donateNotGated_isHarmless() public {
        buyExactIn(key, trader1, 1 ether); // bring the band in range so donate has liquidity to credit
        (int24 lower, int24 upper, uint128 liquidity) = expectedSeed(false, startTickFor(NATIVE, false));
        uint256 hookBefore = IERC20(token).balanceOf(address(hook));
        vm.deal(address(attacker), 1 ether);
        attacker.donate{value: 0.1 ether}(key, 0.1 ether, 0);
        assertEq(positionLiquidity(key, lower, upper), liquidity);
        assertEq(IERC20(token).balanceOf(address(hook)), hookBefore);
        assertEq(address(hook).balance, 0);
    }
}
