// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Test.sol";

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

import {LaunchBase} from "../launchpad/LaunchBase.sol";
import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {LaunchBuyAdapterBase} from "../../src/launchpad/LaunchBuyAdapterBase.sol";
import {ILaunchBuyAdapter} from "../../src/launchpad/interfaces/ILaunchBuyAdapter.sol";
import {SwapRouter} from "../../src/launchpad/periphery/SwapRouter.sol";
import {LaunchBuyAdapter} from "../../src/launchpad/periphery/LaunchBuyAdapter.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";

/// @dev Creates a contract holding 1 wei and self-destructs in the same transaction: the only way to push native
///      currency into a contract that has no `receive` (Cancun keeps the same-tx SELFDESTRUCT transfer).
contract Donor {
    constructor(address payable to) payable {
        selfdestruct(to);
    }
}

/// @dev Calls the router for an exact-output native swap and re-enters the router from the refund.
contract RefundReentrant {
    SwapRouter internal immutable router;
    PoolKey internal key;
    bool internal armed;

    constructor(SwapRouter router_) {
        router = router_;
    }

    function go(PoolKey memory key_, uint256 amountOut) external payable {
        key = key_;
        armed = true;
        router.swapExactOutputSingle{value: msg.value}(
            SwapRouter.ExactOutputSingleParams({
                poolKey: key_,
                zeroForOne: true,
                amountOut: amountOut,
                amountInMaximum: msg.value,
                recipient: address(this),
                deadline: block.timestamp,
                hookData: ""
            })
        );
    }

    receive() external payable {
        if (armed) {
            armed = false;
            // re-enter with the refund: must be blocked by the router's transient guard
            router.swapExactInputSingle{value: msg.value}(
                SwapRouter.ExactInputSingleParams({
                    poolKey: key,
                    zeroForOne: true,
                    amountIn: msg.value,
                    amountOutMinimum: 0,
                    recipient: address(this),
                    deadline: block.timestamp,
                    hookData: ""
                })
            );
        }
    }
}

