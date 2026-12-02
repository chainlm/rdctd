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

/// @notice The confidential-token wrapper factory (Inco's canonical `WrapperFactory`): one wrapper per ERC-20,
///         created by anyone, at a deterministic address.
interface IWrapperFactory {
    function getWrapper(address token) external view returns (address);
    function createWrapper(address token) external returns (address);
}

/// @notice The one function of a confidential-token wrapper this router calls. `wrap` pulls `amount` of the
///         underlying from the caller and credits `to` with an encrypted balance; the amount itself is public.
///         The returned value is the handle of the encrypted amount (an `euint256`, a `bytes32` on the wire).
interface IConfidentialWrapper {
    function wrap(address to, uint256 amount) external returns (bytes32);
}

/// @notice Wrapped ether: what a pool quoted in WETH is paid in when the caller sends native ETH.
interface IWETH {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

/// @notice A sanctions list in the shape of the Chainalysis oracle.
interface ISanctionsList {
    function isSanctioned(address addr) external view returns (bool);
}

/// @title ShieldRouter
/// @notice Buys a token in its Uniswap v4 pool and wraps what came out into the buyer's confidential balance, in one
///         transaction; also wraps tokens the caller already holds. Exact input only (the launch hook refuses exact
///         output during the anti-snipe window, and the wrapped amount has to be known). No owner, no fee, no
///         upgrade path, and nothing rests here between calls.
/// @dev What this hides and what it does not: the swap is an ordinary public swap, so the payer, the token and the
///      size are visible, and so is the amount wrapped. What becomes private is the balance the tokens join and
///      every confidential transfer after it.
///      The payer and the recipient are screened against the sanctions list when one is configured. The wrapper
///      enforces its own blocklist on top; this router cannot weaken or replace that.
///      Selling is not routed here: unwrapping burns from the caller and needs a fresh attestation, so the holder
///      unwraps to their own wallet and sells through a swap router (two calls, or one batch from a smart account).
///      Any Uniswap v4 pool works; the hook data is the caller's, passed through untouched, because each hook reads
///      its own format (Bankr's hook: `encodeHookData` of its SDK, or empty). A pool quoted in WETH also takes native
///      ETH: the router wraps exactly what the swap owes and sends any unspent ETH back.
contract ShieldRouter is IUnlockCallback, ReentrancyGuardTransient {
    struct BuyParams {
        PoolKey poolKey;
        address token; // the currency of the pool to buy and wrap; the other currency is what the caller pays
        uint256 amountIn;
        uint256 amountOutMinimum;
        address recipient; // credited with the confidential balance
        uint256 deadline;
        bytes hookData; // handed to the pool's hook as is
    }

    struct Callback {
        PoolKey poolKey;
        bool zeroForOne;
        int256 amountSpecified;
        address payer; // who pays the input: the caller (ERC-20), or this router (native ETH, wrapped here)
        bool wrapEth; // the input is WETH paid with the native ETH this call carried
        bytes hookData;
    }

    error NotPoolManager();
    error NotContract();
    error DeadlinePassed();
    error ZeroAmount();
    error AmountTooLarge();
    error InvalidRecipient();
    error InvalidToken();
    error InvalidValue(uint256 expected, uint256 actual);
    error TooLittleReceived(uint256 minimum, uint256 actual);
    error UnexpectedDelta();
    error Sanctioned(address account);
    error WrapperMismatch();

    event Shielded(
        address indexed token, address indexed payer, address indexed recipient, address wrapper, uint256 amount
    );

    IPoolManager public immutable poolManager;
    IWrapperFactory public immutable wrapperFactory;
    /// @notice Zero switches the screening off (test networks without an oracle).
    ISanctionsList public immutable sanctionsList;
    /// @notice The chain's wrapped ether. Zero: native ETH pays only pools quoted in native ETH.
    IWETH public immutable weth;

    constructor(IPoolManager poolManager_, address wrapperFactory_, address sanctionsList_, address weth_) {
        if (address(poolManager_).code.length == 0) revert NotPoolManager();
        if (wrapperFactory_.code.length == 0) revert NotContract();
        if (sanctionsList_ != address(0) && sanctionsList_.code.length == 0) revert NotContract();
        if (weth_ != address(0) && weth_.code.length == 0) revert NotContract();
        poolManager = poolManager_;
        wrapperFactory = IWrapperFactory(wrapperFactory_);
        sanctionsList = ISanctionsList(sanctionsList_);
        weth = IWETH(weth_);
    }

    /// @dev The unspent part of a native ETH budget, unwrapped when it was wrapped for a WETH pool.
    receive() external payable {
        if (msg.sender != address(weth)) revert InvalidValue(0, msg.value);
    }

    /// @notice Spends exactly `amountIn` of the pool's other currency for at least `amountOutMinimum` of `token` and
    ///         wraps all of it into `recipient`'s confidential balance. Native input, or WETH input paid in ETH:
    ///         `msg.value == amountIn`. Any other ERC-20 input (WETH included): `msg.value == 0` and the caller has
    ///         approved this router.
    function buyAndShield(BuyParams calldata p) external payable nonReentrant returns (uint256 amountOut) {
        if (block.timestamp > p.deadline) revert DeadlinePassed();
        if (p.amountIn == 0) revert ZeroAmount();
        _checkRecipient(p.recipient);
        _screen(msg.sender);
        _screen(p.recipient);

        bool tokenIs0 = Currency.unwrap(p.poolKey.currency0) == p.token;
        if (p.token == address(0) || (!tokenIs0 && Currency.unwrap(p.poolKey.currency1) != p.token)) {
            revert InvalidToken();
        }
        // buying the token: the other currency goes in
        bool zeroForOne = !tokenIs0;
        Currency input = zeroForOne ? p.poolKey.currency0 : p.poolKey.currency1;
        // ETH pays a native pool, or a WETH pool when it comes with the call; anything else is pulled from the caller
        bool wrapEth = msg.value != 0 && address(weth) != address(0) && Currency.unwrap(input) == address(weth);
        uint256 expected = input.isAddressZero() || wrapEth ? p.amountIn : 0;
        if (msg.value != expected) revert InvalidValue(expected, msg.value);

        uint256 before = SafeTransferLib.balanceOf(p.token, address(this));
        bytes memory result = poolManager.unlock(
            abi.encode(
                Callback({
                    poolKey: p.poolKey,
                    zeroForOne: zeroForOne,
                    amountSpecified: -_toInt256(p.amountIn),
                    payer: wrapEth ? address(this) : msg.sender,
                    wrapEth: wrapEth,
                    hookData: p.hookData
                })
            )
        );
        (uint256 amountIn, uint256 taken) = abi.decode(result, (uint256, uint256));
        // what actually arrived is what gets wrapped (a token that takes a cut on transfer wraps the smaller amount)
        amountOut = SafeTransferLib.balanceOf(p.token, address(this)) - before;
        if (amountOut > taken) revert UnexpectedDelta();
        if (amountOut < p.amountOutMinimum) revert TooLittleReceived(p.amountOutMinimum, amountOut);
        // a pool that took less than the native budget: the rest goes back, as ETH (only what the swap owed was
        // wrapped, so a WETH pool's rest is still ETH here)
        if ((input.isAddressZero() || wrapEth) && msg.value != amountIn) {
            SafeTransferLib.safeTransferETH(msg.sender, msg.value - amountIn);
        }
        _wrap(p.token, msg.sender, p.recipient, amountOut);
    }

    /// @notice Wraps `amount` of `token` from the caller into `recipient`'s confidential balance. The caller has
    ///         approved this router. The same as calling the wrapper directly, with the wrapper created when missing
    ///         and the sanctions screening applied.
    function shield(address token, uint256 amount, address recipient) external nonReentrant returns (uint256 wrapped) {
        if (amount == 0) revert ZeroAmount();
        if (token == address(0)) revert InvalidToken();
        _checkRecipient(recipient);
        _screen(msg.sender);
        _screen(recipient);
        uint256 before = SafeTransferLib.balanceOf(token, address(this));
        SafeTransferLib.safeTransferFrom(token, msg.sender, address(this), amount);
        wrapped = SafeTransferLib.balanceOf(token, address(this)) - before;
        _wrap(token, msg.sender, recipient, wrapped);
    }

    /// @notice The confidential wrapper of `token`, created now when it does not exist yet. Anyone may call it.
    function ensureWrapper(address token) public returns (address wrapper) {
        wrapper = wrapperFactory.getWrapper(token);
        if (wrapper == address(0)) wrapper = wrapperFactory.createWrapper(token);
        if (wrapper.code.length == 0) revert WrapperMismatch();
    }

    /// @dev Swap, pay exactly what it owes, take the output to this router (it is wrapped right after the unlock).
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

        if (amountIn != 0) {
            if (input.isAddressZero()) {
                poolManager.settle{value: amountIn}();
            } else if (d.wrapEth) {
                // exactly what the swap owes, from the ETH this call carried
                weth.deposit{value: amountIn}();
                poolManager.sync(input);
                SafeTransferLib.safeTransfer(address(weth), address(poolManager), amountIn);
                poolManager.settle();
            } else {
                poolManager.sync(input);
                SafeTransferLib.safeTransferFrom(Currency.unwrap(input), d.payer, address(poolManager), amountIn);
                poolManager.settle();
            }
        }
        if (amountOut != 0) poolManager.take(output, address(this), amountOut);
        return abi.encode(amountIn, amountOut);
    }

