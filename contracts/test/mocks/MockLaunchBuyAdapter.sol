// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

import {LaunchBuyAdapterBase} from "../../src/launchpad/LaunchBuyAdapterBase.sol";
import {TestSwapper} from "../utils/TestSwapper.sol";

/// @notice Test-only launch-buy adapter: routes the creator's launch buy straight into the launch pool through a
///         `TestSwapper` (which is therefore the `swapCaller` the hook must see; `router` is the same swapper).
///         Exercises the hook's armed launch-buy context without the production router. `mode` lets tests
///         misbehave on purpose to hit each context guard.
contract MockLaunchBuyAdapter is LaunchBuyAdapterBase {
    enum Mode {
        NORMAL,
        NO_SWAP,
        DOUBLE_SWAP,
        WRONG_CALLER,
        EXACT_OUT,
        SELL_DIRECTION
    }

    Mode public mode;
    TestSwapper public immutable otherSwapper;

    constructor(address factory_, address hook_, address manager_, TestSwapper swapper, TestSwapper other)
        LaunchBuyAdapterBase(factory_, hook_, manager_, address(swapper), address(swapper))
    {
        otherSwapper = other;
    }

    receive() external payable {}

    function setMode(Mode m) external {
        mode = m;
    }

    function _executeRoute(LaunchBuyRequest calldata request) internal override {
        Mode m = mode;
        if (m == Mode.NO_SWAP) return;
        bool zeroForOne = Currency.unwrap(request.poolKey.currency0) == request.quoteToken;
        if (m == Mode.SELL_DIRECTION) zeroForOne = !zeroForOne;
        int256 amountSpecified = -int256(request.amountIn);
        if (m == Mode.EXACT_OUT) amountSpecified = int256(request.minAmountOut);
        // routeData is opaque to the hook; here it optionally carries 64 bytes of hookData for the Trade comment.
        bytes memory hookData = request.routeData.length >= 64 ? request.routeData[0:64] : bytes("");
        SwapParams memory params = SwapParams({
            zeroForOne: zeroForOne,
            amountSpecified: amountSpecified,
            sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        });
        TestSwapper swapper = m == Mode.WRONG_CALLER ? otherSwapper : TestSwapper(payable(_router));
        _swapOnce(swapper, request, params, hookData);
        if (m == Mode.DOUBLE_SWAP) _swapOnce(swapper, request, params, hookData);
    }

    function _swapOnce(
        TestSwapper swapper,
        LaunchBuyRequest calldata request,
        SwapParams memory params,
        bytes memory hookData
    ) internal {
        if (request.fundingToken == address(0)) {
            swapper.swap{value: request.amountIn}(request.poolKey, params, hookData);
        } else {
            IERC20(request.fundingToken).approve(address(swapper), request.amountIn);
            swapper.swap(request.poolKey, params, hookData);
            IERC20(request.fundingToken).approve(address(swapper), 0);
        }
    }
}
