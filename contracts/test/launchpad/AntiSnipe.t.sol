// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {LaunchBase} from "./LaunchBase.sol";
import {Vm} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {LaunchBuyAdapterBase} from "../../src/launchpad/LaunchBuyAdapterBase.sol";
import {FeeMath} from "../../src/launchpad/FeeMath.sol";
import {ILaunchBuyAdapter} from "../../src/launchpad/interfaces/ILaunchBuyAdapter.sol";
import {TestSwapper} from "../utils/TestSwapper.sol";
import {MockLaunchBuyAdapter} from "../mocks/MockLaunchBuyAdapter.sol";

contract AntiSnipeTest is LaunchBase {
    using PoolIdLibrary for PoolKey;

    bytes32 internal constant ANTI_SNIPE_TOPIC = keccak256("AntiSnipeFeeCredited(bytes32,address,address,uint256)");

    address internal token;
    PoolId internal poolId;
    PoolKey internal key;
    uint256 internal launchTime;
    uint32 internal constant TAX = 5 * PCT;

    function setUp() public override {
        super.setUp();
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.antiSnipeEnabled = true;
        (token, poolId, key) = launch(creatorA, p);
        launchTime = block.timestamp;
        assertTrue(poolCfg(poolId).antiSnipeEnabled);
    }

    /// @dev Surcharge (PERCENTAGE_SCALE units) at `dt` seconds after launch: linear decay from 99% total to the tax.
    function expectedSurcharge(uint256 dt) internal pure returns (uint256) {
        if (dt >= ANTI_SNIPE_WINDOW) return 0;
        return Math.mulDiv(ANTI_SNIPE_START - TAX, ANTI_SNIPE_WINDOW - dt, ANTI_SNIPE_WINDOW);
    }

    // ============================================================
    //                        DECAY
    // ============================================================

    function test_surcharge_decaySamples() public {
        uint256[6] memory samples = [uint256(0), 5, 10, 19, 20, 21];
        for (uint256 i; i < samples.length; ++i) {
            uint256 dt = samples[i];
            vm.warp(launchTime + dt);
            uint256 s = expectedSurcharge(dt);
            (FeeMath.Rates memory r, bool restricted) = hook.effectiveFeeRates(poolId, true);
            assertEq(r.surchargeRate, s * 1e16, "surcharge rate");
            assertEq(r.quoteRate, uint256(TAX) * 1e16 + s * 1e16, "total quote rate");
            assertEq(restricted, dt < ANTI_SNIPE_WINDOW, "exact-out restriction");

            address buyer = makeAddr(string.concat("buyer", vm.toString(dt)));
            vm.deal(buyer, 10 ether);
            uint256 amountIn = 1 ether;
            uint256 protocolBefore = escrow.owed(protocolRecipient, NATIVE);
            uint256 creatorBefore = escrow.owed(creatorFeeA, NATIVE);
            uint256 claimsBefore = claimsOf(NATIVE, address(escrow));

            (BalanceDelta delta,,) = swapAndCapture(key, buyer, true, -int256(amountIn), "");

            // inclusive fee on the gross input at (tax + surcharge)
            uint256 quoteFee = amountIn * (TAX + s) / SCALE;
            assertEq(claimsOf(NATIVE, address(escrow)) - claimsBefore, quoteFee, "fee taken");
            (int256 tokenDelta, int256 quoteDelta) = split(key, delta);
            assertEq(quoteDelta, -int256(amountIn));
            assertGt(tokenDelta, 0);

            // surcharge entirely to the protocol recipient, protocol share unchanged by the surcharge
            uint256 surchargeAmount = Math.mulDiv(quoteFee, r.surchargeRate, r.quoteRate);
            uint256 protocolAmount = Math.mulDiv(quoteFee, r.protocolRate, r.quoteRate);
            assertEq(protocolAmount, amountIn * 5e21 / RATE_SCALE, "protocol = 0.5% of volume, no matter the surcharge");
            assertEq(escrow.owed(protocolRecipient, NATIVE) - protocolBefore, protocolAmount + surchargeAmount);
            assertEq(escrow.owed(creatorFeeA, NATIVE) - creatorBefore, quoteFee - protocolAmount - surchargeAmount);
            assertEq(countLogs(address(hook), ANTI_SNIPE_TOPIC), s == 0 ? 0 : 1, "AntiSnipeFeeCredited count");
            if (dt == 0) assertEq(quoteFee, 0.99 ether, "99% at launch");
            if (dt == 10) assertEq(quoteFee, 0.52 ether, "5% + 47% half-way");
            if (dt >= 20) assertEq(quoteFee, 0.05 ether, "normal tax after the window");
        }
    }

    function testFuzz_surcharge_monotoneDecay(uint32 dt) public {
        dt = uint32(bound(dt, 0, 40));
        vm.warp(launchTime + dt);
        (FeeMath.Rates memory r,) = hook.effectiveFeeRates(poolId, true);
        assertEq(r.surchargeRate, expectedSurcharge(dt) * 1e16);
        if (dt < ANTI_SNIPE_WINDOW) {
            vm.warp(launchTime + dt + 1);
            (FeeMath.Rates memory later,) = hook.effectiveFeeRates(poolId, true);
            assertLt(later.surchargeRate, r.surchargeRate);
        }
        assertLe(r.quoteRate + r.burnRate, uint256(ANTI_SNIPE_START) * 1e16);
    }

    function test_surcharge_appliesToSellsToo() public {
        buyExactIn(key, trader1, 1 ether); // trader1 pays 99% at launch
        approveToken(trader1, token);
        vm.warp(launchTime + 10);
        uint256 s = expectedSurcharge(10);
        uint256 protocolBefore = escrow.owed(protocolRecipient, NATIVE);
        (BalanceDelta delta, int256 pool0,) =
            swapAndCapture(key, trader1, false, -int256(IERC20(token).balanceOf(trader1)), "");
        uint256 poolQuoteOut = abs(pool0);
        uint256 quoteFee = poolQuoteOut * (TAX + s) / SCALE;
        (, int256 quoteDelta) = split(key, delta);
        assertEq(uint256(quoteDelta), poolQuoteOut - quoteFee, "sell fee at tax + surcharge");
        assertEq(countLogs(address(hook), ANTI_SNIPE_TOPIC), 1);
        assertGt(escrow.owed(protocolRecipient, NATIVE) - protocolBefore, quoteFee / 2, "most goes to protocol");
    }

    // ============================================================
    //                        EXACT OUTPUT
    // ============================================================

    function test_exactOutput_revertsDuringWindow_worksAfter() public {
        uint256[3] memory inWindow = [uint256(0), 10, 19];
        SwapParams memory buyOut = swapParams(key, true, int256(1e21));
        bytes memory expected =
            hookRevert(IHooks.beforeSwap.selector, LaunchHook.ExactOutputDisabledDuringAntiSnipe.selector);
        for (uint256 i; i < 3; ++i) {
            vm.warp(launchTime + inWindow[i]);
            vm.prank(trader1);
            vm.expectRevert(expected);
            swapper.swap{value: 10 ether}(key, buyOut, "");
        }
        // sells too
        buyExactIn(key, trader1, 1 ether);
        approveToken(trader1, token);
        SwapParams memory sellOut = swapParams(key, false, int256(1e12));
        vm.prank(trader1);
        vm.expectRevert(expected);
        swapper.swap(key, sellOut, "");

        vm.warp(launchTime + ANTI_SNIPE_WINDOW);
        BalanceDelta d = buyExactOut(key, trader1, 1e21);
        (int256 tokenDelta,) = split(key, d);
        assertEq(tokenDelta, int256(1e21));
        sellExactOut(key, trader1, 1e12);
    }

    // ============================================================
    //                        DISABLED / EDGE
    // ============================================================

    function test_disabledLaunch_noSurcharge() public {
        (, PoolId plainId, PoolKey memory plainKey) = launchDefault(creatorB, NATIVE);
        (FeeMath.Rates memory r, bool restricted) = hook.effectiveFeeRates(plainId, true);
        assertEq(r.surchargeRate, 0);
        assertFalse(restricted);
        uint256 claimsBefore = claimsOf(NATIVE, address(escrow));
        swapAndCapture(plainKey, trader1, true, -int256(1 ether), "");
        assertEq(claimsOf(NATIVE, address(escrow)) - claimsBefore, 0.05 ether);
        assertEq(countLogs(address(hook), ANTI_SNIPE_TOPIC), 0);
        // exact output is fine at t = 0 on a disabled launch
        buyExactOut(plainKey, trader1, 1e21);
    }

    function test_startRateEqualToTax_disablesWindow() public {
        // policy: opening rate 10% with a 10% tax launch → no surcharge, no exact-out restriction
        factory.setAntiSnipeConfiguration(FeeMath.AntiSnipeConfiguration(10 * PCT, ANTI_SNIPE_WINDOW));
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.taxConfiguration.buyTaxRate = 10 * PCT;
        p.taxConfiguration.sellTaxRate = 10 * PCT;
        p.antiSnipeEnabled = true;
        (, PoolId id, PoolKey memory k) = launch(creatorB, p);
        (FeeMath.Rates memory r, bool restricted) = hook.effectiveFeeRates(id, true);
        assertEq(r.surchargeRate, 0);
        assertFalse(restricted);
        buyExactOut(k, trader1, 1e21);
    }

    function test_policyChangeDoesNotAffectLivePool() public {
        factory.setAntiSnipeConfiguration(FeeMath.AntiSnipeConfiguration(50 * PCT, 5));
        (FeeMath.Rates memory r,) = hook.effectiveFeeRates(poolId, true);
        assertEq(r.surchargeRate, uint256(ANTI_SNIPE_START - TAX) * 1e16, "frozen 99% / 20 s");
        vm.warp(launchTime + 6);
        (r,) = hook.effectiveFeeRates(poolId, true);
        assertEq(r.surchargeRate, expectedSurcharge(6) * 1e16);
    }

    // ============================================================
    //                        LAUNCH BUY (mock adapter)
    // ============================================================

    MockLaunchBuyAdapter internal adapter;

    function _installAdapter() internal {
        TestSwapper other = new TestSwapper(poolManager);
        adapter = new MockLaunchBuyAdapter(address(factory), address(hook), address(poolManager), swapper, other);
        factory.setLaunchBuyAdapter(address(adapter));
        assertEq(hook.launchBuyAdapter(), address(adapter));
        assertEq(factory.launchBuyAdapter(), address(adapter));
    }

    function _buyParams(address funding, uint256 amountIn, uint256 minOut)
        internal
        pure
        returns (LaunchFactoryCore.LaunchBuyParams memory b)
    {
        b.fundingToken = funding;
        b.amountIn = amountIn;
        b.minAmountOut = minOut;
        b.routeData = abi.encode(bytes32(0), keccak256("launch-buy"));
    }

    function test_launchBuy_creatorExemptFromSurcharge_native() public {
        _installAdapter();
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.antiSnipeEnabled = true;
        (p.creatorSalt,) = mineCreatorSalt(creatorB, p);
        uint256 protocolBefore = escrow.owed(protocolRecipient, NATIVE);
        uint256 creatorBefore = escrow.owed(creatorFeeA, NATIVE);

        vm.recordLogs();
        vm.prank(creatorB);
        (address t, PoolId id, uint256 amountOut) =
            factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1));
        _storeLogs();

        assertEq(IERC20(t).balanceOf(creatorB), amountOut, "creator received the launch buy");
        assertGt(amountOut, 0);
        // the normal 5% tax applied, nothing extra: protocol 0.5% of volume, creator the rest; no surcharge event
        assertEq(escrow.owed(protocolRecipient, NATIVE) - protocolBefore, 0.005 ether, "protocol share only");
        assertEq(escrow.owed(creatorFeeA, NATIVE) - creatorBefore, 0.045 ether, "creator share");
        assertEq(countLogs(address(hook), ANTI_SNIPE_TOPIC), 0, "no surcharge on the launch buy");
        assertEq(address(adapter).balance, 0);
        assertEq(IERC20(t).balanceOf(address(adapter)), 0);

        // a sniper in the same block pays the full 99%
        PoolKey memory k = poolKeyFor(t, NATIVE);
        uint256 claimsBefore = claimsOf(NATIVE, address(escrow));
        swapAndCapture(k, trader1, true, -int256(1 ether), "");
        assertEq(claimsOf(NATIVE, address(escrow)) - claimsBefore, 0.99 ether, "sniper pays 99%");
        assertEq(countLogs(address(hook), ANTI_SNIPE_TOPIC), 1);
        assertTrue(poolCfg(id).initialized);
        // the context was cleared: the adapter can be swapped out again
        factory.setLaunchBuyAdapter(address(0));
        assertEq(hook.launchBuyAdapter(), address(0));
    }

    function _storeLogs() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        delete lastLogs;
        for (uint256 i; i < logs.length; ++i) {
            lastLogs.push(logs[i]);
        }
    }

    function test_launchBuy_erc20Funding_withLaunchFee() public {
        _installAdapter();
        factory.setNativeLaunchFee(0.01 ether);
        quote18.mint(creatorB, 5 ether);
        vm.prank(creatorB);
        quote18.approve(address(adapter), 5 ether);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(address(quote18));
        p.antiSnipeEnabled = true;
        (p.creatorSalt,) = mineCreatorSalt(creatorB, p);
        uint256 protocolEthBefore = protocolRecipient.balance;

        vm.expectEmit(false, false, true, false, address(factory));
        emit LaunchFactoryCore.LaunchBuyExecuted(
            address(0), PoolId.wrap(0), creatorB, address(quote18), 2 ether, 0, address(adapter)
        );
        vm.prank(creatorB);
        (address t,, uint256 amountOut) =
            factory.createLaunchAndBuy{value: 0.01 ether}(p, _buyParams(address(quote18), 2 ether, 1));
        assertEq(IERC20(t).balanceOf(creatorB), amountOut);
        assertEq(quote18.balanceOf(creatorB), 3 ether);
        assertEq(protocolRecipient.balance - protocolEthBefore, 0.01 ether, "launch fee forwarded");
        assertEq(escrow.owed(protocolRecipient, address(quote18)), 0.01 ether, "0.5% of 2 ether, no surcharge");
    }

    function test_launchBuy_wrongValueReverts() public {
        _installAdapter();
        factory.setNativeLaunchFee(0.01 ether);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorB, p);
        vm.prank(creatorB);
        vm.expectRevert(abi.encodeWithSelector(LaunchFactoryCore.InvalidLaunchBuyPayment.selector, 1.01 ether, 1 ether));
        factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1));
    }

    function test_launchBuy_invalidParams() public {
        _installAdapter();
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorB, p);
        LaunchFactoryCore.LaunchBuyParams memory b = _buyParams(NATIVE, 0, 1);
        vm.prank(creatorB);
        vm.expectRevert(LaunchFactoryCore.InvalidLaunchBuyParams.selector);
        factory.createLaunchAndBuy(p, b);
        b = _buyParams(NATIVE, 1 ether, 0);
        vm.prank(creatorB);
        vm.expectRevert(LaunchFactoryCore.InvalidLaunchBuyParams.selector);
        factory.createLaunchAndBuy{value: 1 ether}(p, b);
        b = _buyParams(NATIVE, 1 ether, 1);
        b.routeData = "";
        vm.prank(creatorB);
        vm.expectRevert(LaunchFactoryCore.InvalidLaunchBuyParams.selector);
        factory.createLaunchAndBuy{value: 1 ether}(p, b);
        b.routeData = new bytes(4097);
        vm.prank(creatorB);
        vm.expectRevert(LaunchFactoryCore.InvalidLaunchBuyParams.selector);
        factory.createLaunchAndBuy{value: 1 ether}(p, b);
        // funding token without code
        b = _buyParams(makeAddr("nocode"), 1 ether, 1);
        vm.prank(creatorB);
        vm.expectRevert(LaunchFactoryCore.InvalidLaunchBuyParams.selector);
        factory.createLaunchAndBuy(p, b);
    }

    function test_launchBuy_requiresAdapter() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorB, p);
        vm.prank(creatorB);
        vm.expectRevert(LaunchFactoryCore.LaunchBuyAdapterNotConfigured.selector);
        factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1));
    }

    function test_launchBuy_hookEntrypointOnlyFactory() public {
        vm.prank(stranger);
        vm.expectRevert(LaunchHook.NotFactory.selector);
        hook.executeLaunchBuy(poolId, _request(poolId));
        // even the factory cannot arm the context without an adapter
        vm.prank(address(factory));
        vm.expectRevert(LaunchHook.LaunchBuyAdapterNotConfigured.selector);
        hook.executeLaunchBuy(poolId, _request(poolId));
    }

    function _request(PoolId) internal view returns (ILaunchBuyAdapter.LaunchBuyRequest memory r) {
        r.originalCreator = creatorA;
        r.launchToken = token;
        r.quoteToken = NATIVE;
        r.poolKey = key;
        r.amountIn = 1 ether;
        r.minAmountOut = 1;
        r.deadline = uint64(block.timestamp + 1);
        r.routeData = abi.encode(bytes32(0), bytes32(0));
    }

    function test_launchBuy_contextGuards() public {
        _installAdapter();

        // adapter that never swaps: the base adapter notices no output before the hook can see the unconsumed context
        adapter.setMode(MockLaunchBuyAdapter.Mode.NO_SWAP);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorB, p);
        vm.prank(creatorB);
        vm.expectRevert(abi.encodeWithSelector(LaunchBuyAdapterBase.OutputBelowMinimum.selector, 1, 0));
        factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1));

        // two swaps inside one launch buy (pre-fund the adapter so the second swap reaches the hook)
        adapter.setMode(MockLaunchBuyAdapter.Mode.DOUBLE_SWAP);
        vm.deal(address(adapter), 1 ether);
        vm.prank(creatorB);
        vm.expectRevert(hookRevert(IHooks.beforeSwap.selector, LaunchHook.LaunchBuyMultipleSwaps.selector));
        factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1));

        // swap arriving from a caller other than the registered swapCaller
        adapter.setMode(MockLaunchBuyAdapter.Mode.WRONG_CALLER);
        vm.prank(creatorB);
        vm.expectRevert(); // LaunchBuyContextMismatch(poolId, poolId, swapper, otherSwapper), wrapped
        factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1));

        // exact-output launch buys are not supported
        adapter.setMode(MockLaunchBuyAdapter.Mode.EXACT_OUT);
        vm.prank(creatorB);
        vm.expectRevert(hookRevert(IHooks.beforeSwap.selector, LaunchHook.LaunchBuyExactOutputUnsupported.selector));
        factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1));

        // a sell is not a launch buy
        adapter.setMode(MockLaunchBuyAdapter.Mode.SELL_DIRECTION);
        vm.prank(creatorB);
        vm.expectRevert(hookRevert(IHooks.beforeSwap.selector, LaunchHook.InvalidLaunchBuyDirection.selector));
        factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1));

        // minimum output enforced by the adapter base
        adapter.setMode(MockLaunchBuyAdapter.Mode.NORMAL);
        vm.prank(creatorB);
        vm.expectRevert();
        factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, type(uint128).max));

        // and the happy path still works after all the failed attempts (nothing stuck in the context)
        vm.prank(creatorB);
        (address t,,) = factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1));
        assertGt(IERC20(t).balanceOf(creatorB), 0);
    }

    function test_launchBuy_contextMismatchExactError() public {
        _installAdapter();
        adapter.setMode(MockLaunchBuyAdapter.Mode.WRONG_CALLER);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (bytes32 salt, address predicted) = mineCreatorSalt(creatorB, p);
        p.creatorSalt = salt;
        PoolId id = poolKeyFor(predicted, NATIVE).toId();
        bytes memory reason = abi.encodeWithSelector(
            LaunchHook.LaunchBuyContextMismatch.selector, id, id, address(swapper), address(adapter.otherSwapper())
        );
        vm.prank(creatorB);
        vm.expectRevert(hookRevert(IHooks.beforeSwap.selector, reason));
        factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1));
    }

    function test_setLaunchBuyAdapter_validation() public {
        vm.expectRevert(abi.encodeWithSelector(LaunchHook.InvalidLaunchBuyAdapter.selector, stranger));
        factory.setLaunchBuyAdapter(stranger);
        // wrong hook wiring is caught by the adapter base itself
        vm.expectRevert(LaunchBuyAdapterBase.InvalidWiring.selector);
        new MockLaunchBuyAdapter(address(factory), address(escrow), address(poolManager), swapper, swapper);
        // hook-only setter
        vm.prank(stranger);
        vm.expectRevert(LaunchHook.NotFactory.selector);
        hook.setLaunchBuyAdapter(stranger);
        // owner-only on the factory
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        factory.setLaunchBuyAdapter(stranger);
    }

    /// TODO(C3 round two): the production `LaunchBuyAdapter` + `SwapRouter` path is exercised today by
    /// test/audit/RouterAdapterAudit.t.sol (launch-buy exemption, residual balances, routeData limits). Fold the
    /// exact `LaunchBuyExecuted` amounts and the swapCaller identity into this suite once that API is frozen.
    function test_todo_realAdapterLaunchBuy() public {
        vm.skip(true);
    }
}