/// @notice Narrow audit PoCs for `SwapRouter` + `LaunchBuyAdapter` against the real `LaunchHook`.
contract RouterAdapterAuditTest is LaunchBase {
    SwapRouter internal router;
    LaunchBuyAdapter internal adapter;

    bytes32 internal constant TRADE_TOPIC = keccak256("Trade(bytes32,address,address,address,uint256,bytes32)");
    bytes32 internal constant ANTI_SNIPE_TOPIC = keccak256("AntiSnipeFeeCredited(bytes32,address,address,uint256)");
    bytes32 internal constant LAUNCH_BUY_TOPIC =
        keccak256("LaunchBuyExecuted(address,bytes32,address,address,uint256,uint256,address)");

    function setUp() public override {
        super.setUp();
        router = new SwapRouter(poolManager, address(hook), address(0));
        adapter = new LaunchBuyAdapter(address(factory), address(hook), address(poolManager), address(router));
        factory.setLaunchBuyAdapter(address(adapter));
        assertEq(hook.launchBuyAdapter(), address(adapter));
        assertEq(adapter.swapCaller(), address(router));
    }

    // ============================================================
    //                        helpers
    // ============================================================

    function _buyParams(address funding, uint256 amountIn, uint256 minOut, bytes memory routeData)
        internal
        pure
        returns (LaunchFactoryCore.LaunchBuyParams memory b)
    {
        b.fundingToken = funding;
        b.amountIn = amountIn;
        b.minAmountOut = minOut;
        b.routeData = routeData;
    }

    function _routeData(bytes32 word0, bytes32 comment) internal pure returns (bytes memory) {
        return abi.encode(word0, comment);
    }

    /// @dev Pure on purpose: an external call while building params would consume a pending prank/expectRevert.
    function _exactIn(PoolKey memory key, address quote, uint256 amountIn, address recipient, bytes memory hookData)
        internal
        view
        returns (SwapRouter.ExactInputSingleParams memory p)
    {
        p.poolKey = key;
        p.zeroForOne = Currency.unwrap(key.currency0) == quote; // quote in
        p.amountIn = amountIn;
        p.amountOutMinimum = 0;
        p.recipient = recipient;
        p.deadline = block.timestamp;
        p.hookData = hookData;
    }

    function _exactOut(PoolKey memory key, address quote, uint256 amountOut, uint256 maxIn, address recipient)
        internal
        view
        returns (SwapRouter.ExactOutputSingleParams memory p)
    {
        p.poolKey = key;
        p.zeroForOne = Currency.unwrap(key.currency0) == quote;
        p.amountOut = amountOut;
        p.amountInMaximum = maxIn;
        p.recipient = recipient;
        p.deadline = block.timestamp;
        p.hookData = "";
    }

    function _recordedTrade() internal returns (address executor, bytes32 comment) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(hook) && logs[i].topics[0] == TRADE_TOPIC) {
                executor = address(uint160(uint256(logs[i].topics[2])));
                (,, comment) = abi.decode(logs[i].data, (address, uint256, bytes32));
            }
        }
    }

    // ============================================================
    //            launch buy through the real router + adapter
    // ============================================================

    /// Native funding, anti-snipe on: the creator's buy is exempt, the context is consumed exactly once and
    /// cleared, nothing rests in the router or adapter, the Trade executor is the router.
    function test_launchBuy_native_viaRealRouter() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.antiSnipeEnabled = true;
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        uint256 claimsBefore = claimsOf(NATIVE, address(escrow));

        vm.recordLogs();
        vm.prank(creatorA);
        (address t, PoolId id, uint256 amountOut) = factory.createLaunchAndBuy{value: 1 ether}(
            p, _buyParams(NATIVE, 1 ether, 1, _routeData(bytes32(uint256(uint160(trader2))), bytes32("hi")))
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertGt(amountOut, 0);
        assertEq(IERC20(t).balanceOf(creatorA), amountOut, "creator got exactly amountOut");
        assertEq(claimsOf(NATIVE, address(escrow)) - claimsBefore, 0.05 ether, "normal 5% tax, no surcharge");
        assertEq(address(router).balance, 0);
        assertEq(address(adapter).balance, 0);
        assertEq(IERC20(t).balanceOf(address(router)), 0);
        assertEq(IERC20(t).balanceOf(address(adapter)), 0);

        uint256 surcharges;
        address executor;
        bytes32 comment;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(hook)) continue;
            if (logs[i].topics[0] == ANTI_SNIPE_TOPIC) ++surcharges;
            if (logs[i].topics[0] == TRADE_TOPIC) {
                executor = address(uint160(uint256(logs[i].topics[2])));
                (,, comment) = abi.decode(logs[i].data, (address, uint256, bytes32));
            }
        }
        assertEq(surcharges, 0, "launch buy pays no surcharge");
        assertEq(executor, address(router), "Trade.executor is the router, not the creator");
        assertEq(comment, bytes32("hi"), "routeData word 1 is the comment");

        // context cleared: the adapter can be swapped again and a plain sniper pays 99%
        factory.setLaunchBuyAdapter(address(0));
        factory.setLaunchBuyAdapter(address(adapter));
        PoolKey memory k = poolKeyFor(t, NATIVE);
        claimsBefore = claimsOf(NATIVE, address(escrow));
        vm.prank(trader1);
        router.swapExactInputSingle{value: 1 ether}(_exactIn(k, NATIVE, 1 ether, trader1, ""));
        assertEq(claimsOf(NATIVE, address(escrow)) - claimsBefore, 0.99 ether, "sniper via router pays 99%");
        assertTrue(poolCfg(id).initialized);
    }

    /// ERC-20 funding: pulled from the creator by the adapter, pushed to the PoolManager by the router from the
    /// adapter's allowance, allowance cleared, no residue anywhere.
    function test_launchBuy_erc20_viaRealRouter() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(address(quote6));
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        uint256 amountIn = 5_000e6;
        quote6.mint(creatorA, amountIn);
        vm.prank(creatorA);
        quote6.approve(address(adapter), amountIn);

        vm.prank(creatorA);
        (address t,, uint256 amountOut) =
            factory.createLaunchAndBuy(p, _buyParams(address(quote6), amountIn, 1, _routeData(0, 0)));

        assertGt(amountOut, 0);
        assertEq(IERC20(t).balanceOf(creatorA), amountOut);
        assertEq(quote6.balanceOf(creatorA), 0, "all funding spent");
        assertEq(quote6.balanceOf(address(adapter)), 0);
        assertEq(quote6.balanceOf(address(router)), 0);
        assertEq(quote6.allowance(address(adapter), address(router)), 0, "router allowance cleared");
        assertEq(quote6.allowance(creatorA, address(adapter)), 0);
        assertEq(IERC20(t).balanceOf(address(adapter)), 0);
        assertEq(IERC20(t).balanceOf(address(router)), 0);
    }

    /// The single-hop adapter refuses a funding asset that is not the pool quote (no multi-hop any more).
    function test_launchBuy_fundingMustBeQuote() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        quote6.mint(creatorA, 1e6);
        vm.prank(creatorA);
        quote6.approve(address(adapter), 1e6);
        vm.prank(creatorA);
        vm.expectRevert(LaunchBuyAdapterBase.InvalidRequest.selector);
        factory.createLaunchAndBuy(p, _buyParams(address(quote6), 1e6, 1, _routeData(0, 0)));
    }

    /// routeData shorter than 64 bytes is rejected by the adapter before the router sees it.
    function test_launchBuy_shortRouteDataRejected() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        vm.prank(creatorA);
        vm.expectRevert(LaunchBuyAdapterBase.InvalidRequest.selector);
        factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1, hex"01"));
    }

    /// Nobody but the hook can drive the adapter; the hook only does so inside an armed `executeLaunchBuy`.
    function test_launchBuy_adapterOnlyHook() public {
        (address t,, PoolKey memory k) = launchDefault(creatorB, NATIVE);
        ILaunchBuyAdapter.LaunchBuyRequest memory r = ILaunchBuyAdapter.LaunchBuyRequest({
            originalCreator: creatorA,
            launchToken: t,
            quoteToken: NATIVE,
            poolKey: k,
            fundingToken: NATIVE,
            amountIn: 1 ether,
            minAmountOut: 1,
            deadline: uint64(block.timestamp),
            routeData: _routeData(0, 0)
        });
        vm.prank(stranger);
        vm.expectRevert(LaunchBuyAdapterBase.NotLaunchHook.selector);
        adapter.executeLaunchBuy{value: 1 ether}(r);
        vm.deal(address(factory), 1 ether);
        vm.prank(address(factory));
        vm.expectRevert(LaunchBuyAdapterBase.NotLaunchHook.selector);
        adapter.executeLaunchBuy{value: 1 ether}(r);
    }

    /// Informational: when `launchParams.creator` names another account, the launch-buy tokens go to the
    /// launcher (msg.sender) but `LaunchBuyExecuted.originalCreator` names the rights holder.
    function test_launchBuy_eventNamesRightsHolderNotTokenRecipient() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.creator = creatorB;
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);

        vm.recordLogs();
        vm.prank(creatorA);
        (address t,, uint256 amountOut) =
            factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1, _routeData(0, 0)));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(IERC20(t).balanceOf(creatorA), amountOut, "launcher receives the tokens");
        assertEq(IERC20(t).balanceOf(creatorB), 0, "rights holder receives nothing");
        address eventCreator;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(factory) && logs[i].topics[0] == LAUNCH_BUY_TOPIC) {
                eventCreator = address(uint160(uint256(logs[i].topics[3])));
            }
        }
        assertEq(eventCreator, creatorB, "event attributes the buy to the rights holder");
    }

    // ============================================================
    //                        router accounting
    // ============================================================

    function test_router_unlockCallbackOnlyPoolManager() public {
        vm.prank(stranger);
        vm.expectRevert(SwapRouter.NotPoolManager.selector);
        router.unlockCallback("");
        vm.prank(address(hook));
        vm.expectRevert(SwapRouter.NotPoolManager.selector);
        router.unlockCallback("");
    }

    /// Exact output, native input: the whole budget is sent, only the input taken stays, the rest comes back to the
    /// payer in the same call; nothing rests in the router.
    function test_router_exactOutputNativeRefund() public {
        (address t,, PoolKey memory k) = launchDefault(creatorB, NATIVE);
        uint256 budget = 1 ether;
        uint256 want = 1e24;
        uint256 balBefore = trader1.balance;
        vm.prank(trader1);
        uint256 amountIn = router.swapExactOutputSingle{value: budget}(_exactOut(k, NATIVE, want, budget, trader1));
        assertGt(amountIn, 0);
        assertLt(amountIn, budget);
        assertEq(balBefore - trader1.balance, amountIn, "payer only lost amountIn");
        assertEq(IERC20(t).balanceOf(trader1), want, "exactly amountOut received");
        assertEq(address(router).balance, 0);
        assertEq(IERC20(t).balanceOf(address(router)), 0);
        assertEq(claimsOf(NATIVE, address(router)), 0);
    }

    /// Exact output, ERC-20 input: only the input taken is pulled, straight to the PoolManager; the approval the
    /// user left is reduced by exactly that amount and the router holds nothing.
    function test_router_exactOutputErc20PullsOnlyAmountIn() public {
        (address t,, PoolKey memory k) = launchDefault(creatorB, address(quote6));
        quote6.mint(trader1, 1_000_000e6);
        vm.prank(trader1);
        quote6.approve(address(router), 1_000_000e6);
        uint256 want = 1e24;
        vm.prank(trader1);
        uint256 amountIn = router.swapExactOutputSingle(_exactOut(k, address(quote6), want, 1_000_000e6, trader1));
        assertGt(amountIn, 0);
        assertEq(quote6.balanceOf(trader1), 1_000_000e6 - amountIn);
        assertEq(quote6.allowance(trader1, address(router)), 1_000_000e6 - amountIn);
        assertEq(IERC20(t).balanceOf(trader1), want);
        assertEq(quote6.balanceOf(address(router)), 0);
        assertEq(IERC20(t).balanceOf(address(router)), 0);
    }

    function test_router_exactOutputTooMuchRequestedErc20() public {
        (,, PoolKey memory k) = launchDefault(creatorB, address(quote6));
        quote6.mint(trader1, 1_000_000e6);
        vm.prank(trader1);
        quote6.approve(address(router), type(uint256).max);
        vm.prank(trader1);
        vm.expectRevert(); // TooMuchRequested(1, amountIn)
        router.swapExactOutputSingle(_exactOut(k, address(quote6), 1e24, 1, trader1));
    }

    function test_router_valueChecks() public {
        (,, PoolKey memory kEth) = launchDefault(creatorB, NATIVE);
        (,, PoolKey memory k6) = launchDefault(creatorB, address(quote6));
        // native input: msg.value must equal amountIn
        vm.prank(trader1);
        vm.expectRevert(abi.encodeWithSelector(SwapRouter.InvalidValue.selector, 1 ether, 0.5 ether));
        router.swapExactInputSingle{value: 0.5 ether}(_exactIn(kEth, NATIVE, 1 ether, trader1, ""));
        // erc20 input: no ETH accepted at all (nothing can get stuck)
        vm.prank(trader1);
        vm.expectRevert(abi.encodeWithSelector(SwapRouter.InvalidValue.selector, 0, 1));
        router.swapExactInputSingle{value: 1}(_exactIn(k6, address(quote6), 1e6, trader1, ""));
        // amounts beyond int128 are refused before any call
        SwapRouter.ExactInputSingleParams memory p = _exactIn(kEth, NATIVE, uint256(type(uint128).max), trader1, "");
        vm.deal(trader1, uint256(type(uint128).max));
        vm.prank(trader1);
        vm.expectRevert(SwapRouter.AmountTooLarge.selector);
        router.swapExactInputSingle{value: uint256(type(uint128).max)}(p);
    }

    function test_router_hookDataLengthRules() public {
        (,, PoolKey memory k) = launchDefault(creatorB, NATIVE);
        for (uint256 len = 1; len < 64; len += 31) {
            bytes memory short = new bytes(len);
            vm.prank(trader1);
            vm.expectRevert(SwapRouter.InvalidHookData.selector);
            router.swapExactInputSingle{value: 0.01 ether}(_exactIn(k, NATIVE, 0.01 ether, trader1, short));
        }
        // empty: payer + zero comment; 96 bytes: word 1 is the comment and the tail passes through
        vm.recordLogs();
        vm.prank(trader1);
        router.swapExactInputSingle{value: 0.01 ether}(_exactIn(k, NATIVE, 0.01 ether, trader1, ""));
        (address executor, bytes32 comment) = _recordedTrade();
        assertEq(executor, address(router));
        assertEq(comment, bytes32(0));
        vm.recordLogs();
        vm.prank(trader1);
        router.swapExactInputSingle{value: 0.01 ether}(
            _exactIn(k, NATIVE, 0.01 ether, trader1, abi.encode(bytes32(0), bytes32("c"), bytes32("tail")))
        );
        (executor, comment) = _recordedTrade();
        assertEq(comment, bytes32("c"));
    }

    /// Re-entering the router from the native refund is blocked by the transient guard; the refund then fails and
    /// the whole swap reverts, so no state is half-applied.
    function test_router_reentrancyViaRefundBlocked() public {
        (,, PoolKey memory k) = launchDefault(creatorB, NATIVE);
        RefundReentrant r = new RefundReentrant(router);
        vm.deal(address(r), 2 ether);
        vm.expectRevert(SafeTransferLib.ETHTransferFailed.selector);
        r.go{value: 1 ether}(k, 1e24);
    }

    /// Native currency forced into the router (same-tx SELFDESTRUCT) is neither refunded to a later caller nor
    /// usable to cover a short budget; it just stays. The launch buy's relative router checks are unaffected.
    function test_router_forcedEtherStaysPut() public {
        (,, PoolKey memory k) = launchDefault(creatorB, NATIVE);
        new Donor{value: 3 wei}(payable(address(router)));
        assertEq(address(router).balance, 3);

        // a short exact-output budget does not borrow the stuck wei: it reverts
        vm.prank(trader1);
        vm.expectRevert();
        router.swapExactOutputSingle{value: 1}(_exactOut(k, NATIVE, 1e24, 1, trader1));

        // a normal exact-input swap refunds nothing extra
        uint256 before = trader1.balance;
        vm.prank(trader1);
        router.swapExactInputSingle{value: 0.01 ether}(_exactIn(k, NATIVE, 0.01 ether, trader1, ""));
        assertEq(before - trader1.balance, 0.01 ether);
        assertEq(address(router).balance, 3, "stuck wei untouched");

        // an exact-output refund returns exactly the unspent budget, not the stuck wei
        before = trader1.balance;
        vm.prank(trader1);
        uint256 amountIn = router.swapExactOutputSingle{value: 1 ether}(_exactOut(k, NATIVE, 1e24, 1 ether, trader1));
        assertEq(before - trader1.balance, amountIn);
        assertEq(address(router).balance, 3);

        // the launch buy still works with the stuck wei present
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        vm.prank(creatorA);
        (address t,, uint256 out) =
            factory.createLaunchAndBuy{value: 1 ether}(p, _buyParams(NATIVE, 1 ether, 1, _routeData(0, 0)));
        assertEq(IERC20(t).balanceOf(creatorA), out);
        assertEq(address(router).balance, 3);
    }

    /// Hook rules surface through the router unchanged: exact output inside the anti-snipe window reverts.
    function test_router_exactOutputDuringAntiSnipeReverts() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.antiSnipeEnabled = true;
        (,, PoolKey memory k) = launch(creatorB, p);
        bytes memory expected =
            hookRevert(IHooks.beforeSwap.selector, LaunchHook.ExactOutputDisabledDuringAntiSnipe.selector);
        SwapRouter.ExactOutputSingleParams memory p2 = _exactOut(k, NATIVE, 1e24, 1 ether, trader1);
        vm.prank(trader1);
        vm.expectRevert(expected);
        router.swapExactOutputSingle{value: 1 ether}(p2);
    }

    function test_router_slippageAndDeadline() public {
        (,, PoolKey memory k) = launchDefault(creatorB, NATIVE);
        SwapRouter.ExactInputSingleParams memory p = _exactIn(k, NATIVE, 0.01 ether, trader1, "");
        p.amountOutMinimum = type(uint128).max;
        vm.prank(trader1);
        vm.expectRevert(); // TooLittleReceived
        router.swapExactInputSingle{value: 0.01 ether}(p);
        p.amountOutMinimum = 0;
        p.deadline = block.timestamp - 1;
        vm.prank(trader1);
        vm.expectRevert(SwapRouter.DeadlinePassed.selector);
        router.swapExactInputSingle{value: 0.01 ether}(p);
        p.deadline = block.timestamp;
        p.recipient = address(router);
        vm.prank(trader1);
        vm.expectRevert(SwapRouter.InvalidRecipient.selector);
        router.swapExactInputSingle{value: 0.01 ether}(p);
    }

    /// Selling the launch token back through the router (token in, quote out) pulls exactly the input and pays
    /// the quote to the recipient; the approval left to the router cannot be spent by anyone else.
    function test_router_sellPullsOnlyFromCaller() public {
        (address t,, PoolKey memory k) = launchDefault(creatorB, NATIVE);
        vm.prank(trader1);
        uint256 got = router.swapExactInputSingle{value: 1 ether}(_exactIn(k, NATIVE, 1 ether, trader1, ""));
        vm.prank(trader1);
        IERC20(t).approve(address(router), type(uint256).max);

        // stranger cannot route trader1's approval: payer is always msg.sender
        SwapRouter.ExactInputSingleParams memory sell = _exactIn(k, NATIVE, got / 2, stranger, "");
        sell.zeroForOne = Currency.unwrap(k.currency0) == t; // token in
        vm.prank(stranger);
        vm.expectRevert(); // transferFrom from stranger fails: no balance
        router.swapExactInputSingle(sell);

        uint256 ethBefore = stranger.balance;
        sell.recipient = stranger;
        vm.prank(trader1);
        uint256 quoteOut = router.swapExactInputSingle(sell);
        assertEq(IERC20(t).balanceOf(trader1), got - got / 2);
        assertEq(stranger.balance - ethBefore, quoteOut);
        assertEq(IERC20(t).balanceOf(address(router)), 0);
        assertEq(address(router).balance, 0);
    }

    /// Reversed ordering (quote18 sorts after the token, so the token is currency0): buys are `zeroForOne = false`
    /// for both the router and the adapter; launch buy, exact-in buy, exact-out buy and sell all account correctly.
    function test_reversedOrdering_quote18() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(address(quote18));
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        uint256 amountIn = 10 ether;
        quote18.mint(creatorA, amountIn);
        vm.prank(creatorA);
        quote18.approve(address(adapter), amountIn);
        vm.prank(creatorA);
        (address t,, uint256 out) =
            factory.createLaunchAndBuy(p, _buyParams(address(quote18), amountIn, 1, _routeData(0, 0)));
        PoolKey memory k = poolKeyFor(t, address(quote18));
        assertTrue(tokenIsCurrency0(k), "token is currency0 here");
        assertEq(IERC20(t).balanceOf(creatorA), out);
        assertEq(quote18.balanceOf(address(adapter)), 0);
        assertEq(quote18.balanceOf(address(router)), 0);
        assertEq(quote18.allowance(address(adapter), address(router)), 0);

        quote18.mint(trader1, 100 ether);
        vm.prank(trader1);
        quote18.approve(address(router), type(uint256).max);

        SwapRouter.ExactInputSingleParams memory buy = _exactIn(k, address(quote18), 1 ether, trader1, "");
        assertFalse(buy.zeroForOne);
        vm.prank(trader1);
        uint256 got = router.swapExactInputSingle(buy);
        assertGt(got, 0);
        assertEq(quote18.balanceOf(trader1), 99 ether);
        assertEq(IERC20(t).balanceOf(trader1), got);

        SwapRouter.ExactOutputSingleParams memory buyOut = _exactOut(k, address(quote18), 1e24, 50 ether, trader1);
        vm.prank(trader1);
        uint256 paid = router.swapExactOutputSingle(buyOut);
        assertEq(quote18.balanceOf(trader1), 99 ether - paid);
        assertEq(IERC20(t).balanceOf(trader1), got + 1e24);

        vm.prank(trader1);
        IERC20(t).approve(address(router), type(uint256).max);
        SwapRouter.ExactInputSingleParams memory sell = _exactIn(k, address(quote18), got / 2, trader1, "");
        sell.zeroForOne = true; // token in
        uint256 qBefore = quote18.balanceOf(trader1);
        vm.prank(trader1);
        uint256 quoteOut = router.swapExactInputSingle(sell);
        assertEq(quote18.balanceOf(trader1) - qBefore, quoteOut);
        assertEq(IERC20(t).balanceOf(trader1), got + 1e24 - got / 2);
        assertEq(IERC20(t).balanceOf(address(router)), 0);
        assertEq(quote18.balanceOf(address(router)), 0);
    }
}
