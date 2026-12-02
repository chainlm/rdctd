// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";

/// @notice Minimal swap router for tests: unlock → swap → settle debts from the caller (native via msg.value,
///         ERC20 via transferFrom) → take credits to the caller. The hook sees this contract as `sender`.
contract TestSwapper is IUnlockCallback {
    IPoolManager public immutable manager;

    struct Data {
        address sender;
        PoolKey key;
        SwapParams params;
        bytes hookData;
    }

    error NotManager();

    constructor(IPoolManager manager_) {
        manager = manager_;
    }

    receive() external payable {}

    function swap(PoolKey memory key, SwapParams memory params, bytes memory hookData)
        external
        payable
        returns (BalanceDelta delta)
    {
        delta = abi.decode(manager.unlock(abi.encode(Data(msg.sender, key, params, hookData))), (BalanceDelta));
        uint256 leftover = address(this).balance;
        if (leftover != 0) {
            (bool ok,) = msg.sender.call{value: leftover}("");
            require(ok, "TestSwapper: refund");
        }
    }

    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert NotManager();
        Data memory d = abi.decode(raw, (Data));
        BalanceDelta delta = manager.swap(d.key, d.params, d.hookData);
        _settle(d.key.currency0, d.sender, delta.amount0());
        _settle(d.key.currency1, d.sender, delta.amount1());
        return abi.encode(delta);
    }

    function _settle(Currency currency, address sender, int128 amount) internal {
        if (amount < 0) {
            uint256 owed = uint256(uint128(-amount));
            if (currency.isAddressZero()) {
                manager.settle{value: owed}();
            } else {
                manager.sync(currency);
                IERC20Minimal(Currency.unwrap(currency)).transferFrom(sender, address(manager), owed);
                manager.settle();
            }
        } else if (amount > 0) {
            manager.take(currency, sender, uint256(uint128(amount)));
        }
    }
}

/// @notice Attempts third-party liquidity operations against a pool (expected to be blocked by the hook).
contract LiquidityAttacker is IUnlockCallback {
    IPoolManager public immutable manager;

    constructor(IPoolManager manager_) {
        manager = manager_;
    }

    receive() external payable {}

    function modify(PoolKey memory key, ModifyLiquidityParams memory params) external payable {
        manager.unlock(abi.encode(uint8(0), key, params, uint256(0), uint256(0)));
    }

    function donate(PoolKey memory key, uint256 amount0, uint256 amount1) external payable {
        ModifyLiquidityParams memory none;
        manager.unlock(abi.encode(uint8(1), key, none, amount0, amount1));
    }

    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        require(msg.sender == address(manager));
        (uint8 kind, PoolKey memory key, ModifyLiquidityParams memory params, uint256 amount0, uint256 amount1) =
            abi.decode(raw, (uint8, PoolKey, ModifyLiquidityParams, uint256, uint256));
        BalanceDelta delta;
        if (kind == 0) {
            // Unreachable when the hook blocks; kept so a (buggy) success would still settle instead of reverting.
            (delta,) = manager.modifyLiquidity(key, params, "");
        } else {
            delta = manager.donate(key, amount0, amount1, "");
        }
        _settle(key.currency0, delta.amount0());
        _settle(key.currency1, delta.amount1());
        return "";
    }

    function _settle(Currency currency, int128 amount) internal {
        if (amount < 0) {
            uint256 owed = uint256(uint128(-amount));
            if (currency.isAddressZero()) {
                manager.settle{value: owed}();
            } else {
                manager.sync(currency);
                IERC20Minimal(Currency.unwrap(currency)).transfer(address(manager), owed);
                manager.settle();
            }
        } else if (amount > 0) {
            manager.take(currency, address(this), uint256(uint128(amount)));
        }
    }
}
