// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {ILaunchBuyAdapter} from "../interfaces/ILaunchBuyAdapter.sol";
import {LaunchBuyAdapterBase} from "../LaunchBuyAdapterBase.sol";
import {SwapRouter} from "./SwapRouter.sol";

/// @title LaunchBuyAdapter
/// @notice The creator's atomic first buy, executed by the launch hook right after the pool is seeded
///         (`createLaunchAndBuy`). One hop through our own SwapRouter in the launch pool itself: the funding asset must
///         be the pool's quote. The hook arms a context {poolId, swapCaller = SwapRouter}, so the single exact-input
///         swap the router sends to the PoolManager is recognised as the creator's buy (exempt from the anti-snipe
///         surcharge, normal tax applies) and the hook then checks the creator's balance grew by exactly the amount
///         this adapter returns.
/// @dev `routeData` is the hookData the router forwards to the hook (>= 64 bytes; word 0 is overwritten by the router
///      with this adapter as payer, word 1 is the hook's trade comment). Immutable, no owner; the base contract holds
///      the custody checks: funding is pulled from the creator, tokens go to the creator, nothing stays here.
contract LaunchBuyAdapter is LaunchBuyAdapterBase {
    using SafeERC20 for IERC20;

    error InvalidRouter();
    error RouterPermissionNotCleared(address token, uint256 remainingAllowance);

    /// @param swapRouter Our SwapRouter: both the router this adapter calls and the `swapCaller` the hook sees.
    constructor(address launchFactory, address hookAddress, address manager, address swapRouter)
        LaunchBuyAdapterBase(launchFactory, hookAddress, manager, swapRouter, swapRouter)
    {
        if (address(SwapRouter(payable(swapRouter)).poolManager()) != manager) revert InvalidRouter();
    }

    function _validateRequest(ILaunchBuyAdapter.LaunchBuyRequest calldata request) internal view override {
        super._validateRequest(request);
        // single hop in the launch pool: the funding asset is the quote, and the route is the hook's data
        if (request.fundingToken != request.quoteToken || request.routeData.length < 64) revert InvalidRequest();
    }

    function _executeRoute(ILaunchBuyAdapter.LaunchBuyRequest calldata request) internal override {
        address routerAddress = _router;
        uint256 routerNativeBefore = routerAddress.balance;
        uint256 routerLaunchBefore = IERC20(request.launchToken).balanceOf(routerAddress);
        uint256 routerFundingBefore;
        uint256 value;
        if (request.fundingToken == address(0)) {
            value = request.amountIn;
        } else {
            routerFundingBefore = IERC20(request.fundingToken).balanceOf(routerAddress);
            IERC20(request.fundingToken).forceApprove(routerAddress, request.amountIn);
        }

        // quote in, token out: zeroForOne when the quote sorts as currency0
        bool zeroForOne = Currency.unwrap(request.poolKey.currency0) == request.fundingToken;
        SwapRouter(payable(routerAddress)).swapExactInputSingle{value: value}(
            SwapRouter.ExactInputSingleParams({
                poolKey: request.poolKey,
                zeroForOne: zeroForOne,
                amountIn: request.amountIn,
                amountOutMinimum: request.minAmountOut,
                recipient: address(this),
                deadline: request.deadline,
                hookData: request.routeData
            })
        );

        if (request.fundingToken != address(0)) {
            IERC20(request.fundingToken).forceApprove(routerAddress, 0);
            uint256 remainingAllowance = IERC20(request.fundingToken).allowance(address(this), routerAddress);
            if (remainingAllowance != 0) revert RouterPermissionNotCleared(request.fundingToken, remainingAllowance);
            _requireBalance(
                request.fundingToken, routerFundingBefore, IERC20(request.fundingToken).balanceOf(routerAddress)
            );
        }
        // the router never keeps anything; a change here would mean a fill went astray
        _requireBalance(address(0), routerNativeBefore, routerAddress.balance);
        _requireBalance(request.launchToken, routerLaunchBefore, IERC20(request.launchToken).balanceOf(routerAddress));
    }
}
