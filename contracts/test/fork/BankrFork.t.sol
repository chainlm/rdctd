// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";

import {ShieldRouter, IWrapperFactory} from "../../src/launchpad/periphery/ShieldRouter.sol";
import {SwapRouter} from "../../src/launchpad/periphery/SwapRouter.sol";

interface IWETH9 {
    function deposit() external payable;
    function approve(address, uint256) external returns (bool);
}

/// @notice The shield router against Bankr's live contracts on a fork of Base mainnet: a real coin launched on a
///         Bankr launchpad (quoted in WETH, Bankr's hook on its pool), the real WETH, Inco's real wrapper factory and
///         vault. Skipped unless BASE_FORK_RPC is set:
///           BASE_FORK_RPC=https://mainnet.base.org forge test --match-contract BankrForkTest
contract BankrForkTest is Test {
    using PoolIdLibrary for PoolKey;

    address internal constant POOL_MANAGER = 0x498581fF718922c3f8e6A244956aF099B2652b2b;
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    address internal constant WRAPPER_FACTORY = 0x6f9a0ECD77C3Dade8Dc14a507cAbABFD746575f8;
    address internal constant COMMON_VAULT = 0x35A38eFec618cD1924CBf4FB84bE187323Fa7E55;
    address internal constant BANKR_HOOK = 0xf8Df392d399aF9c1235B02e5df8c56fEdb7978Cc;
    /// @dev "bunnyIP" (IP), launched 2026-12-02 on Bankr launchpad 7, quoted in WETH; its pool id from Bankr's
    ///      launch index. Its address sorts before WETH, so the token is currency0 (the other ordering from ours).
    address internal constant COIN = 0x2fABDb1EC4366635Ea446aB615428A1A868Ce35D;
    bytes32 internal constant POOL_ID = 0x70fb69c0fa226eac3c39d9bdb38eee25258feb3d474ff53cd14b0ff1668b4e82;

    ShieldRouter internal shield;
    SwapRouter internal plain;
    PoolKey internal key;
    // not the usual "alice" and "bob": those well-known test addresses hold code on Base mainnet (one forwards ETH)
    address internal alice = makeAddr("rdctd fork buyer one");
    address internal bob = makeAddr("rdctd fork buyer two");
    bool internal forked;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_FORK_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        forked = true;
        // no sanctions list here: the screening is the router's own, tested with the unit tests
        shield = new ShieldRouter(IPoolManager(POOL_MANAGER), WRAPPER_FACTORY, address(0), WETH);
        plain = new SwapRouter(IPoolManager(POOL_MANAGER), address(0), WETH);
        (Currency c0, Currency c1) = COIN < WETH
            ? (Currency.wrap(COIN), Currency.wrap(WETH))
            : (Currency.wrap(WETH), Currency.wrap(COIN));
        key = PoolKey({
            currency0: c0,
            currency1: c1,
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: 200,
            hooks: IHooks(BANKR_HOOK)
        });
        assertEq(alice.code.length + bob.code.length, 0, "plain accounts on this chain");
        vm.deal(alice, 1 ether);
        vm.deal(bob, 1 ether);
    }

    function _shieldBuy(address buyer, uint256 amountIn, uint256 value) internal returns (uint256 out) {
        vm.prank(buyer);
        out = shield.buyAndShield{value: value}(
            ShieldRouter.BuyParams({
                poolKey: key,
                token: COIN,
                amountIn: amountIn,
                amountOutMinimum: 1,
                recipient: buyer,
                deadline: block.timestamp + 60,
                hookData: ""
            })
        );
    }

    function test_fork_bankr_poolKeyIsTheIndexedPool() public view {
        if (!forked) return;
        assertEq(PoolId.unwrap(key.toId()), POOL_ID, "the key built here is the coin's pool");
        assertTrue(COIN < WETH, "the token is currency0");
    }

    function test_fork_bankr_buyAndShield_paidInEth() public {
        if (!forked) return;
        uint256 vaultBefore = IERC20(COIN).balanceOf(COMMON_VAULT);
        uint256 ethBefore = alice.balance;
        uint256 out = _shieldBuy(alice, 0.01 ether, 0.01 ether);

        assertGt(out, 0);
        assertEq(IERC20(COIN).balanceOf(COMMON_VAULT) - vaultBefore, out, "everything bought sits in Inco's vault");
        assertEq(IERC20(COIN).balanceOf(alice), 0, "no public balance");
        assertEq(ethBefore - alice.balance, 0.01 ether, "exactly the budget spent");
        assertEq(address(shield).balance, 0, "no ETH rests");
        assertEq(IERC20(WETH).balanceOf(address(shield)), 0, "no WETH rests");
        assertEq(IERC20(COIN).balanceOf(address(shield)), 0, "no token rests");
        address wrapper = IWrapperFactory(WRAPPER_FACTORY).getWrapper(COIN);
        (bool ok, bytes memory handle) =
            wrapper.staticcall(abi.encodeWithSignature("confidentialBalanceOf(address)", alice));
        assertTrue(ok && abi.decode(handle, (bytes32)) != bytes32(0), "encrypted balance handle set");
    }

    function test_fork_bankr_buyAndShield_paidInWeth() public {
        if (!forked) return;
        vm.startPrank(bob);
        IWETH9(WETH).deposit{value: 0.01 ether}();
        IWETH9(WETH).approve(address(shield), 0.01 ether);
        vm.stopPrank();
        uint256 out = _shieldBuy(bob, 0.01 ether, 0);
        assertGt(out, 0);
        assertEq(IERC20(WETH).balanceOf(bob), 0, "exactly the input was pulled");
        assertEq(IERC20(COIN).balanceOf(bob), 0);
    }

    /// @dev Bankr's hook charges a private buy exactly what it charges an ordinary one.
    function test_fork_bankr_sameOutputAsPlainBuy() public {
        if (!forked) return;
        uint256 snap = vm.snapshotState();
        uint256 shielded = _shieldBuy(alice, 0.01 ether, 0.01 ether);
        vm.revertToState(snap);

        vm.prank(bob);
        uint256 bought = plain.swapExactInputSingle{value: 0.01 ether}(
            SwapRouter.ExactInputSingleParams({
                poolKey: key,
                zeroForOne: Currency.unwrap(key.currency0) == WETH,
                amountIn: 0.01 ether,
                amountOutMinimum: 1,
                recipient: bob,
                deadline: block.timestamp + 60,
                hookData: ""
            })
        );
        assertEq(shielded, bought, "same price and same fee as an ordinary buy");
    }

    function _plainParams(bool buy, uint256 amountIn, address recipient)
        internal
        view
        returns (SwapRouter.ExactInputSingleParams memory)
    {
        bool wethIs0 = Currency.unwrap(key.currency0) == WETH;
        return SwapRouter.ExactInputSingleParams({
            poolKey: key,
            zeroForOne: buy ? wethIs0 : !wethIs0,
            amountIn: amountIn,
            amountOutMinimum: 1,
            recipient: recipient,
            deadline: block.timestamp + 60,
            hookData: ""
        });
    }

    /// @dev A public buy paid in ETH, then the whole balance sold back for ETH, through Bankr's hook.
    function test_fork_bankr_buyWithEth_sellForEth() public {
        if (!forked) return;
        uint256 ethBefore = alice.balance;
        vm.prank(alice);
        uint256 bought = plain.swapExactInputSingle{value: 0.01 ether}(_plainParams(true, 0.01 ether, alice));
        assertEq(IERC20(COIN).balanceOf(alice), bought, "a public balance");
        assertEq(ethBefore - alice.balance, 0.01 ether, "exactly the budget spent");

        vm.startPrank(alice);
        IERC20(COIN).approve(address(plain), bought);
        uint256 got = plain.sellForEth(_plainParams(false, bought, alice));
        vm.stopPrank();
        assertGt(got, 0);
        assertEq(IERC20(COIN).balanceOf(alice), 0, "all sold");
        assertEq(IERC20(WETH).balanceOf(alice), 0, "paid in ETH, not WETH");
        assertEq(alice.balance, ethBefore - 0.01 ether + got, "the ETH arrived");
        // a round trip loses the coin's fee both ways and the price impact, nothing more
        assertGt(got, 0.009 ether, "under 10% lost on a round trip");
        assertEq(address(plain).balance, 0);
        assertEq(IERC20(WETH).balanceOf(address(plain)), 0);
        assertEq(IERC20(COIN).balanceOf(address(plain)), 0);
    }
}
