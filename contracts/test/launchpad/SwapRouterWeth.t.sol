// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {WETH} from "solady/tokens/WETH.sol";

import {LaunchBase} from "./LaunchBase.sol";
import {SwapRouter} from "../../src/launchpad/periphery/SwapRouter.sol";

/// @notice SwapRouter on pools quoted in WETH (how Bankr's pools are quoted): paying in ETH or in WETH, selling for
///         ETH, refunds, and nothing resting in the router. The pools here are our own launch pools with a WETH
///         quote; tests/fork/BankrFork.t.sol runs the same against Bankr's live pools.
contract SwapRouterWethTest is LaunchBase {
    SwapRouter internal router;
    address internal w;

    function setUp() public override {
        super.setUp();
        // a WETH sorting after every token (like quote18), registered as a quote
        w = address(uint160(type(uint160).max) - 0xeeee);
        vm.etch(w, address(new WETH()).code);
        factory.registerQuote(w, ETH_START_TICK);
        // no tagged hook: hook data passes through untouched, as for Bankr's hook
        router = new SwapRouter(poolManager, address(0), w);
    }

    function _p(PoolKey memory k, bool buy, uint256 amountIn, address recipient)
        internal
        view
        returns (SwapRouter.ExactInputSingleParams memory)
    {
        bool wethIs0 = Currency.unwrap(k.currency0) == w;
        return SwapRouter.ExactInputSingleParams({
            poolKey: k,
            zeroForOne: buy ? wethIs0 : !wethIs0,
            amountIn: amountIn,
            amountOutMinimum: 1,
            recipient: recipient,
            deadline: block.timestamp + 1,
            hookData: ""
        });
    }

    function _nothingRests(address t) internal view {
        assertEq(address(router).balance, 0, "no ETH rests");
        assertEq(IERC20(w).balanceOf(address(router)), 0, "no WETH rests");
        assertEq(IERC20(t).balanceOf(address(router)), 0, "no token rests");
    }

    function test_constructor_wethMustBeAContract() public {
        vm.expectRevert(SwapRouter.NotContract.selector);
        new SwapRouter(poolManager, address(0), makeAddr("no weth"));
    }

    function test_buy_paidInEth() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, w);
        uint256 ethBefore = trader1.balance;
        vm.prank(trader1);
        uint256 out = router.swapExactInputSingle{value: 1 ether}(_p(k, true, 1 ether, trader2));
        assertGt(out, 0);
        assertEq(IERC20(t).balanceOf(trader2), out, "the recipient got the tokens");
        assertEq(ethBefore - trader1.balance, 1 ether, "exactly the budget spent");
        _nothingRests(t);
    }

    function test_buy_paidInWeth_sameOutput() public {
        (address t1,, PoolKey memory k1) = launchDefault(creatorA, w);
        (address t2,, PoolKey memory k2) = launchDefault(creatorB, w);
        vm.prank(trader1);
        uint256 viaEth = router.swapExactInputSingle{value: 1 ether}(_p(k1, true, 1 ether, trader1));
        vm.startPrank(trader2);
        WETH(payable(w)).deposit{value: 1 ether}();
        IERC20(w).approve(address(router), 1 ether);
        uint256 viaWeth = router.swapExactInputSingle(_p(k2, true, 1 ether, trader2));
        vm.stopPrank();
        assertEq(viaEth, viaWeth, "paying in ETH changes nothing but the wrapping");
        assertEq(IERC20(w).balanceOf(trader2), 0, "exactly the input was pulled");
        _nothingRests(t1);
        _nothingRests(t2);
    }

    function test_exactOutput_paidInEth_refundsTheRest() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, w);
        bool wethIs0 = Currency.unwrap(k.currency0) == w;
        // wait out the anti-snipe window: the hook refuses exact output inside it
        vm.warp(block.timestamp + 1 days);
        uint256 ethBefore = trader1.balance;
        vm.prank(trader1);
        uint256 paid = router.swapExactOutputSingle{value: 1 ether}(
            SwapRouter.ExactOutputSingleParams({
                poolKey: k,
                zeroForOne: wethIs0,
                amountOut: 1000e18,
                amountInMaximum: 1 ether,
                recipient: trader1,
                deadline: block.timestamp + 1,
                hookData: ""
            })
        );
        assertLt(paid, 1 ether);
        assertEq(ethBefore - trader1.balance, paid, "only what the swap took");
        assertEq(IERC20(t).balanceOf(trader1), 1000e18);
        _nothingRests(t);
    }

    function test_sellForEth_paysEthToRecipient() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, w);
        vm.prank(trader1);
        uint256 bought = router.swapExactInputSingle{value: 1 ether}(_p(k, true, 1 ether, trader1));
        vm.warp(block.timestamp + 1 days);

        uint256 snap = vm.snapshotState();
        vm.startPrank(trader1);
        IERC20(t).approve(address(router), bought);
        uint256 ethBefore = trader2.balance;
        uint256 got = router.sellForEth(_p(k, false, bought, trader2));
        vm.stopPrank();
        assertGt(got, 0);
        assertEq(trader2.balance - ethBefore, got, "the recipient got ETH");
        assertEq(IERC20(w).balanceOf(trader2), 0, "and no WETH");
        _nothingRests(t);

        // the same sale through swapExactInputSingle pays the same amount, in WETH
        vm.revertToState(snap);
        vm.startPrank(trader1);
        IERC20(t).approve(address(router), bought);
        uint256 asWeth = router.swapExactInputSingle(_p(k, false, bought, trader2));
        vm.stopPrank();
        assertEq(asWeth, got);
        assertEq(IERC20(w).balanceOf(trader2), asWeth);
    }

    function test_sellForEth_onlyForWethOutput() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        vm.prank(trader1);
        router.swapExactInputSingle{value: 1 ether}(
            SwapRouter.ExactInputSingleParams({
                poolKey: k,
                zeroForOne: true,
                amountIn: 1 ether,
                amountOutMinimum: 1,
                recipient: trader1,
                deadline: block.timestamp + 1,
                hookData: ""
            })
        );
        uint256 held = IERC20(t).balanceOf(trader1);
        vm.startPrank(trader1);
        IERC20(t).approve(address(router), held);
        vm.expectRevert(SwapRouter.NotWethOutput.selector);
        router.sellForEth(
            SwapRouter.ExactInputSingleParams({
                poolKey: k,
                zeroForOne: false,
                amountIn: held,
                amountOutMinimum: 1,
                recipient: trader1,
                deadline: block.timestamp + 1,
                hookData: ""
            })
        );
        vm.stopPrank();
    }

    function test_rejections() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, w);
        // ETH that does not match the budget
        vm.prank(trader1);
        vm.expectRevert(abi.encodeWithSelector(SwapRouter.InvalidValue.selector, 1 ether, 0.5 ether));
        router.swapExactInputSingle{value: 0.5 ether}(_p(k, true, 1 ether, trader1));
        // a router without WETH takes no ETH for a WETH pool
        SwapRouter bare = new SwapRouter(poolManager, address(0), address(0));
        vm.prank(trader1);
        vm.expectRevert(abi.encodeWithSelector(SwapRouter.InvalidValue.selector, 0, 1 ether));
        bare.swapExactInputSingle{value: 1 ether}(_p(k, true, 1 ether, trader1));
        // nobody but WETH sends it ETH
        vm.prank(trader1);
        (bool ok,) = address(router).call{value: 1}("");
        assertFalse(ok, "plain ETH refused");
        _nothingRests(t);
    }
}