    function _wrap(address token, address payer, address recipient, uint256 amount) private {
        if (amount == 0) revert ZeroAmount();
        address wrapper = ensureWrapper(token);
        uint256 held = SafeTransferLib.balanceOf(token, address(this));
        SafeTransferLib.safeApproveWithRetry(token, wrapper, amount);
        IConfidentialWrapper(wrapper).wrap(recipient, amount);
        // the wrapper must have pulled exactly `amount`: no more (the approval forbids it), no less
        if (SafeTransferLib.balanceOf(token, address(this)) != held - amount) revert WrapperMismatch();
        emit Shielded(token, payer, recipient, wrapper, amount);
    }

    function _screen(address account) private view {
        ISanctionsList list = sanctionsList;
        if (address(list) != address(0) && list.isSanctioned(account)) revert Sanctioned(account);
    }

    function _checkRecipient(address recipient) private view {
        if (recipient == address(0) || recipient == address(this)) revert InvalidRecipient();
    }

    function _toInt256(uint256 amount) private pure returns (int256) {
        // the PoolManager's delta arithmetic is int128; refuse anything that could not round-trip
        if (amount > uint256(uint128(type(int128).max))) revert AmountTooLarge();
        // forge-lint: disable-next-item(unsafe-typecast) bounded to int128.max just above
        return int256(amount);
    }
}
