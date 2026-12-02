// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {LaunchBase} from "./LaunchBase.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";

import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {LaunchToken} from "../../src/launchpad/LaunchToken.sol";
import {Dividend} from "../../src/launchpad/Dividend.sol";
import {DividendClaimHelper} from "../../src/launchpad/DividendClaimHelper.sol";
import {IDividendClaimHelper} from "../../src/launchpad/interfaces/IDividendClaimHelper.sol";
import {FeeEscrow} from "../../src/launchpad/FeeEscrow.sol";

contract DividendTest is LaunchBase {
    uint256 internal constant MAGNITUDE = 2 ** 128;

    address internal token;
    PoolId internal poolId;
    PoolKey internal key;
    Dividend internal d;
    address internal trader3 = makeAddr("trader3");

    function setUp() public override {
        super.setUp();
        (token, poolId, key) = _launchDividendPool(creatorA, NATIVE, MIN_DIVIDEND_HOLDING);
        d = Dividend(payable(poolCfg(poolId).dividend));
        vm.deal(trader3, 1000 ether);
    }

    function _launchDividendPool(address launcher, address quote, uint256 minHolding)
        internal
        returns (address t, PoolId id, PoolKey memory k)
    {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(quote);
        p.taxConfiguration = taxConfig(5 * PCT, 5 * PCT, 50 * PCT, 0, 50 * PCT, 0, minHolding);
        return launch(launcher, p);
    }

    /// @dev Dividend share of a 1-unit-of-quote exact-in buy at 5% tax: fee 5%, protocol 0.5%, remainder split 50/50.
    function dividendShareOf(uint256 amountIn) internal pure returns (uint256) {
        uint256 fee = amountIn * 5 / 100;
        uint256 protocol = fee / 10;
        uint256 remaining = fee - protocol;
        uint256 creator = remaining / 2; // creatorRate == dividendRate, creator computed first (floor)
        return remaining - creator;
    }

    function share(address holder) internal view returns (uint256 s) {
        (s,,) = d.userInfo(holder);
    }

    function debt(address holder) internal view returns (uint256 r) {
        (, r,) = d.userInfo(holder);
    }

    // ============================================================
    //                        BINDING
    // ============================================================

    function test_clone_boundToToken() public view {
        assertTrue(address(d) != address(0));
        assertEq(d.taxToken(), token);
        assertEq(d.owner(), address(factory));
        assertEq(d.hook(), address(hook));
        assertEq(address(d.feeEscrow()), address(escrow));
        assertEq(address(d.poolManager()), address(poolManager));
        assertEq(d.quoteToken(), NATIVE);
        assertEq(d.rewardToken(), address(weth));
        assertEq(d.wrappedNative(), address(weth));
        assertEq(d.claimHelper(), address(claimHelper));
        assertEq(d.minimumDividendHolding(), MIN_DIVIDEND_HOLDING);
        assertTrue(hook.isDividendContract(address(d)));
        assertEq(factory.dividendOf(token), address(d));
        assertEq(LaunchToken(token).dividend(), address(d));
        assertTrue(LaunchToken(token).dividendsEnabled());
        assertEq(d.totalShares(), 0);
        // mandatory exclusions
        address[9] memory mandatory = [
            address(0),
            BURN_SINK,
            address(d),
            token,
            address(factory),
            address(hook),
            address(escrow),
            address(poolManager),
            address(claimHelper)
        ];
        for (uint256 i; i < mandatory.length; ++i) {
            assertTrue(d.excludedFromDividends(mandatory[i]), "excluded");
            assertTrue(d.mandatoryExclusion(mandatory[i]), "mandatory");
        }
        assertFalse(d.excludedFromDividends(trader1));
    }

    function test_clone_addressIsPredicted() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(address(quote6));
        p.taxConfiguration = taxConfig(5 * PCT, 5 * PCT, 50 * PCT, 0, 50 * PCT, 0, MIN_DIVIDEND_HOLDING);
        (bytes32 salt,) = mineCreatorSalt(creatorB, p);
        p.creatorSalt = salt;
        address predicted = dividendDeployer.predictDividendAddress(keccak256(abi.encode(creatorB, salt)));
        vm.prank(creatorB);
        (, PoolId id) = factory.createLaunch(p);
        assertEq(poolCfg(id).dividend, predicted);
        assertEq(Dividend(payable(predicted)).rewardToken(), address(quote6), "ERC20 quote pays in the quote itself");
    }

    function test_noDividendLaunch_hasNoTracker() public {
        (address plain, PoolId id,) = launchDefault(creatorB, NATIVE);
        assertEq(poolCfg(id).dividend, address(0));
        assertEq(factory.dividendOf(plain), address(0));
        assertFalse(LaunchToken(plain).dividendsEnabled());
        address[] memory acc = new address[](1);
        acc[0] = trader1;
        vm.expectRevert(LaunchFactoryCore.DividendsDisabled.selector);
        factory.setLaunchDividendExclusions(plain, acc, true);
        vm.expectRevert(LaunchToken.InvalidConfig.selector);
        vm.prank(address(factory));
        LaunchToken(plain).initializeDividend(address(d));
    }

    // ============================================================
    //                        SHARES
    // ============================================================

    function test_firstFeeRedirectedToProtocol_whenNoShares() public {
        uint256 protocolBefore = escrow.owed(protocolRecipient, NATIVE);
        uint256 expectedDividend = dividendShareOf(1 ether);
        vm.expectEmit(address(hook));
        emit LaunchHook.DividendTaxRedirected(poolId, protocolRecipient, NATIVE, expectedDividend);
        buyExactIn(key, trader1, 1 ether);
        assertEq(escrow.owed(address(d), NATIVE), 0, "nothing for the tracker");
        assertEq(escrow.owed(protocolRecipient, NATIVE) - protocolBefore, 0.005 ether + expectedDividend);
        assertEq(d.totalDividendsAllocated(), 0);
        // the buyer now holds shares
        uint256 bal = IERC20(token).balanceOf(trader1);
        assertGt(bal, MIN_DIVIDEND_HOLDING);
        assertEq(share(trader1), bal);
        assertEq(d.totalShares(), bal);
        assertEq(debt(trader1), 0);
    }

    function test_sharesFollowTransfers_minimumFloor() public {
        buyExactIn(key, trader1, 1 ether);
        uint256 bal = IERC20(token).balanceOf(trader1);

        // below the floor: no share
        vm.prank(trader1);
        IERC20(token).transfer(trader2, MIN_DIVIDEND_HOLDING - 1);
        assertEq(share(trader2), 0);
        assertEq(share(trader1), bal - (MIN_DIVIDEND_HOLDING - 1));
        assertEq(d.totalShares(), bal - (MIN_DIVIDEND_HOLDING - 1));

        // exactly the floor counts
        vm.expectEmit(address(d));
        emit Dividend.DividendShareChanged(token, trader2, MIN_DIVIDEND_HOLDING, bal);
        vm.prank(trader1);
        IERC20(token).transfer(trader2, 1);
        assertEq(share(trader2), MIN_DIVIDEND_HOLDING);
        assertEq(d.totalShares(), bal);

        // trader1 drops below the floor: share goes to zero, not to the raw balance
        uint256 keep = MIN_DIVIDEND_HOLDING - 1;
        uint256 moveOut = IERC20(token).balanceOf(trader1) - keep;
        vm.prank(trader1);
        IERC20(token).transfer(trader3, moveOut);
        assertEq(share(trader1), 0);
        assertEq(IERC20(token).balanceOf(trader1), keep);
        assertEq(share(trader3), bal - MIN_DIVIDEND_HOLDING - keep);
        assertEq(d.totalShares(), share(trader2) + share(trader3));

        // self-transfer is harmless
        vm.prank(trader3);
        IERC20(token).transfer(trader3, 5);
        assertEq(share(trader3), bal - MIN_DIVIDEND_HOLDING - keep);
    }

    function test_exclusions_viaFactory_ownerAndCreatorAdmin() public {
        buyExactIn(key, trader1, 1 ether);
        buyExactIn(key, trader2, 1 ether);
        uint256 s1 = share(trader1);
        uint256 s2 = share(trader2);
        address[] memory acc = new address[](1);
        acc[0] = trader2;

        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotOwnerOrCreatorAdmin.selector);
        factory.setLaunchDividendExclusions(token, acc, true);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.NotOwnerOrCreatorAdmin.selector);
        factory.setLaunchDividendExclusions(token, acc, true);

        vm.expectEmit(address(d));
        emit Dividend.DividendAddressExcluded(token, trader2);
        factory.setLaunchDividendExclusions(token, acc, true);
        assertTrue(d.excludedFromDividends(trader2));
        assertFalse(d.mandatoryExclusion(trader2));
        assertEq(share(trader2), 0);
        assertEq(d.totalShares(), s1);
        // transfers while excluded do not create shares
        vm.prank(trader1);
        IERC20(token).transfer(trader2, MIN_DIVIDEND_HOLDING);
        assertEq(share(trader2), 0);

        vm.expectRevert(Dividend.AlreadyExcluded.selector);
        factory.setLaunchDividendExclusions(token, acc, true);

        // creatorAdmin may administer too
        factory.transferCreatorAdmin(stranger);
        vm.prank(stranger);
        factory.acceptCreatorAdmin();
        vm.prank(stranger);
        factory.setLaunchDividendExclusions(token, acc, false);
        assertFalse(d.excludedFromDividends(trader2));
        assertEq(share(trader2), s2 + MIN_DIVIDEND_HOLDING, "refreshed from the live balance");
        vm.expectRevert(Dividend.NotExcluded.selector);
        factory.setLaunchDividendExclusions(token, acc, false);

        // mandatory exclusions cannot be lifted, batch bounds enforced
        acc[0] = address(hook);
        vm.expectRevert(Dividend.MandatoryExclusion.selector);
        factory.setLaunchDividendExclusions(token, acc, false);
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        factory.setLaunchDividendExclusions(token, new address[](0), true);
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        factory.setLaunchDividendExclusions(token, new address[](65), true);
    }

    function test_defaultExclusions_appliedToNewTrackers() public {
        factory.setDefaultDividendExclusion(trader2, true);
        factory.setDefaultDividendExclusion(trader3, true);
        address[] memory list = factory.defaultDividendExclusions();
        assertEq(list.length, 2);
        (,, PoolKey memory k2) = _launchDividendPool(creatorB, NATIVE, MIN_DIVIDEND_HOLDING);
        Dividend d2 = Dividend(payable(poolCfg(k2.toId()).dividend));
        assertTrue(d2.excludedFromDividends(trader2));
        assertFalse(d2.mandatoryExclusion(trader2));
        assertFalse(d.excludedFromDividends(trader2), "existing trackers unaffected");
        buyExactIn(k2, trader2, 1 ether);
        assertEq(d2.totalShares(), 0, "excluded buyer earns no shares");
        // the exclusion can be lifted per launch
        address[] memory acc = new address[](1);
        acc[0] = trader2;
        factory.setLaunchDividendExclusions(tokenOf(k2), acc, false);
        assertEq(d2.totalShares(), IERC20(tokenOf(k2)).balanceOf(trader2));
    }

    // ============================================================
    //                        ALLOCATION MATH
    // ============================================================

    function test_allocation_multipleHoldersAndFeeEvents() public {
        buyExactIn(key, trader1, 1 ether); // redirected (no shares yet)
        uint256 s1 = share(trader1);

        // fee event #1: only trader1 holds
        uint256 d2 = dividendShareOf(2 ether);
        uint256 mdps1 = Math.mulDiv(d2, MAGNITUDE, s1);
        vm.expectEmit(address(d));
        emit Dividend.DividendFeeAccrued(token, d2, d2);
        vm.expectEmit(address(d));
        emit Dividend.DividendsAllocated(token, d2, mdps1);
        vm.expectEmit(address(hook));
        emit LaunchHook.DividendTaxCredited(poolId, address(d), NATIVE, d2);
        buyExactIn(key, trader2, 2 ether);
        uint256 s2 = share(trader2);
        assertEq(d.getMagnifiedDividendPerShare(), mdps1);
        assertEq(debt(trader2), Math.mulDiv(s2, mdps1, MAGNITUDE, Math.Rounding.Ceil), "reward debt at entry");
        assertEq(d.withdrawableDividendOf(trader2), 0, "late holder earns nothing from earlier fees");
        assertEq(d.withdrawableDividendOf(trader1), Math.mulDiv(s1, mdps1, MAGNITUDE));

        // fee event #2: trader1 and trader2 hold
        uint256 d3 = dividendShareOf(3 ether);
        uint256 mdps2 = mdps1 + Math.mulDiv(d3, MAGNITUDE, s1 + s2);
        buyExactIn(key, trader3, 3 ether);
        assertEq(d.getMagnifiedDividendPerShare(), mdps2);
        assertEq(d.totalDividendsAllocated(), d2 + d3);
        assertEq(d.totalDividendFeesAccrued(), d2 + d3);
        assertEq(d.pendingDividendFunding(), d2 + d3, "sits in the escrow until someone withdraws");
        assertEq(d.availableRewardBacking(), d2 + d3);
        assertEq(d.requiredRewardBacking(), d2 + d3);
        assertEq(d.rewardBackingDeficit(), 0);

        uint256 w1 = Math.mulDiv(s1, mdps2, MAGNITUDE);
        uint256 w2 = Math.mulDiv(s2, mdps2, MAGNITUDE) - debt(trader2);
        assertEq(d.withdrawableDividendOf(trader1), w1);
        assertEq(d.withdrawableDividendOf(trader2), w2);
        assertEq(d.withdrawableDividendOf(trader3), 0);
        assertLe(w1 + w2, d2 + d3, "never over-allocated");
        assertGe(w1 + w2 + 2, d2 + d3, "rounding only");

        // trader1 moves tokens: accrued earnings are settled into pendingBalance, debt reset at the new share
        vm.prank(trader1);
        IERC20(token).transfer(trader3, s1 / 2);
        (uint256 newShare, uint256 newDebt, uint256 pending) = d.userInfo(trader1);
        assertEq(newShare, s1 - s1 / 2);
        assertEq(pending, w1);
        assertEq(newDebt, Math.mulDiv(newShare, mdps2, MAGNITUDE, Math.Rounding.Ceil));
        assertEq(d.withdrawableDividendOf(trader1), w1, "entitlement preserved across the transfer");
        assertEq(d.accumulativeDividendOf(trader1), w1);
    }

    function testFuzz_allocation_sumNeverExceedsAllocated(uint96 buy1, uint96 buy2, uint96 buy3) public {
        uint256 b1 = bound(buy1, 0.01 ether, 20 ether);
        uint256 b2 = bound(buy2, 0.01 ether, 20 ether);
        uint256 b3 = bound(buy3, 0.01 ether, 20 ether);
        buyExactIn(key, trader1, b1);
        buyExactIn(key, trader2, b2);
        buyExactIn(key, trader3, b3);
        approveToken(trader1, token);
        sellExactIn(key, trader1, IERC20(token).balanceOf(trader1) / 2);
        uint256 total =
            d.withdrawableDividendOf(trader1) + d.withdrawableDividendOf(trader2) + d.withdrawableDividendOf(trader3);
        assertLe(total, d.totalDividendsAllocated(), "never over-allocated");
        // floor on accrual and ceil on debt lose at most 1 wei per holder per share change / allocation
        assertGe(total + 32, d.totalDividendsAllocated(), "rounding dust only");
        assertEq(d.totalDividendsAllocated(), escrow.owed(address(d), NATIVE));
        assertEq(d.totalShares(), share(trader1) + share(trader2) + share(trader3));
    }

    // ============================================================
    //                        WITHDRAWALS
    // ============================================================

    function test_withdraw_nativeQuote_unwrapsToEth() public {
        buyExactIn(key, trader1, 1 ether);
        buyExactIn(key, trader2, 2 ether);
        buyExactIn(key, trader3, 1 ether); // so trader2 has earnings too
        uint256 owedToTracker = escrow.owed(address(d), NATIVE);
        uint256 amount = d.withdrawableDividendOf(trader1);
        assertGt(amount, 0);
        uint256 before = trader1.balance;

        vm.expectEmit(address(escrow));
        emit FeeEscrow.Claimed(address(d), NATIVE, address(d), owedToTracker);
        vm.expectEmit(address(d));
        emit Dividend.DividendPaid(token, trader1, trader1, amount);
        vm.prank(trader1);
        assertTrue(d.withdrawDividends());

        assertEq(trader1.balance - before, amount, "paid in ETH");
        assertEq(d.withdrawableDividendOf(trader1), 0);
        assertEq(d.withdrawnDividends(trader1), amount);
        assertEq(d.totalDividendsWithdrawn(), amount);
        assertEq(escrow.owed(address(d), NATIVE), 0, "the tracker pulled its whole escrow balance");
        assertEq(weth.balanceOf(address(d)), 0, "wrapped exactly what was paid, then unwrapped it");
        assertEq(address(d).balance, owedToTracker - amount, "rest kept as native backing");
        assertEq(d.rewardBackingDeficit(), 0);
        vm.prank(trader1);
        assertFalse(d.withdrawDividends(), "nothing left");
        // backing is already on hand for later claims: no escrow pull needed
        uint256 amount2 = d.withdrawableDividendOf(trader2);
        assertGt(amount2, 0);
        vm.prank(trader2);
        assertTrue(d.withdrawDividends());
        assertEq(address(d).balance, owedToTracker - amount - amount2);
    }

    function test_withdrawFor_wethPayout_andAuthorization() public {
        buyExactIn(key, trader1, 1 ether);
        buyExactIn(key, trader2, 2 ether);
        uint256 amount = d.withdrawableDividendOf(trader1);
        vm.prank(stranger);
        vm.expectRevert(Dividend.Unauthorized.selector);
        d.withdrawDividendsFor(trader1, true);
        uint256 ethBefore = trader1.balance;
        vm.prank(trader1);
        assertTrue(d.withdrawDividendsFor(trader1, false));
        assertEq(weth.balanceOf(trader1), amount, "paid in WETH when not unwrapping");
        assertEq(trader1.balance, ethBefore);
    }

    function test_receiverRedirect() public {
        buyExactIn(key, trader1, 1 ether);
        buyExactIn(key, trader2, 2 ether);
        address receiver = makeAddr("receiver");
        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotOwnerOrCreatorAdmin.selector);
        factory.setLaunchDividendReceiver(token, trader1, receiver);
        vm.expectEmit(address(d));
        emit Dividend.DividendReceiverSet(token, trader1, receiver, address(0));
        factory.setLaunchDividendReceiver(token, trader1, receiver);
        assertEq(d.receiverOf(trader1), receiver);
        uint256 amount = d.withdrawableDividendOf(trader1);
        vm.prank(trader1);
        d.withdrawDividends();
        assertEq(receiver.balance, amount);
        factory.setLaunchDividendReceiver(token, trader1, address(0));
        assertEq(d.receiverOf(trader1), trader1);
    }

    function test_excludedHolder_cannotWithdraw_untilUnexcluded() public {
        buyExactIn(key, trader1, 1 ether);
        buyExactIn(key, trader2, 2 ether);
        uint256 amount = d.withdrawableDividendOf(trader1);
        address[] memory acc = new address[](1);
        acc[0] = trader1;
        factory.setLaunchDividendExclusions(token, acc, true);
        assertEq(d.withdrawableDividendOf(trader1), amount, "entitlement recorded, not forfeited");
        vm.prank(trader1);
        assertFalse(d.withdrawDividends());
        factory.setLaunchDividendExclusions(token, acc, false);
        vm.prank(trader1);
        assertTrue(d.withdrawDividends());
        assertEq(trader1.balance >= amount, true);
    }

    function test_claimHelper_batchAcrossLaunches() public {
        (address tokenB, PoolId idB, PoolKey memory keyB) =
            _launchDividendPool(creatorB, address(quote6), MIN_DIVIDEND_HOLDING);
        Dividend dB = Dividend(payable(poolCfg(idB).dividend));
        fundQuote(trader1, address(quote6), 100_000e6);
        fundQuote(trader2, address(quote6), 100_000e6);
        buyExactIn(key, trader1, 1 ether);
        buyExactIn(key, trader2, 2 ether);
        buyExactIn(keyB, trader1, 1000e6);
        buyExactIn(keyB, trader2, 2000e6);
        uint256 wA = d.withdrawableDividendOf(trader1);
        uint256 wB = dB.withdrawableDividendOf(trader1);
        assertGt(wA, 0);
        assertGt(wB, 0);

        IDividendClaimHelper.Claim[] memory claims = new IDividendClaimHelper.Claim[](2);
        claims[0] = IDividendClaimHelper.Claim(token, true);
        claims[1] = IDividendClaimHelper.Claim(tokenB, true);
        uint256 ethBefore = trader1.balance;
        vm.expectEmit(address(claimHelper));
        emit DividendClaimHelper.DividendsClaimed(trader1, 2, 2);
        vm.prank(trader1);
        (uint256 paidCount, bool[] memory paid) = claimHelper.claimDividends(claims);
        assertEq(paidCount, 2);
        assertTrue(paid[0] && paid[1]);
        assertEq(trader1.balance - ethBefore, wA);
        assertEq(quote6.balanceOf(trader1), 100_000e6 - 1000e6 + wB, "ERC20 quote paid as-is");

        // second pass: nothing to pay
        vm.prank(trader1);
        (paidCount, paid) = claimHelper.claimDividends(claims);
        assertEq(paidCount, 0);
        assertFalse(paid[0] || paid[1]);

        // validation
        claims[1] = IDividendClaimHelper.Claim(token, false);
        vm.prank(trader1);
        vm.expectRevert(abi.encodeWithSelector(DividendClaimHelper.DuplicateToken.selector, token));
        claimHelper.claimDividends(claims);
        (address plain,,) = launchDefault(creatorB, NATIVE);
        claims[1] = IDividendClaimHelper.Claim(plain, false);
        vm.prank(trader1);
        vm.expectRevert(abi.encodeWithSelector(DividendClaimHelper.InvalidDividend.selector, plain));
        claimHelper.claimDividends(claims);
        claims[1] = IDividendClaimHelper.Claim(address(0xBEEF), false);
        vm.prank(trader1);
        vm.expectRevert(LaunchFactoryCore.UnknownLaunchToken.selector);
        claimHelper.claimDividends(claims);
        vm.expectRevert(DividendClaimHelper.InvalidBatch.selector);
        claimHelper.claimDividends(new IDividendClaimHelper.Claim[](0));
        vm.expectRevert(DividendClaimHelper.InvalidBatch.selector);
        claimHelper.claimDividends(new IDividendClaimHelper.Claim[](65));
        assertEq(claimHelper.factory(), address(factory));
        assertEq(claimHelper.hook(), address(hook));
    }

    function test_erc20Quote_withdrawPaysQuote() public {
        (address tokenB, PoolId idB, PoolKey memory keyB) =
            _launchDividendPool(creatorB, address(quote6), MIN_DIVIDEND_HOLDING);
        Dividend dB = Dividend(payable(poolCfg(idB).dividend));
        fundQuote(trader1, address(quote6), 100_000e6);
        fundQuote(trader2, address(quote6), 100_000e6);
        buyExactIn(keyB, trader1, 1000e6);
        buyExactIn(keyB, trader2, 2000e6);
        uint256 w = dB.withdrawableDividendOf(trader1);
        uint256 before = quote6.balanceOf(trader1);
        vm.prank(trader1);
        assertTrue(dB.withdrawDividendsFor(trader1, true)); // unwrap flag is irrelevant for ERC20 quotes
        assertEq(quote6.balanceOf(trader1) - before, w);
        assertEq(escrow.owed(address(dB), address(quote6)), 0);
        assertEq(IERC20(tokenB).balanceOf(address(dB)), 0);
    }

    // ============================================================
    //                        ADMIN: REFRESH / EMERGENCY / DEPOSITS
    // ============================================================

    function test_refreshShares() public {
        buyExactIn(key, trader1, 1 ether);
        address[] memory holders = new address[](2);
        holders[0] = trader1;
        holders[1] = trader2;
        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotOwnerOrCreatorAdmin.selector);
        factory.refreshLaunchDividendShares(token, holders);
        factory.refreshLaunchDividendShares(token, holders);
        assertEq(share(trader1), IERC20(token).balanceOf(trader1));
        assertEq(share(trader2), 0);
        vm.expectRevert(Dividend.InvalidBatch.selector);
        factory.refreshLaunchDividendShares(token, new address[](65));
    }

    function test_emergencyWithdraw_assets() public {
        buyExactIn(key, trader1, 1 ether);
        buyExactIn(key, trader2, 2 ether);
        buyExactIn(key, trader3, 1 ether);
        address recipient = makeAddr("rescue");
        // after one withdrawal the tracker holds the rest of its pulled escrow balance as native backing
        vm.prank(trader1);
        d.withdrawDividends();
        uint256 ethHeld = address(d).balance;
        assertGt(ethHeld, 0);
        weth.deposit{value: 1 ether}();
        weth.transfer(address(d), 1 ether); // some WETH too

        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotOwnerOrCreatorAdmin.selector);
        factory.emergencyWithdrawDividendAssets(token, address(weth), 0, recipient);
        vm.expectRevert(Dividend.InvalidConfiguration.selector);
        factory.emergencyWithdrawDividendAssets(token, address(weth), 0, address(0));
        vm.expectRevert(Dividend.InsufficientAssetBalance.selector);
        factory.emergencyWithdrawDividendAssets(token, address(weth), 1 ether + 1, recipient);
        vm.expectRevert(Dividend.InsufficientAssetBalance.selector);
        factory.emergencyWithdrawDividendAssets(token, NATIVE, ethHeld + 1, recipient);

        vm.expectEmit(address(d));
        emit Dividend.EmergencyWithdrawal(address(weth), recipient, 1 ether);
        factory.emergencyWithdrawDividendAssets(token, address(weth), 0, recipient);
        assertEq(weth.balanceOf(recipient), 1 ether);
        assertEq(d.rewardBackingDeficit(), 0, "the WETH gift was not backing");
        vm.expectEmit(address(d));
        emit Dividend.EmergencyWithdrawal(NATIVE, recipient, ethHeld);
        factory.emergencyWithdrawDividendAssets(token, NATIVE, 0, recipient);
        assertEq(recipient.balance, ethHeld);
        assertEq(address(d).balance, 0);

        // backing was removed deliberately: entitlements stay recorded and the deficit shows
        assertGt(d.rewardBackingDeficit(), 0);
        uint256 owedToTrader2 = d.withdrawableDividendOf(trader2);
        assertGt(owedToTrader2, 0);
        vm.prank(trader2);
        vm.expectRevert(abi.encodeWithSelector(Dividend.InsufficientRewardBacking.selector, owedToTrader2, 0));
        d.withdrawDividends();
        // replenishing the backing restores withdrawals without creating new entitlements
        uint256 allocatedBefore = d.totalDividendsAllocated();
        weth.deposit{value: owedToTrader2}();
        weth.approve(address(d), owedToTrader2);
        assertEq(d.replenishBacking(owedToTrader2), owedToTrader2);
        assertEq(d.totalBackingReplenished(), owedToTrader2);
        assertEq(d.totalDividendsAllocated(), allocatedBefore);
        assertEq(d.withdrawableDividendOf(trader2), owedToTrader2);
        vm.prank(trader2);
        assertTrue(d.withdrawDividends());
        assertEq(d.replenishBacking(0), 0);
    }

    function test_emergencyWithdraw_taxToken_keepsSharesConsistent() public {
        buyExactIn(key, trader1, 1 ether);
        buyExactIn(key, trader2, 2 ether);
        uint256 amount = MIN_DIVIDEND_HOLDING * 3;
        vm.prank(trader1);
        IERC20(token).transfer(address(d), amount); // the tracker is excluded, so no share for it
        assertEq(share(address(d)), 0);
        uint256 recipientBefore = IERC20(token).balanceOf(trader3);
        factory.emergencyWithdrawDividendAssets(token, token, amount, trader3);
        assertEq(IERC20(token).balanceOf(trader3) - recipientBefore, amount);
        assertEq(share(trader3), amount, "recipient share updated through the guarded callback");
        assertEq(IERC20(token).balanceOf(address(d)), 0);
        // the tracker can also keep tokens for itself (single callback path)
        vm.prank(trader2);
        IERC20(token).transfer(address(d), amount);
        factory.emergencyWithdrawDividendAssets(token, token, amount, address(d));
        assertEq(IERC20(token).balanceOf(address(d)), amount);
    }

    function test_depositDividends_voluntary() public {
        // no shares yet: deposit is refused (returns false, nothing moved)
        weth.deposit{value: 2 ether}();
        weth.approve(address(d), type(uint256).max);
        assertFalse(d.depositDividends(1 ether));
        assertEq(weth.balanceOf(address(d)), 0);

        buyExactIn(key, trader1, 1 ether);
        uint256 s1 = share(trader1);
        vm.expectEmit(address(d));
        emit Dividend.VoluntaryDividendDeposited(address(this), 1 ether);
        assertTrue(d.depositDividends(1 ether));
        assertEq(d.getMagnifiedDividendPerShare(), Math.mulDiv(1 ether, MAGNITUDE, s1));
        assertEq(d.withdrawableDividendOf(trader1), Math.mulDiv(s1, d.getMagnifiedDividendPerShare(), MAGNITUDE));
        assertFalse(d.depositDividends(0));
        uint256 before = trader1.balance;
        vm.prank(trader1);
        d.withdrawDividends();
        assertApproxEqAbs(trader1.balance - before, 1 ether, 1);
    }

    // ============================================================
    //                        ACCESS
    // ============================================================

    function test_directCallsGated() public {
        vm.prank(stranger);
        vm.expectRevert(Dividend.Unauthorized.selector);
        d.notifyDividendFee(1);
        vm.prank(address(hook));
        vm.expectRevert(Dividend.NoEligibleDividendShares.selector);
        d.notifyDividendFee(1);
        vm.prank(stranger);
        vm.expectRevert(Dividend.Unauthorized.selector);
        d.setShare(stranger, 1);
        vm.prank(stranger);
        vm.expectRevert(Dividend.Unauthorized.selector);
        d.excludeAddress(trader1);
        vm.prank(stranger);
        vm.expectRevert(Dividend.Unauthorized.selector);
        d.emergencyWithdraw(NATIVE, 0, stranger);
        vm.prank(creatorA);
        vm.expectRevert(Dividend.Unauthorized.selector);
        d.setDividendReceiver(trader1, trader2);

        Dividend.Initialization memory init;
        init.factory = address(factory);
        vm.prank(address(factory));
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        d.initialize(init);
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        dividendImpl.initialize(init);
        // the token only accepts a tracker once
        vm.prank(address(factory));
        vm.expectRevert(LaunchToken.InvalidConfig.selector);
        LaunchToken(token).initializeDividend(address(d));
    }

    function test_constructor_requiresCode() public {
        vm.expectRevert(Dividend.InvalidConfiguration.selector);
        new Dividend(address(0), address(claimHelper));
        vm.expectRevert(Dividend.InvalidConfiguration.selector);
        new Dividend(stranger, address(claimHelper));
        vm.expectRevert(Dividend.InvalidConfiguration.selector);
        new Dividend(address(weth), stranger);
    }
}
