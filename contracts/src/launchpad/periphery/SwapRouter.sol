// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ReentrancyGuardTransient} from "solady/utils/ReentrancyGuardTransient.sol";

/// @notice Wrapped ether: what a pool quoted in WETH (Bankr's pools) is paid in and pays out.
interface IWETH9 {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

/// @title SwapRouter
/// @notice Minimal Uniswap v4 router for single-pool swaps: exact input or exact output, native ETH or ERC-20 on
///         either side, slippage bound, deadline, free recipient. The caller pays (ETH as `msg.value`, ERC-20 by
///         approval) and whatever the swap did not take is refunded in the same call. A pool quoted in WETH also
///         takes native ETH (wrapped here, exactly what the swap owes) and `sellForEth` pays its WETH out as ETH. No
///         owner, no fee, and no balance is ever meant to rest here: the PoolManager pays the recipient directly, and
///         the only ETH the router accepts outside a call's value is what WETH hands back while unwrapping.
/// @dev `hookData` is forwarded untouched, except to our own launch hook (`taggedHook`), whose convention is: word 0
///      overwritten with the payer (`msg.sender`), which the hook does not interpret; word 1 the hook's trade
///      `comment`; anything after forwarded untouched; pass nothing or at least 64 bytes. Any other hook (Bankr's)
///      reads its own format, and a payer written into it could be taken for something else (a referrer). Hook
///      rules such as "no exact output during the anti-snipe window" or "no partial fills" surface as the hook's own
///      errors: the router does not work around them (the price limit is always the pool edge).
contract SwapRouter is IUnlockCallback, ReentrancyGuardTransient {
    struct ExactInputSingleParams {
        PoolKey poolKey;
        bool zeroForOne;
        uint256 amountIn;
        uint256 amountOutMinimum;
        address recipient;
        uint256 deadline;
        bytes hookData;
    }

    struct ExactOutputSingleParams {
        PoolKey poolKey;
        bool zeroForOne;
        uint256 amountOut;
        uint256 amountInMaximum;
        address recipient;
        uint256 deadline;
        bytes hookData;
    }

    struct Callback {
        PoolKey poolKey;
        bool zeroForOne;
        int256 amountSpecified;
        address payer; // the caller (ERC-20 input), or this router (native ETH wrapped for a WETH pool)
        bool wrapEth; // the input is WETH, paid from the native ETH this call carried
        address recipient;
        bytes hookData;
    }

    error NotPoolManager();
    error DeadlinePassed();
    error ZeroAmount();
    error AmountTooLarge();
    error InvalidRecipient();
    error InvalidValue(uint256 expected, uint256 actual);
    error InvalidHookData();
    error TooLittleReceived(uint256 minimum, uint256 actual);
    error TooMuchRequested(uint256 maximum, uint256 actual);
    error UnexpectedDelta();
    error NotContract();
    error NotWethOutput();

    IPoolManager public immutable poolManager;
    /// @notice The hook whose hook data carries the payer in word 0 (our launch hook). Zero: no hook is written to.
    address public immutable taggedHook;
    /// @notice The chain's wrapped ether. Zero: native ETH pays only pools quoted in native ETH.
    IWETH9 public immutable weth;

    constructor(IPoolManager poolManager_, address taggedHook_, address weth_) {
        if (address(poolManager_).code.length == 0) revert NotPoolManager();
        if (weth_ != address(0) && weth_.code.length == 0) revert NotContract();
        poolManager = poolManager_;
        taggedHook = taggedHook_;
        weth = IWETH9(weth_);
    }

    /// @dev Only WETH sends ETH here, while `sellForEth` unwraps or a WETH-paid swap refunds.
    receive() external payable {
        if (msg.sender != address(weth)) revert InvalidValue(0, msg.value);
    }

    /// @notice Spends exactly `amountIn` of the input currency for at least `amountOutMinimum` of the output, paid
    ///         to `recipient`. Native input: `msg.value == amountIn`; ERC-20 input: `msg.value == 0`.
    function swapExactInputSingle(ExactInputSingleParams calldata p)
        external
        payable
        nonReentrant
        returns (uint256 amountOut)
    {
        _checkCommon(p.deadline, p.amountIn, p.recipient);
        Currency input = p.zeroForOne ? p.poolKey.currency0 : p.poolKey.currency1;
        bool wrapEth = _checkValue(input, p.amountIn);
        uint256 amountIn;
        (amountIn, amountOut) =
            _swap(p.poolKey, p.zeroForOne, -_toInt256(p.amountIn), p.recipient, p.hookData, wrapEth);
        if (amountOut < p.amountOutMinimum) revert TooLittleReceived(p.amountOutMinimum, amountOut);
        _refund(input, amountIn, wrapEth);
    }

    /// @notice `swapExactInputSingle` for a pool that pays out WETH, with the WETH unwrapped and sent to `recipient`
    ///         as ETH: selling a coin of a WETH-quoted pool for ETH in one call.
    function sellForEth(ExactInputSingleParams calldata p) external payable nonReentrant returns (uint256 amountOut) {
        _checkCommon(p.deadline, p.amountIn, p.recipient);
        Currency input = p.zeroForOne ? p.poolKey.currency0 : p.poolKey.currency1;
        Currency output = p.zeroForOne ? p.poolKey.currency1 : p.poolKey.currency0;
        if (address(weth) == address(0) || Currency.unwrap(output) != address(weth)) revert NotWethOutput();
        bool wrapEth = _checkValue(input, p.amountIn);
        uint256 amountIn;
        (amountIn, amountOut) =
            _swap(p.poolKey, p.zeroForOne, -_toInt256(p.amountIn), address(this), p.hookData, wrapEth);
        if (amountOut < p.amountOutMinimum) revert TooLittleReceived(p.amountOutMinimum, amountOut);
        weth.withdraw(amountOut);
        SafeTransferLib.safeTransferETH(p.recipient, amountOut);
        _refund(input, amountIn, wrapEth);
    }

    /// @notice Buys exactly `amountOut` of the output currency for at most `amountInMaximum` of the input, paid to
    ///         `recipient`. Native input: `msg.value == amountInMaximum`, the unspent part comes back; ERC-20 input:
    ///         `msg.value == 0` and only what the swap took is pulled.
    function swapExactOutputSingle(ExactOutputSingleParams calldata p)
        external
        payable
        nonReentrant
        returns (uint256 amountIn)
    {
        _checkCommon(p.deadline, p.amountOut, p.recipient);
        Currency input = p.zeroForOne ? p.poolKey.currency0 : p.poolKey.currency1;
        bool wrapEth = _checkValue(input, p.amountInMaximum);
        uint256 amountOut;
        (amountIn, amountOut) =
            _swap(p.poolKey, p.zeroForOne, _toInt256(p.amountOut), p.recipient, p.hookData, wrapEth);
        if (amountIn > p.amountInMaximum) revert TooMuchRequested(p.amountInMaximum, amountIn);
        if (amountOut < p.amountOut) revert TooLittleReceived(p.amountOut, amountOut);
        _refund(input, amountIn, wrapEth);
    }

    /// @dev Swap first, then pay exactly what the swap owes and take exactly what it is owed. Paying after the swap
    ///      keeps exact-output simple (the input is unknown before) and means nothing is pre-funded that a revert
    ///      would have to return.
    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        Callback memory d = abi.decode(raw, (Callback));

        BalanceDelta delta = poolManager.swap(
            d.poolKey,
            SwapParams({
                zeroForOne: d.zeroForOne,
                amountSpecified: d.amountSpecified,
                sqrtPriceLimitX96: d.zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            d.hookData
        );
        (Currency input, Currency output) =
            d.zeroForOne ? (d.poolKey.currency0, d.poolKey.currency1) : (d.poolKey.currency1, d.poolKey.currency0);
        (int128 inDelta, int128 outDelta) =
            d.zeroForOne ? (delta.amount0(), delta.amount1()) : (delta.amount1(), delta.amount0());
        // a swap owes its input and is owed its output; any other sign is a pool or hook defect, not something to pay
        if (inDelta > 0 || outDelta < 0) revert UnexpectedDelta();
        // forge-lint: disable-next-item(unsafe-typecast) signs checked just above: both magnitudes fit uint128
        uint256 amountIn = uint256(uint128(-inDelta));
        // forge-lint: disable-next-item(unsafe-typecast)
        uint256 amountOut = uint256(uint128(outDelta));

        if (amountIn != 0) _pay(input, d.payer, amountIn, d.wrapEth);
        if (amountOut != 0) poolManager.take(output, d.recipient, amountOut);
        return abi.encode(amountIn, amountOut);
    }

    function _swap(
        PoolKey calldata key,
        bool zeroForOne,
        int256 amountSpecified,
        address recipient,
        bytes calldata hookData,
        bool wrapEth
    ) private returns (uint256 amountIn, uint256 amountOut) {
        bytes memory result = poolManager.unlock(
            abi.encode(
                Callback({
                    poolKey: key,
                    zeroForOne: zeroForOne,
                    amountSpecified: amountSpecified,
                    payer: wrapEth ? address(this) : msg.sender,
                    wrapEth: wrapEth,
                    recipient: recipient,
                    hookData: address(key.hooks) == taggedHook && taggedHook != address(0)
                        ? _tagged(hookData, msg.sender)
                        : hookData
                })
            )
        );
        (amountIn, amountOut) = abi.decode(result, (uint256, uint256));
    }

    /// @dev ERC-20 input moves straight from the payer to the PoolManager (no approval to this router is ever spent on
    ///      anything else); native input is paid from `msg.value` held for the duration of the call.
    function _pay(Currency currency, address payer, uint256 amount, bool wrapEth) private {
        if (currency.isAddressZero()) {
            poolManager.settle{value: amount}();
        } else if (wrapEth) {
            // exactly what the swap owes, from the ETH this call carried
            weth.deposit{value: amount}();
            poolManager.sync(currency);
            SafeTransferLib.safeTransfer(address(weth), address(poolManager), amount);
            poolManager.settle();
        } else {
            poolManager.sync(currency);
            SafeTransferLib.safeTransferFrom(Currency.unwrap(currency), payer, address(poolManager), amount);
            poolManager.settle();
        }
    }

    function _checkCommon(uint256 deadline, uint256 amount, address recipient) private view {
        // the caller's own transaction expiry
        if (block.timestamp > deadline) revert DeadlinePassed();
        if (amount == 0) revert ZeroAmount();
        if (recipient == address(0) || recipient == address(this)) revert InvalidRecipient();
    }

    /// @dev The caller's budget for a native input, or for a WETH input paid in ETH, is exactly `msg.value`; any other
    ///      ERC-20 input (WETH approved by the caller included) takes no ETH at all. True: WETH paid in ETH.
    function _checkValue(Currency input, uint256 budget) private view returns (bool wrapEth) {
        wrapEth = msg.value != 0 && address(weth) != address(0) && Currency.unwrap(input) == address(weth);
        uint256 expected = input.isAddressZero() || wrapEth ? budget : 0;
        if (msg.value != expected) revert InvalidValue(expected, msg.value);
    }

    /// @dev Returns the part of an ETH budget the swap did not take (exact output, or a pool that took less). Only
    ///      what the swap owed was wrapped, so a WETH pool's rest is still ETH here.
    function _refund(Currency input, uint256 amountIn, bool wrapEth) private {
        if (!(input.isAddressZero() || wrapEth) || msg.value == amountIn) return;
        SafeTransferLib.safeTransferETH(msg.sender, msg.value - amountIn);
    }

    /// @dev Word 0 carries the payer so the launch hook can tell who is trading; it is always written here, never
    ///      taken from the caller. Word 1 (the hook's comment) and anything after pass through as given.
    function _tagged(bytes calldata hookData, address payer) private pure returns (bytes memory data) {
        if (hookData.length == 0) return abi.encode(payer, bytes32(0));
        if (hookData.length < 64) revert InvalidHookData();
        data = hookData;
        assembly ("memory-safe") {
            mstore(add(data, 0x20), payer)
        }
    }

    function _toInt256(uint256 amount) private pure returns (int256) {
        // the PoolManager's delta arithmetic is int128; refuse anything that could not round-trip
        if (amount > uint256(uint128(type(int128).max))) revert AmountTooLarge();
        // forge-lint: disable-next-item(unsafe-typecast) bounded to int128.max just above
        return int256(amount);
    }
}
