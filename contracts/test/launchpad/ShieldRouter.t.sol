// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {Vm} from "forge-std/Test.sol";
import {LaunchBase} from "./LaunchBase.sol";
import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {IDividend} from "../../src/launchpad/interfaces/IDividend.sol";
import {ShieldRouter} from "../../src/launchpad/periphery/ShieldRouter.sol";
import {MockWrapperFactory, MockWrapper, MockSanctions} from "../mocks/MockInco.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {WETH} from "solady/tokens/WETH.sol";

/// @notice ShieldRouter: buy in the launch pool and wrap the output into the buyer's confidential balance, wrap
///         tokens already held, the sanctions screening, and how the shared vault sits in the dividend tracker.
contract ShieldRouterTest is LaunchBase {
    ShieldRouter internal router;
    MockWrapperFactory internal wrappers;
    MockSanctions internal sanctions;
    address internal vault = makeAddr("commonVault");

    bytes32 internal constant TRADE_TOPIC = keccak256("Trade(bytes32,address,address,address,uint256,bytes32)");

    function setUp() public override {
        super.setUp();
        wrappers = new MockWrapperFactory(vault);
        sanctions = new MockSanctions();
        router = new ShieldRouter(poolManager, address(wrappers), address(sanctions), address(0));
    }

    function _buy(PoolKey memory k, address token, uint256 amountIn, address recipient)
        internal
        view
        returns (ShieldRouter.BuyParams memory)
    {
        return ShieldRouter.BuyParams({
            poolKey: k,
            token: token,
            amountIn: amountIn,
            amountOutMinimum: 1,
            recipient: recipient,
            deadline: block.timestamp + 1,
            hookData: abi.encode(address(0), bytes32("shield"))
        });
    }

    // ---------------------------------------------------------------- constructor

    function test_constructor_rejectsNonContracts() public {
        vm.expectRevert(ShieldRouter.NotPoolManager.selector);
        new ShieldRouter(IPoolManager(makeAddr("no pm")), address(wrappers), address(sanctions), address(0));
        vm.expectRevert(ShieldRouter.NotContract.selector);
        new ShieldRouter(poolManager, makeAddr("no factory"), address(sanctions), address(0));
        vm.expectRevert(ShieldRouter.NotContract.selector);
        new ShieldRouter(poolManager, address(wrappers), makeAddr("no list"), address(0));
        vm.expectRevert(ShieldRouter.NotContract.selector);
        new ShieldRouter(poolManager, address(wrappers), address(sanctions), makeAddr("no weth"));
        // zero switches the screening off
        ShieldRouter open = new ShieldRouter(poolManager, address(wrappers), address(0), address(0));
        assertEq(address(open.sanctionsList()), address(0));
    }

    // ---------------------------------------------------------------- buy and shield

    function test_buyAndShield_native_wrapsAllToRecipient() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        uint256 escrowBefore = claimsOf(NATIVE, address(escrow));
        uint256 ethBefore = trader1.balance;

        vm.recordLogs();
        vm.prank(trader1);
        uint256 out = router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader2));

        address wrapper = wrappers.getWrapper(t);
        assertTrue(wrapper != address(0), "wrapper created on first use");
        assertGt(out, 0);
        assertEq(MockWrapper(wrapper).wrappedOf(trader2), out, "recipient credited");
        assertEq(IERC20(t).balanceOf(vault), out, "underlying sits in the shared vault");
        assertEq(IERC20(t).balanceOf(address(router)), 0, "nothing rests in the router");
        assertEq(IERC20(t).balanceOf(trader1), 0);
        assertEq(IERC20(t).balanceOf(trader2), 0, "no public balance for the recipient");
        assertEq(address(router).balance, 0);
        assertEq(ethBefore - trader1.balance, 1 ether, "payer paid exactly the input");
        // the pool charged its normal 5% buy tax, in the quote
        assertEq(claimsOf(NATIVE, address(escrow)) - escrowBefore, 0.05 ether);
        assertEq(IERC20(t).allowance(address(router), wrapper), 0, "approval fully spent");
    }

    function test_buyAndShield_erc20Quote_bothOrderings() public {
        address[2] memory quotes = [address(quote6), address(quote18)];
        for (uint256 i; i < 2; ++i) {
            (address t,, PoolKey memory k) = launchDefault(creatorA, quotes[i]);
            uint256 amountIn = i == 0 ? 1000e6 : 1 ether;
            ERC20Mock(quotes[i]).mint(trader1, amountIn);
            vm.startPrank(trader1);
            ERC20Mock(quotes[i]).approve(address(router), amountIn);
            uint256 out = router.buyAndShield(_buy(k, t, amountIn, trader1));
            vm.stopPrank();
            assertEq(MockWrapper(wrappers.getWrapper(t)).wrappedOf(trader1), out);
            assertEq(ERC20Mock(quotes[i]).balanceOf(trader1), 0, "exactly the input was pulled");
            assertEq(ERC20Mock(quotes[i]).balanceOf(address(router)), 0);
            assertEq(IERC20(t).balanceOf(address(router)), 0);
        }
    }

    function test_buyAndShield_sameOutputAsPlainBuy() public {
        (address t1,, PoolKey memory k1) = launchDefault(creatorA, NATIVE);
        (address t2,, PoolKey memory k2) = launchDefault(creatorB, NATIVE);
        vm.prank(trader1);
        uint256 shielded = router.buyAndShield{value: 1 ether}(_buy(k1, t1, 1 ether, trader1));
        buyExactIn(k2, trader1, 1 ether);
        assertEq(shielded, IERC20(t2).balanceOf(trader1), "same price and tax as an ordinary buy");
    }

    function test_buyAndShield_payerTagAndComment() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        vm.recordLogs();
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader2));
        // the caller's hook data reaches the hook untouched: its Trade event carries the comment from word 1
        (bool found, bytes32 comment) = _tradeComment();
        assertTrue(found);
        assertEq(comment, bytes32("shield"));
    }

    function _tradeComment() internal returns (bool found, bytes32 comment) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(hook) && logs[i].topics[0] == TRADE_TOPIC) {
                assertEq(address(uint160(uint256(logs[i].topics[2]))), address(router), "executor is the router");
                (,, comment) = abi.decode(logs[i].data, (address, uint256, bytes32));
                return (true, comment);
            }
        }
    }

    function test_buyAndShield_reusesExistingWrapper() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        address pre = router.ensureWrapper(t);
        assertEq(router.ensureWrapper(t), pre, "idempotent");
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader1));
        assertEq(wrappers.getWrapper(t), pre);
        assertEq(wrappers.created(), 1);
    }

    function test_buyAndShield_duringAntiSnipe_paysSurcharge() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.antiSnipeEnabled = true;
        (address t,, PoolKey memory k) = launch(creatorA, p);
        uint256 before = claimsOf(NATIVE, address(escrow));
        vm.prank(trader1);
        uint256 out = router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader1));
        assertEq(claimsOf(NATIVE, address(escrow)) - before, 0.99 ether, "exact input works in the window, at 99%");
        assertEq(MockWrapper(wrappers.getWrapper(t)).wrappedOf(trader1), out);
    }

    function test_buyAndShield_donatedDustDoesNotBlock() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        buyExactIn(k, trader2, 1 ether);
        vm.prank(trader2);
        IERC20(t).transfer(address(router), 7);
        vm.prank(trader1);
        uint256 out = router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader1));
        assertEq(MockWrapper(wrappers.getWrapper(t)).wrappedOf(trader1), out, "only the bought amount is wrapped");
        assertEq(IERC20(t).balanceOf(address(router)), 7, "the stray tokens stay put");
    }

    // ---------------------------------------------------------------- rejections

    function test_buyAndShield_rejections() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        ShieldRouter.BuyParams memory p = _buy(k, t, 1 ether, trader1);

        p.deadline = block.timestamp - 1;
        vm.expectRevert(ShieldRouter.DeadlinePassed.selector);
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(p);

        p = _buy(k, t, 0, trader1);
        vm.expectRevert(ShieldRouter.ZeroAmount.selector);
        vm.prank(trader1);
        router.buyAndShield(p);

        p = _buy(k, t, 1 ether, address(0));
        vm.expectRevert(ShieldRouter.InvalidRecipient.selector);
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(p);

        p = _buy(k, t, 1 ether, address(router));
        vm.expectRevert(ShieldRouter.InvalidRecipient.selector);
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(p);

        // the native side cannot be the token to wrap, nor a currency outside the pool
        p = _buy(k, NATIVE, 1 ether, trader1);
        vm.expectRevert(ShieldRouter.InvalidToken.selector);
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(p);
        p = _buy(k, address(quote6), 1 ether, trader1);
        vm.expectRevert(ShieldRouter.InvalidToken.selector);
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(p);

        p = _buy(k, t, 1 ether, trader1);
        vm.expectRevert(abi.encodeWithSelector(ShieldRouter.InvalidValue.selector, 1 ether, 0.5 ether));
        vm.prank(trader1);
        router.buyAndShield{value: 0.5 ether}(p);

        p.amountOutMinimum = type(uint128).max;
        vm.expectPartialRevert(ShieldRouter.TooLittleReceived.selector);
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(p);
    }

    function test_unlockCallback_onlyPoolManager() public {
        vm.expectRevert(ShieldRouter.NotPoolManager.selector);
        router.unlockCallback("");
    }

    function test_wrapperThatPullsLess_reverts() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        MockWrapper(router.ensureWrapper(t)).setShortPull(true);
        vm.expectRevert(ShieldRouter.WrapperMismatch.selector);
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader1));
    }

    // ---------------------------------------------------------------- sanctions

    function test_sanctions_payerAndRecipientScreened() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        sanctions.set(trader1, true);

        vm.expectRevert(abi.encodeWithSelector(ShieldRouter.Sanctioned.selector, trader1));
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader2));

        vm.expectRevert(abi.encodeWithSelector(ShieldRouter.Sanctioned.selector, trader1));
        vm.prank(trader2);
        router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader1));

        buyExactIn(k, trader2, 1 ether);
        uint256 bal = IERC20(t).balanceOf(trader2);
        vm.startPrank(trader2);
        IERC20(t).approve(address(router), bal);
        vm.expectRevert(abi.encodeWithSelector(ShieldRouter.Sanctioned.selector, trader1));
        router.shield(t, bal, trader1);
        vm.stopPrank();

        sanctions.set(trader1, false);
        vm.prank(trader1);
        router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader2));
    }

    function test_sanctions_offWhenNoList() public {
        ShieldRouter open = new ShieldRouter(poolManager, address(wrappers), address(0), address(0));
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        sanctions.set(trader1, true);
        vm.prank(trader1);
        open.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader1));
    }

    // ---------------------------------------------------------------- shield held tokens

    function test_shield_wrapsHeldTokens() public {
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        buyExactIn(k, trader1, 1 ether);
        uint256 bal = IERC20(t).balanceOf(trader1);
        vm.startPrank(trader1);
        IERC20(t).approve(address(router), bal);
        uint256 wrapped = router.shield(t, bal, trader2);
        vm.stopPrank();
        assertEq(wrapped, bal);
        assertEq(MockWrapper(wrappers.getWrapper(t)).wrappedOf(trader2), bal);
        assertEq(IERC20(t).balanceOf(trader1), 0);
        assertEq(IERC20(t).balanceOf(vault), bal);
        assertEq(IERC20(t).balanceOf(address(router)), 0);

        vm.expectRevert(ShieldRouter.ZeroAmount.selector);
        router.shield(t, 0, trader2);
        vm.expectRevert(ShieldRouter.InvalidToken.selector);
        router.shield(address(0), 1, trader2);
    }

    // ---------------------------------------------------------------- dividends and the shared vault

    /// @dev With the vault on the factory's default exclusions, wrapped tokens earn nothing and the whole dividend
    ///      goes to the holders who kept their balance public.
    function test_dividends_excludedVaultEarnsNothing() public {
        factory.setDefaultDividendExclusion(vault, true);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.taxConfiguration = taxConfig(5 * PCT, 5 * PCT, 0, 0, uint32(SCALE), 0, MIN_DIVIDEND_HOLDING);
        (address t,, PoolKey memory k) = launch(creatorA, p);
        IDividend dividend = IDividend(factory.dividendOf(t));

        // trader1 holds in public, trader2 wraps the same spend
        buyExactIn(k, trader1, 1 ether);
        vm.prank(trader2);
        router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader2));
        assertGt(IERC20(t).balanceOf(vault), 0);

        // a third trade funds the dividend; only trader1 has a share
        buyExactIn(k, stranger_(), 1 ether);
        assertGt(dividend.withdrawableDividendOf(trader1), 0, "the public holder earns");
        assertEq(dividend.withdrawableDividendOf(vault), 0, "the vault earns nothing");
        assertEq(dividend.withdrawableDividendOf(trader2), 0);
    }

    function stranger_() internal returns (address s) {
        s = makeAddr("third trader");
        vm.deal(s, 10 ether);
    }

    // ---------------------------------------------------------------- fuzz

    // ---------------------------------------------------------------- pools quoted in WETH (Bankr's)

    /// @dev A WETH etched at an address after every token (like quote18), registered as a quote, and a router that
    ///      knows it.
    function _wethSetup() internal returns (address w, ShieldRouter r) {
        w = address(uint160(type(uint160).max) - 0xeeee);
        vm.etch(w, address(new WETH()).code);
        factory.registerQuote(w, ETH_START_TICK);
        r = new ShieldRouter(poolManager, address(wrappers), address(sanctions), w);
    }

    function test_buyAndShield_wethPool_paidInEth() public {
        (address w, ShieldRouter r) = _wethSetup();
        (address t,, PoolKey memory k) = launchDefault(creatorA, w);
        uint256 ethBefore = trader1.balance;
        vm.prank(trader1);
        uint256 out = r.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader2));
        assertGt(out, 0);
        assertEq(MockWrapper(wrappers.getWrapper(t)).wrappedOf(trader2), out, "all of it wrapped for the recipient");
        assertEq(ethBefore - trader1.balance, 1 ether, "exactly the budget spent");
        assertEq(address(r).balance, 0, "no ETH rests");
        assertEq(IERC20(w).balanceOf(address(r)), 0, "no WETH rests");
        assertEq(IERC20(t).balanceOf(address(r)), 0, "no token rests");
    }

    function test_buyAndShield_wethPool_paidInWeth() public {
        (address w, ShieldRouter r) = _wethSetup();
        (address t,, PoolKey memory k) = launchDefault(creatorA, w);
        vm.startPrank(trader1);
        WETH(payable(w)).deposit{value: 1 ether}();
        IERC20(w).approve(address(r), 1 ether);
        uint256 out = r.buyAndShield(_buy(k, t, 1 ether, trader1));
        vm.stopPrank();
        assertEq(MockWrapper(wrappers.getWrapper(t)).wrappedOf(trader1), out);
        assertEq(IERC20(w).balanceOf(trader1), 0, "exactly the input was pulled");
        assertEq(IERC20(w).balanceOf(address(r)), 0);
    }

    function test_buyAndShield_wethPool_sameOutputEitherWay() public {
        (address w, ShieldRouter r) = _wethSetup();
        (address t1,, PoolKey memory k1) = launchDefault(creatorA, w);
        (address t2,, PoolKey memory k2) = launchDefault(creatorB, w);
        vm.prank(trader1);
        uint256 viaEth = r.buyAndShield{value: 1 ether}(_buy(k1, t1, 1 ether, trader1));
        vm.startPrank(trader2);
        WETH(payable(w)).deposit{value: 1 ether}();
        IERC20(w).approve(address(r), 1 ether);
        uint256 viaWeth = r.buyAndShield(_buy(k2, t2, 1 ether, trader2));
        vm.stopPrank();
        assertEq(viaEth, viaWeth, "paying in ETH changes nothing but the wrapping");
    }

    function test_buyAndShield_wethPool_rejections() public {
        (address w, ShieldRouter r) = _wethSetup();
        (address t,, PoolKey memory k) = launchDefault(creatorA, w);
        // ETH that does not match the budget
        vm.prank(trader1);
        vm.expectRevert(abi.encodeWithSelector(ShieldRouter.InvalidValue.selector, 1 ether, 0.5 ether));
        r.buyAndShield{value: 0.5 ether}(_buy(k, t, 1 ether, trader1));
        // a router that does not know WETH takes no ETH for a WETH pool
        vm.prank(trader1);
        vm.expectRevert(abi.encodeWithSelector(ShieldRouter.InvalidValue.selector, 0, 1 ether));
        router.buyAndShield{value: 1 ether}(_buy(k, t, 1 ether, trader1));
        // nobody but WETH sends it ETH
        vm.prank(trader1);
        (bool ok,) = address(r).call{value: 1}("");
        assertFalse(ok, "plain ETH refused");
    }

    function testFuzz_buyAndShield_nothingRests(uint256 amountIn) public {
        amountIn = bound(amountIn, 1e12, 50 ether);
        (address t,, PoolKey memory k) = launchDefault(creatorA, NATIVE);
        vm.prank(trader1);
        uint256 out = router.buyAndShield{value: amountIn}(_buy(k, t, amountIn, trader1));
        assertEq(IERC20(t).balanceOf(vault), out);
        assertEq(IERC20(t).balanceOf(address(router)), 0);
        assertEq(address(router).balance, 0);
        assertEq(MockWrapper(wrappers.getWrapper(t)).wrappedOf(trader1), out);
    }
}
