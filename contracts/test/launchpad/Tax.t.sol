// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {LaunchBase} from "./LaunchBase.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {FeeEscrow} from "../../src/launchpad/FeeEscrow.sol";
import {FeeMath} from "../../src/launchpad/FeeMath.sol";

contract TaxTest is LaunchBase {
    using PoolIdLibrary for PoolKey;

    // ETH-quoted pools, creator takes 100% of the post-protocol remainder, tax 1% / 5% / 10% on both sides
    PoolKey[3] internal ethKeys;
    PoolId[3] internal ethIds;
    address[3] internal ethTokens;
    uint32[3] internal taxes = [1 * PCT, 5 * PCT, 10 * PCT];

    // quote18 pool (token is currency0): buy 5% / sell 8%, creator 60% across 7 slots, burn 20%, integrator 20%
    PoolKey internal mixKey;
    PoolId internal mixId;
    address internal mixToken;
    LaunchHook.FeeSlotInput[] internal mixSlots;

    function setUp() public override {
        super.setUp();
        _launchEthPools();
        _launchMixPool();
        fundQuote(trader1, address(quote18), 1_000_000 ether);
        fundQuote(trader2, address(quote18), 1_000_000 ether);
    }

    function _launchEthPools() internal {
        for (uint256 i; i < 3; ++i) {
            LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
            p.taxConfiguration.buyTaxRate = taxes[i];
            p.taxConfiguration.sellTaxRate = taxes[i];
            (ethTokens[i], ethIds[i], ethKeys[i]) = launch(creatorA, p);
        }
    }

    function _launchMixPool() internal {
        uint16 total;
        for (uint256 i; i < 7; ++i) {
            uint16 w = i == 6 ? 10_000 - total : 1429;
            total += w;
            mixSlots.push(_mixSlot(i, w));
        }
        LaunchFactoryCore.LaunchParams memory m = defaultParams(address(quote18));
        m.taxConfiguration = taxConfig(5 * PCT, 8 * PCT, 60 * PCT, 20 * PCT, 0, 20 * PCT, 0);
        m.integratorFeeRecipient = integratorEOA;
        m.feeSlots = mixSlots;
        (mixToken, mixId, mixKey) = launch(creatorB, m);
    }

    function _mixSlot(uint256 i, uint16 w) internal returns (LaunchHook.FeeSlotInput memory slot) {
        slot.recipient = makeAddr(string.concat("mixRecipient", vm.toString(i)));
        slot.admin = makeAddr(string.concat("mixAdmin", vm.toString(i)));
        slot.relativeWeightBps = w;
    }

    // ============================================================
    //                        HELPERS
    // ============================================================

    struct Obs {
        PoolId poolId;
        bool buy;
        int256 amountSpecified;
        bool tokenIs0;
        BalanceDelta delta;
        int256 tokenDelta;
        int256 quoteDelta;
        uint256 poolTokenAbs;
        uint256 poolQuoteAbs;
        uint256 quoteFee;
        uint256 burnFee;
    }

    /// @dev The fee the hook must take, computed from the FeeMath formulas given the pool-level unspecified amount.
    function expectedFees(Obs memory o) internal view returns (uint256 quoteFee, uint256 burnFee) {
        FeeMath.Rates memory r = ratesFor(o.poolId, o.buy);
        bool exactOut = o.amountSpecified > 0;
        bool quoteIsSpecified = o.buy ? !exactOut : exactOut;
        uint256 specifiedRate = quoteIsSpecified ? r.quoteRate : r.burnRate;
        uint256 otherRate = quoteIsSpecified ? r.burnRate : r.quoteRate;
        uint256 specifiedFee = FeeMath.specifiedFee(abs(o.amountSpecified), specifiedRate, otherRate, exactOut);
        uint256 unspecifiedFee = FeeMath.unspecifiedFee(
            quoteIsSpecified ? o.poolTokenAbs : o.poolQuoteAbs, specifiedRate, otherRate, exactOut
        );
        (quoteFee, burnFee) = quoteIsSpecified ? (specifiedFee, unspecifiedFee) : (unspecifiedFee, specifiedFee);
    }

    struct Split {
        uint256 protocol;
        uint256 surcharge;
        uint256 creator;
        uint256 dividend;
        uint256 integrator;
    }

    function splitOf(uint256 quoteFee, FeeMath.Rates memory r) internal pure returns (Split memory sp) {
        (sp.protocol, sp.surcharge, sp.creator, sp.dividend, sp.integrator) = FeeMath.splitQuoteFee(quoteFee, r);
    }

    struct Snap {
        uint256 escrowQuoteClaims;
        uint256 escrowTokenClaims;
        uint256 protocolOwed;
        uint256 creatorOwed;
        uint256 burnOwed;
        uint256 integratorOwed;
        uint256 traderToken;
        uint256 traderQuote;
    }

    function snap(PoolKey memory key, address trader) internal view returns (Snap memory s) {
        address token = tokenOf(key);
        address quote = quoteOf(key);
        s.escrowQuoteClaims = claimsOf(quote, address(escrow));
        s.escrowTokenClaims = claimsOf(token, address(escrow));
        s.protocolOwed = escrow.owed(protocolRecipient, quote);
        s.creatorOwed = escrow.owed(creatorFeeA, quote);
        s.burnOwed = escrow.owed(BURN_SINK, token);
        s.integratorOwed = escrow.owed(integratorEOA, quote);
        s.traderToken = IERC20(token).balanceOf(trader);
        s.traderQuote = balanceOf(quote, trader);
    }

    /// @dev Run a swap and check every accounting identity against the formulas. Returns the fees taken.
    function checkSwap(PoolKey memory key, address trader, bool buy, int256 amountSpecified)
        internal
        returns (uint256 quoteFee, uint256 burnFee)
    {
        Obs memory o;
        o.poolId = key.toId();
        o.buy = buy;
        o.amountSpecified = amountSpecified;
        o.tokenIs0 = tokenIsCurrency0(key);
        Snap memory before = snap(key, trader);
        _observe(o, key, trader);
        Snap memory after_ = snap(key, trader);
        (o.quoteFee, o.burnFee) = expectedFees(o);

        // claims minted to the escrow equal the fees
        assertEq(after_.escrowQuoteClaims - before.escrowQuoteClaims, o.quoteFee, "quote claims");
        assertEq(after_.escrowTokenClaims - before.escrowTokenClaims, o.burnFee, "token claims");
        assertEq(after_.burnOwed - before.burnOwed, o.burnFee, "burn owed");
        _checkDeltas(o, before, after_);
        _checkSplit(o.poolId, buy, o.quoteFee, before, after_);
        return (o.quoteFee, o.burnFee);
    }

    function _observe(Obs memory o, PoolKey memory key, address trader) internal {
        (BalanceDelta delta, int256 pool0, int256 pool1) = swapAndCapture(key, trader, o.buy, o.amountSpecified, "");
        o.delta = delta;
        (o.tokenDelta, o.quoteDelta) = split(key, delta);
        o.poolTokenAbs = abs(o.tokenIs0 ? pool0 : pool1);
        o.poolQuoteAbs = abs(o.tokenIs0 ? pool1 : pool0);
    }

    /// @dev trader deltas = pool deltas +/- fees, and the specified leg is honoured exactly
    function _checkDeltas(Obs memory o, Snap memory before, Snap memory after_) internal pure {
        if (o.buy) {
            assertEq(abs(o.quoteDelta), o.poolQuoteAbs + o.quoteFee, "buy: quote paid = pool in + fee");
            assertEq(uint256(o.tokenDelta), o.poolTokenAbs - o.burnFee, "buy: tokens out = pool out - burn");
            assertEq(before.traderQuote - after_.traderQuote, abs(o.quoteDelta), "buy: quote balance");
            assertEq(after_.traderToken - before.traderToken, uint256(o.tokenDelta), "buy: token balance");
        } else {
            assertEq(abs(o.tokenDelta), o.poolTokenAbs + o.burnFee, "sell: tokens paid = pool in + burn");
            assertEq(uint256(o.quoteDelta), o.poolQuoteAbs - o.quoteFee, "sell: quote out = pool out - fee");
            assertEq(before.traderToken - after_.traderToken, abs(o.tokenDelta), "sell: token balance");
            assertEq(after_.traderQuote - before.traderQuote, uint256(o.quoteDelta), "sell: quote balance");
        }
        if (o.amountSpecified < 0) {
            assertEq(o.buy ? abs(o.quoteDelta) : abs(o.tokenDelta), abs(o.amountSpecified), "exact input honoured");
        } else {
            assertEq(o.buy ? uint256(o.tokenDelta) : uint256(o.quoteDelta), abs(o.amountSpecified), "exact output");
        }
    }

    function _checkSplit(PoolId poolId, bool buy, uint256 quoteFee, Snap memory before, Snap memory after_)
        internal
        view
    {
        Split memory sp = splitOf(quoteFee, ratesFor(poolId, buy));
        assertEq(sp.surcharge, 0, "no surcharge");
        assertEq(after_.protocolOwed - before.protocolOwed, sp.protocol, "protocol owed");
        assertEq(after_.integratorOwed - before.integratorOwed, sp.integrator, "integrator owed");
        if (hook.poolFeeSlots(poolId).length == 1) {
            assertEq(after_.creatorOwed - before.creatorOwed, sp.creator, "creator owed");
        }
    }

    // ============================================================
    //                        EXACT FORMULAS (explicit arithmetic)
    // ============================================================

    function test_buyExactIn_feeIsTaxShareOfInput() public {
        uint256 amountIn = 3 ether;
        for (uint256 i; i < 3; ++i) {
            (uint256 quoteFee, uint256 burnFee) = checkSwap(ethKeys[i], trader1, true, -int256(amountIn));
            // inclusive tax on the gross input: fee = amountIn * tax / 1e8
            assertEq(quoteFee, amountIn * taxes[i] / SCALE, "explicit buy fee");
            assertEq(burnFee, 0);
        }
    }

    function test_sellExactIn_feeIsTaxShareOfOutput() public {
        uint256 amountIn = 2 ether;
        for (uint256 i; i < 3; ++i) {
            buyExactIn(ethKeys[i], trader1, amountIn);
            approveToken(trader1, ethTokens[i]);
            uint256 tokens = IERC20(ethTokens[i]).balanceOf(trader1);
            Snap memory before = snap(ethKeys[i], trader1);
            (BalanceDelta delta, int256 pool0,) = swapAndCapture(ethKeys[i], trader1, false, -int256(tokens), "");
            // token is currency1 against ETH, so the quote leg is amount0
            uint256 poolQuoteOut = abs(pool0);
            uint256 expectedFee = poolQuoteOut * taxes[i] / SCALE;
            (, int256 quoteDelta) = split(ethKeys[i], delta);
            assertEq(uint256(quoteDelta), poolQuoteOut - expectedFee, "explicit sell fee");
            assertEq(claimsOf(NATIVE, address(escrow)) - before.escrowQuoteClaims, expectedFee);
        }
    }

    function test_buyExactOut_grossUpRoundsUp() public {
        uint256 tokensOut = 1_000_000e18;
        for (uint256 i; i < 3; ++i) {
            uint256 claimsBefore = claimsOf(NATIVE, address(escrow));
            (BalanceDelta delta, int256 pool0,) = swapAndCapture(ethKeys[i], trader1, true, int256(tokensOut), "");
            uint256 poolQuoteIn = abs(pool0); // token is currency1 against ETH
            uint256 q = uint256(taxes[i]) * 1e16;
            // the unspecified (quote) fee is ceil(poolIn * q / (1 - q)), so the trader pays poolIn + fee gross
            uint256 expectedFee = Math.mulDiv(poolQuoteIn, q, RATE_SCALE - q, Math.Rounding.Ceil);
            assertEq(claimsOf(NATIVE, address(escrow)) - claimsBefore, expectedFee, "explicit exact-out buy fee");
            (int256 tokenDelta, int256 quoteDelta) = split(ethKeys[i], delta);
            assertEq(uint256(tokenDelta), tokensOut, "exact output");
            assertEq(abs(quoteDelta), poolQuoteIn + expectedFee, "gross payment");
            assertEq(IERC20(ethTokens[i]).balanceOf(trader1), tokensOut, "token balance");
            // identical result through the generic checker on a second swap
            checkSwap(ethKeys[i], trader1, true, int256(tokensOut));
        }
    }

    function test_sellExactOut() public {
        for (uint256 i; i < 3; ++i) {
            buyExactIn(ethKeys[i], trader1, 5 ether);
            approveToken(trader1, ethTokens[i]);
            uint256 quoteBefore = trader1.balance;
            (uint256 quoteFee,) = checkSwap(ethKeys[i], trader1, false, int256(1 ether));
            assertEq(trader1.balance - quoteBefore, 1 ether, "exact quote out");
            // specified (quote) fee is ceil(Q * q / (1 - q - b)) with b = 0
            uint256 q = uint256(taxes[i]) * 1e16;
            assertEq(quoteFee, Math.mulDiv(1 ether, q, RATE_SCALE - q, Math.Rounding.Ceil), "explicit exact-out fee");
        }
    }

    // ============================================================
    //                        PROTOCOL FLOOR / CAP
    // ============================================================

    function test_protocolShare_floorAndCap() public {
        // 1%: 10% of tax = 0.1% < floor 0.5% → 0.5% of volume (half the fee)
        // 5%: 10% of tax = 0.5% == floor → 0.5% of volume (a tenth of the fee)
        // 10%: 10% of tax = 1% == cap → 1% of volume (a tenth of the fee)
        uint256[3] memory expectedProtocolRate = [uint256(5e21), 5e21, 1e22];
        uint256[3] memory expectedShareOfFee = [uint256(5000), 1000, 1000]; // in bps of the fee
        for (uint256 i; i < 3; ++i) {
            FeeMath.Rates memory r = ratesFor(ethIds[i], true);
            assertEq(r.protocolRate, expectedProtocolRate[i], "protocol rate");
            assertEq(r.quoteRate, uint256(taxes[i]) * 1e16, "quote rate");
            uint256 before = escrow.owed(protocolRecipient, NATIVE);
            (uint256 quoteFee,) = checkSwap(ethKeys[i], trader1, true, -int256(10 ether));
            assertEq(escrow.owed(protocolRecipient, NATIVE) - before, quoteFee * expectedShareOfFee[i] / 10_000);
            // explicit: protocol takes protocolRate of volume
            assertEq(escrow.owed(protocolRecipient, NATIVE) - before, 10 ether * expectedProtocolRate[i] / RATE_SCALE);
        }
        (FeeMath.Rates memory view_, bool restricted) = hook.effectiveFeeRates(ethIds[2], false);
        assertEq(view_.protocolRate, 1e22);
        assertFalse(restricted);
    }

    function test_protocolShare_capBindsBelowTenPercent() public {
        // new policy for future launches: cap the protocol at 0.8% of volume
        FeeMath.ProtocolFeeConfiguration memory cfg =
            FeeMath.ProtocolFeeConfiguration(PROTOCOL_SHARE, PROTOCOL_MIN, 800_000, protocolRecipient);
        factory.setProtocolFeeConfiguration(cfg);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.taxConfiguration.buyTaxRate = 10 * PCT;
        p.taxConfiguration.sellTaxRate = 10 * PCT;
        (, PoolId poolId, PoolKey memory key) = launch(creatorA, p);
        FeeMath.Rates memory r = ratesFor(poolId, true);
        assertEq(r.protocolRate, 8e21, "capped at 0.8%");
        assertEq(r.creatorRate, 1e23 - 8e21);
        uint256 before = escrow.owed(protocolRecipient, NATIVE);
        checkSwap(key, trader1, true, -int256(10 ether));
        assertEq(escrow.owed(protocolRecipient, NATIVE) - before, 0.08 ether);
        // existing pools keep their frozen protocol configuration
        assertEq(ratesFor(ethIds[2], true).protocolRate, 1e22);
    }

    // ============================================================
    //                        SPLITS
    // ============================================================

    function test_split_sevenSlotsRemainderToLast_burn_integrator() public {
        uint256 amountIn = 7 ether;
        uint256[7] memory before;
        for (uint256 i; i < 7; ++i) {
            before[i] = escrow.owed(mixSlots[i].recipient, address(quote18));
        }
        vm.expectEmit(true, true, true, false, address(hook));
        emit LaunchHook.BurnTaxCredited(mixId, mixToken, BURN_SINK, 0);
        (uint256 quoteFee, uint256 burnFee) = checkSwap(mixKey, trader1, true, -int256(amountIn));
        // quote fee = protocol floor (0.5%) + 80% of the post-protocol remainder (burn takes the other 20% in tokens)
        assertEq(quoteFee, amountIn * (5e21 + (5e22 - 5e21) * 80 / 100) / RATE_SCALE, "quote fee rate 4.1%");
        assertEq(quoteFee, 0.287 ether);
        assertGt(burnFee, 0);

        FeeMath.Rates memory r = ratesFor(mixId, true);
        // protocol floor 0.5% of volume, then 60/20 of the remaining tax
        assertEq(r.protocolRate, 5e21);
        uint256 remainderRate = 5e22 - 5e21;
        assertEq(r.creatorRate, remainderRate * 60 / 100);
        assertEq(r.burnRate, remainderRate * 20 / 100);
        assertEq(r.integratorRate, remainderRate * 20 / 100);
        assertEq(r.dividendRate, 0);
        assertEq(r.quoteRate, r.protocolRate + r.creatorRate + r.integratorRate);

        Split memory sp = splitOf(quoteFee, r);
        assertEq(sp.protocol, Math.mulDiv(quoteFee, r.protocolRate, r.quoteRate));
        assertEq(sp.integrator, Math.mulDiv(quoteFee - sp.protocol, r.integratorRate, r.creatorRate + r.integratorRate));
        assertEq(sp.creator, quoteFee - sp.protocol - sp.integrator, "creator absorbs rounding");
        _checkSlots(before, sp.creator);
        assertEq(escrow.owed(BURN_SINK, mixToken), burnFee);
        assertEq(claimsOf(mixToken, address(escrow)), burnFee);
    }

    function _checkSlots(uint256[7] memory before, uint256 creatorAmount) internal view {
        uint256 credited;
        for (uint256 i; i < 7; ++i) {
            uint256 got = escrow.owed(mixSlots[i].recipient, address(quote18)) - before[i];
            uint256 expected = i == 6 ? creatorAmount - credited : creatorAmount * 1429 / 10_000;
            assertEq(got, expected, "slot share");
            credited += got;
        }
        assertEq(credited, creatorAmount, "slots conserve the creator tax");
    }

    function test_split_dividendBucketAbsorbsRounding() public {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.taxConfiguration = taxConfig(5 * PCT, 5 * PCT, 30 * PCT, 0, 50 * PCT, 20 * PCT, MIN_DIVIDEND_HOLDING);
        p.integratorFeeRecipient = integratorEOA;
        (address token, PoolId poolId, PoolKey memory key) = launch(creatorA, p);
        address dividend = poolCfg(poolId).dividend;
        assertTrue(dividend != address(0));
        // a holder must exist for the dividend bucket to be credited (otherwise it is redirected to the protocol)
        buyExactIn(key, trader2, 1 ether);
        assertGt(IERC20(token).balanceOf(trader2), MIN_DIVIDEND_HOLDING);

        uint256[3] memory before =
            [escrow.owed(dividend, NATIVE), escrow.owed(creatorFeeA, NATIVE), escrow.owed(integratorEOA, NATIVE)];
        (uint256 quoteFee,) = checkSwap(key, trader1, true, -int256(3 ether));
        FeeMath.Rates memory r = ratesFor(poolId, true);
        Split memory sp = splitOf(quoteFee, r);
        uint256 alloc = r.creatorRate + r.dividendRate + r.integratorRate;
        assertEq(sp.creator, Math.mulDiv(quoteFee - sp.protocol, r.creatorRate, alloc));
        assertEq(sp.integrator, Math.mulDiv(quoteFee - sp.protocol, r.integratorRate, alloc));
        assertEq(sp.dividend, quoteFee - sp.protocol - sp.creator - sp.integrator);
        assertEq(escrow.owed(dividend, NATIVE) - before[0], sp.dividend, "dividend owed");
        assertEq(escrow.owed(creatorFeeA, NATIVE) - before[1], sp.creator, "creator owed");
        assertEq(escrow.owed(integratorEOA, NATIVE) - before[2], sp.integrator, "integrator owed");
    }

    function test_burn_exactOutBuy_and_sells() public {
        // buy exact-out on the burn pool: the specified (token) fee is grossed up and rounded up
        (uint256 quoteFee, uint256 burnFee) = checkSwap(mixKey, trader1, true, int256(2_000_000e18));
        FeeMath.Rates memory r = ratesFor(mixId, true);
        assertEq(
            burnFee,
            Math.mulDiv(2_000_000e18, r.burnRate, RATE_SCALE - r.burnRate - r.quoteRate, Math.Rounding.Ceil),
            "explicit exact-out burn fee"
        );
        assertGt(quoteFee, 0);
        // sells: exact-in (burn on the specified token input) and exact-out (burn grossed up on the pool's token input)
        approveToken(trader1, mixToken);
        (, uint256 burnIn) = checkSwap(mixKey, trader1, false, -int256(500_000e18));
        r = ratesFor(mixId, false);
        assertEq(burnIn, 500_000e18 * r.burnRate / RATE_SCALE, "explicit exact-in sell burn");
        // the pool only holds the quote paid in so far; asking for more than that would be a (rejected) partial fill
        uint256 quoteOut = quote18.balanceOf(address(poolManager)) / 4;
        (uint256 sellQuoteFee, uint256 burnOut) = checkSwap(mixKey, trader1, false, int256(quoteOut));
        assertEq(
            sellQuoteFee, Math.mulDiv(quoteOut, r.quoteRate, RATE_SCALE - r.quoteRate - r.burnRate, Math.Rounding.Ceil)
        );
        assertGt(burnOut, 0);
        // the sell side uses the 8% sell tax
        assertEq(r.quoteRate + r.burnRate, 8e22);
        // and asking for more quote than the single-sided band can give back is a partial fill, which is refused
        SwapParams memory tooMuch = swapParams(mixKey, false, int256(quote18.balanceOf(address(poolManager)) + 1));
        vm.prank(trader1);
        vm.expectRevert(hookRevert(IHooks.afterSwap.selector, LaunchHook.PartialFillUnsupported.selector));
        swapper.swap(mixKey, tooMuch, "");
    }

    // ============================================================
    //                        FUZZ
    // ============================================================

    function testFuzz_buyExactIn(uint256 amountIn, uint8 which) public {
        which = uint8(bound(which, 0, 3));
        amountIn = bound(amountIn, 1e9, 50 ether);
        PoolKey memory key = which == 3 ? mixKey : ethKeys[which];
        checkSwap(key, trader1, true, -int256(amountIn));
    }

    function testFuzz_buyExactOut(uint256 tokensOut, uint8 which) public {
        which = uint8(bound(which, 0, 3));
        tokensOut = bound(tokensOut, 1e15, 50_000_000e18);
        PoolKey memory key = which == 3 ? mixKey : ethKeys[which];
        checkSwap(key, trader1, true, int256(tokensOut));
    }

    function testFuzz_sellExactIn(uint256 buyIn, uint256 sellFraction, uint8 which) public {
        which = uint8(bound(which, 0, 3));
        buyIn = bound(buyIn, 1e12, 20 ether);
        sellFraction = bound(sellFraction, 1, 10_000);
        PoolKey memory key = which == 3 ? mixKey : ethKeys[which];
        address token = tokenOf(key);
        buyExactIn(key, trader1, buyIn);
        approveToken(trader1, token);
        uint256 tokens = IERC20(token).balanceOf(trader1) * sellFraction / 10_000;
        if (tokens == 0) return;
        checkSwap(key, trader1, false, -int256(tokens));
    }

    function testFuzz_sellExactOut(uint256 buyIn, uint256 outFraction, uint8 which) public {
        which = uint8(bound(which, 0, 3));
        buyIn = bound(buyIn, 1e12, 20 ether);
        outFraction = bound(outFraction, 1, 5000);
        PoolKey memory key = which == 3 ? mixKey : ethKeys[which];
        buyExactIn(key, trader1, buyIn);
        approveToken(trader1, tokenOf(key));
        uint256 quoteOut = buyIn * outFraction / 10_000;
        if (quoteOut == 0) return;
        checkSwap(key, trader1, false, int256(quoteOut));
    }

    /// @notice Direct fuzz of the fee library: conservation and bounds of the split for admitted configurations.
    function testFuzz_feeMath_splitConserves(
        uint256 amount,
        uint32 tax,
        uint32 creatorShare,
        uint32 burnShare,
        uint32 dividendShare
    ) public view {
        tax = uint32(bound(tax, MIN_TAX, MAX_TAX));
        creatorShare = uint32(bound(creatorShare, 0, SCALE));
        burnShare = uint32(bound(burnShare, 0, SCALE - creatorShare));
        dividendShare = uint32(bound(dividendShare, 0, SCALE - creatorShare - burnShare));
        uint32 integratorShare = uint32(SCALE) - creatorShare - burnShare - dividendShare;
        amount = bound(amount, 0, 1e30);
        FeeMath.TaxConfiguration memory tc =
            taxConfig(tax, tax, creatorShare, burnShare, dividendShare, integratorShare, 0);
        FeeMath.Rates memory r = FeeMath.rates(tax, basePolicy().protocolFeeConfiguration, tc, 0);
        assertEq(r.quoteRate + r.burnRate, uint256(tax) * 1e16, "rates sum to the tax");
        assertGe(r.protocolRate, 5e21, "protocol floor");
        assertLe(r.protocolRate, 1e22, "protocol cap");
        if (r.quoteRate == 0) return;
        (uint256 p, uint256 s, uint256 c, uint256 d, uint256 i) = FeeMath.splitQuoteFee(amount, r);
        assertEq(p + s + c + d + i, amount, "split conserves");
        assertEq(s, 0);
    }

    // ============================================================
    //                        EVENTS / FAILURES
    // ============================================================

    function test_tradeEvent_commentFromHookData() public {
        bytes32 comment = keccak256("hello");
        bytes memory hookData = abi.encode(bytes32(uint256(1)), comment);
        uint256 amountIn = 1 ether;
        vm.expectEmit(address(hook));
        emit LaunchHook.Trade(ethIds[1], address(swapper), address(0), NATIVE, amountIn * 5 * PCT / SCALE, comment);
        doSwap(ethKeys[1], trader1, true, -int256(amountIn), hookData);
    }

    function test_tradeEvent_shortHookDataHasNoComment() public {
        bytes memory hookData = new bytes(63);
        hookData[40] = 0xff;
        vm.expectEmit(address(hook));
        emit LaunchHook.Trade(
            ethIds[1], address(swapper), address(0), NATIVE, 1 ether * uint256(5 * PCT) / SCALE, bytes32(0)
        );
        doSwap(ethKeys[1], trader1, true, -int256(1 ether), hookData);
        // and with 96 bytes only [32:64] is read
        bytes memory longData = abi.encode(bytes32(uint256(7)), bytes32(uint256(9)), bytes32(uint256(11)));
        vm.expectEmit(address(hook));
        emit LaunchHook.Trade(
            ethIds[1], address(swapper), address(0), NATIVE, 1 ether * uint256(5 * PCT) / SCALE, bytes32(uint256(9))
        );
        doSwap(ethKeys[1], trader1, true, -int256(1 ether), longData);
    }

    function test_tradeEvent_emittedForZeroFee() public {
        // a 1 wei buy at 1% tax rounds to a zero fee; Trade is still emitted, nothing is credited
        uint256 before = claimsOf(NATIVE, address(escrow));
        vm.expectEmit(address(hook));
        emit LaunchHook.Trade(ethIds[0], address(swapper), address(0), NATIVE, 0, bytes32(0));
        doSwap(ethKeys[0], trader1, true, -int256(1), "");
        assertEq(claimsOf(NATIVE, address(escrow)), before);
    }

    function test_partialFill_revertsOnPriceLimitedExactIn() public {
        // token is currency1 against ETH: buying is zeroForOne, the price falls; stop a few ticks below spot
        int24 tick = currentTick(ethKeys[1]);
        SwapParams memory params = SwapParams({
            zeroForOne: true,
            amountSpecified: -int256(100 ether),
            sqrtPriceLimitX96: TickMath.getSqrtPriceAtTick(tick - 50)
        });
        vm.prank(trader1);
        vm.expectRevert(hookRevert(IHooks.afterSwap.selector, LaunchHook.PartialFillUnsupported.selector));
        swapper.swap{value: 100 ether}(ethKeys[1], params, "");
    }

    function test_partialFill_revertsOnPriceLimitedExactOut() public {
        int24 tick = currentTick(ethKeys[1]);
        SwapParams memory params = SwapParams({
            zeroForOne: true,
            amountSpecified: int256(100_000_000e18),
            sqrtPriceLimitX96: TickMath.getSqrtPriceAtTick(tick - 50)
        });
        vm.prank(trader1);
        vm.expectRevert(hookRevert(IHooks.afterSwap.selector, LaunchHook.PartialFillUnsupported.selector));
        swapper.swap{value: 100 ether}(ethKeys[1], params, "");
    }

    function test_escrowClaimsEqualOwed_afterManyTrades() public {
        for (uint256 i; i < 3; ++i) {
            buyExactIn(ethKeys[i], trader1, 1 ether);
            buyExactIn(ethKeys[i], trader2, 0.3 ether);
            approveToken(trader1, ethTokens[i]);
            sellExactIn(ethKeys[i], trader1, IERC20(ethTokens[i]).balanceOf(trader1) / 2);
        }
        buyExactIn(mixKey, trader1, 4 ether);
        approveToken(trader1, mixToken);
        sellExactOut(mixKey, trader1, 0.5 ether);

        uint256 owedEth = escrow.owed(protocolRecipient, NATIVE) + escrow.owed(creatorFeeA, NATIVE);
        assertEq(claimsOf(NATIVE, address(escrow)), owedEth, "ETH claims == owed");
        uint256 owedQ = escrow.owed(protocolRecipient, address(quote18)) + escrow.owed(integratorEOA, address(quote18));
        for (uint256 i; i < 7; ++i) {
            owedQ += escrow.owed(mixSlots[i].recipient, address(quote18));
        }
        assertEq(claimsOf(address(quote18), address(escrow)), owedQ, "quote18 claims == owed");
        assertEq(claimsOf(mixToken, address(escrow)), escrow.owed(BURN_SINK, mixToken), "burn claims == owed");
        for (uint256 i; i < 3; ++i) {
            assertEq(claimsOf(ethTokens[i], address(escrow)), 0, "no token fee without burn share");
        }
        // the hook itself never holds claims or quote
        assertEq(claimsOf(NATIVE, address(hook)), 0);
        assertEq(address(hook).balance, 0);
        assertEq(quote18.balanceOf(address(hook)), 0);
    }

    function test_feeCreditOnlyFromHook() public {
        vm.prank(stranger);
        vm.expectRevert(FeeEscrow.NotHook.selector);
        escrow.credit(stranger, NATIVE, 1 ether);
    }

    function test_sellRequiresTokenApproval_buyNativeRequiresValue() public {
        buyExactIn(ethKeys[1], trader1, 1 ether);
        SwapParams memory params = swapParams(ethKeys[1], false, -int256(1e18));
        vm.prank(trader1);
        vm.expectRevert();
        swapper.swap(ethKeys[1], params, "");
    }
}
