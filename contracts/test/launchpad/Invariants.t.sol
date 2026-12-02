// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {StdUtils} from "forge-std/StdUtils.sol";
import {LaunchBase} from "./LaunchBase.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchFactory} from "../../src/launchpad/LaunchFactory.sol";
import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {FeeEscrow} from "../../src/launchpad/FeeEscrow.sol";
import {FeeMath} from "../../src/launchpad/FeeMath.sol";
import {Dividend} from "../../src/launchpad/Dividend.sol";
import {LaunchConstants} from "../../src/launchpad/LaunchConstants.sol";
import {TestSwapper, LiquidityAttacker} from "../utils/TestSwapper.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";
import {WETH9Mock} from "../mocks/WETH9Mock.sol";

/// @notice Stateful fuzz handler: random trades (exact-in/out, both sides), time warps, escrow claims, dividend
///         withdrawals, token transfers, creator-rights moves, liquidity attacks and one extra launch.
contract LaunchHandler is CommonBase, StdCheats, StdUtils {
    using PoolIdLibrary for PoolKey;

    struct Launch {
        address token;
        PoolId poolId;
        PoolKey key;
        address quote;
        bool tokenIs0;
        address dividend;
        int24 tickLower;
        int24 tickUpper;
        uint128 seedLiquidity;
        uint256 hookDust;
    }

    LaunchFactory public immutable factory;
    LaunchHook public immutable hook;
    FeeEscrow public immutable escrow;
    PoolManager public immutable pm;
    TestSwapper public immutable swapper;
    LiquidityAttacker public immutable attacker;
    WETH9Mock public immutable weth;
    address public immutable protocolRecipient;
    address public immutable burnSink = LaunchConstants.BURN_SINK;

    Launch[] public launches;
    address[] public actors;
    address[] public recipients; // closed set of every address that can ever be credited
    address[] public currencies; // quotes + launched tokens

    // ghosts
    mapping(address currency => uint256) public ghostMinted; // escrow claims minted by the hook
    mapping(address currency => uint256) public ghostClaimed; // escrow claims redeemed (by anyone, incl. trackers)
    uint256 public swaps;
    uint256 public swapReverts;
    uint256 public claims;
    uint256 public dividendWithdrawals;
    uint256 public rightsTransfers;
    uint256 public liquidityAttempts;
    bool public liquidityBreach;
    bool public hookHeldValue;
    uint256 public extraLaunches;
    uint256 internal saltCursor;

    constructor(
        LaunchFactory factory_,
        LaunchHook hook_,
        FeeEscrow escrow_,
        PoolManager pm_,
        TestSwapper swapper_,
        LiquidityAttacker attacker_,
        WETH9Mock weth_,
        address protocolRecipient_,
        address[] memory actors_,
        address[] memory recipients_
    ) {
        factory = factory_;
        hook = hook_;
        escrow = escrow_;
        pm = pm_;
        swapper = swapper_;
        attacker = attacker_;
        weth = weth_;
        protocolRecipient = protocolRecipient_;
        actors = actors_;
        recipients = recipients_;
        for (uint256 i; i < actors_.length; ++i) {
            recipients.push(actors_[i]);
        }
        recipients.push(protocolRecipient_);
        recipients.push(burnSink);
    }

    function addLaunch(address token, PoolKey memory key, int24 tickLower, int24 tickUpper, uint128 liquidity) public {
        Launch memory l;
        l.token = token;
        l.key = key;
        l.poolId = key.toId();
        l.tokenIs0 = Currency.unwrap(key.currency0) == token;
        l.quote = Currency.unwrap(l.tokenIs0 ? key.currency1 : key.currency0);
        (,,,,,,,,,,, l.dividend,) = hook.poolConfig(l.poolId);
        l.tickLower = tickLower;
        l.tickUpper = tickUpper;
        l.seedLiquidity = liquidity;
        l.hookDust = IERC20(token).balanceOf(address(hook));
        launches.push(l);
        if (l.dividend != address(0)) recipients.push(l.dividend);
        _addCurrency(token);
        _addCurrency(l.quote);
        for (uint256 i; i < actors.length; ++i) {
            vm.prank(actors[i]);
            IERC20(token).approve(address(swapper), type(uint256).max);
        }
    }

    function _addCurrency(address c) internal {
        for (uint256 i; i < currencies.length; ++i) {
            if (currencies[i] == c) return;
        }
        currencies.push(c);
    }

    function launchCount() external view returns (uint256) {
        return launches.length;
    }

    function recipientCount() external view returns (uint256) {
        return recipients.length;
    }

    function currencyCount() external view returns (uint256) {
        return currencies.length;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function getLaunch(uint256 i) external view returns (Launch memory) {
        return launches[i];
    }

    // ============================================================
    //                        ACTIONS
    // ============================================================

    function _pick(uint256 seed) internal view returns (Launch memory l, address actor) {
        l = launches[seed % launches.length];
        actor = actors[(seed / 7) % actors.length];
    }

    function _balance(address currency, address who) internal view returns (uint256) {
        return currency == address(0) ? who.balance : IERC20(currency).balanceOf(who);
    }

    function _swap(Launch memory l, address actor, bool buy, int256 amountSpecified) internal {
        bool zeroForOne = buy ? !l.tokenIs0 : l.tokenIs0;
        SwapParams memory params = SwapParams({
            zeroForOne: zeroForOne,
            amountSpecified: amountSpecified,
            sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        });
        uint256 value;
        if (buy && l.quote == address(0)) value = amountSpecified < 0 ? uint256(-amountSpecified) : actor.balance;
        uint256 quoteId = Currency.wrap(l.quote).toId();
        uint256 tokenId = Currency.wrap(l.token).toId();
        uint256 quoteBefore = pm.balanceOf(address(escrow), quoteId);
        uint256 tokenBefore = pm.balanceOf(address(escrow), tokenId);
        vm.prank(actor);
        try swapper.swap{value: value}(l.key, params, "") {
            ++swaps;
            ghostMinted[l.quote] += pm.balanceOf(address(escrow), quoteId) - quoteBefore;
            ghostMinted[l.token] += pm.balanceOf(address(escrow), tokenId) - tokenBefore;
        } catch {
            ++swapReverts;
        }
        if (pm.balanceOf(address(hook), quoteId) != 0 || pm.balanceOf(address(hook), tokenId) != 0) {
            hookHeldValue = true;
        }
    }

    function buyExactIn(uint256 seed, uint256 amount) external {
        (Launch memory l, address actor) = _pick(seed);
        uint256 bal = _balance(l.quote, actor);
        if (bal < 1e6) return;
        amount = bound(amount, 1e6, bal / 10);
        _swap(l, actor, true, -int256(amount));
    }

    function buyExactOut(uint256 seed, uint256 amount) external {
        (Launch memory l, address actor) = _pick(seed);
        amount = bound(amount, 1e15, 20_000_000e18);
        _swap(l, actor, true, int256(amount));
    }

    function sellExactIn(uint256 seed, uint256 fraction) external {
        (Launch memory l, address actor) = _pick(seed);
        uint256 bal = IERC20(l.token).balanceOf(actor);
        if (bal == 0) return;
        uint256 amount = bal * bound(fraction, 1, 10_000) / 10_000;
        if (amount == 0) return;
        _swap(l, actor, false, -int256(amount));
    }

    function sellExactOut(uint256 seed, uint256 fraction) external {
        (Launch memory l, address actor) = _pick(seed);
        if (IERC20(l.token).balanceOf(actor) == 0) return;
        uint256 poolQuote =
            _balance(l.quote, address(pm)) - pm.balanceOf(address(escrow), Currency.wrap(l.quote).toId());
        if (poolQuote < 1000) return;
        uint256 amount = poolQuote * bound(fraction, 1, 2000) / 10_000;
        if (amount == 0) return;
        _swap(l, actor, false, int256(amount));
    }

    function warp(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 0, 30));
    }

    function claim(uint256 seed, bool redirect) external {
        address r = recipients[seed % recipients.length];
        address c = currencies[(seed / 13) % currencies.length];
        uint256 owed = escrow.owed(r, c);
        if (owed == 0) return;
        if (redirect && r.code.length == 0 && r != burnSink) {
            vm.prank(r);
            escrow.claimTo(c, actors[(seed / 17) % actors.length]);
        } else {
            escrow.claimFor(r, c);
        }
        ghostClaimed[c] += owed;
        ++claims;
    }

    function withdrawDividends(uint256 seed) external {
        (Launch memory l, address actor) = _pick(seed);
        if (l.dividend == address(0)) return;
        uint256 owedBefore = escrow.owed(l.dividend, l.quote);
        vm.prank(actor);
        bool paid = Dividend(payable(l.dividend)).withdrawDividends();
        uint256 pulled = owedBefore - escrow.owed(l.dividend, l.quote);
        ghostClaimed[l.quote] += pulled;
        if (paid) ++dividendWithdrawals;
    }

    function transferTokens(uint256 seed, uint256 fraction) external {
        (Launch memory l, address from) = _pick(seed);
        address to = actors[(seed / 31) % actors.length];
        uint256 bal = IERC20(l.token).balanceOf(from);
        if (bal == 0) return;
        uint256 amount = bal * bound(fraction, 0, 10_000) / 10_000;
        vm.prank(from);
        IERC20(l.token).transfer(to, amount);
    }

    function transferCreatorRights(uint256 seed) external {
        (Launch memory l,) = _pick(seed);
        address to = actors[(seed / 11) % actors.length];
        address current = factory.currentCreatorOf(l.token);
        if (to == current) return;
        vm.prank(current);
        factory.proposeCreatorRightsTransfer(l.token, to);
        vm.prank(to);
        factory.acceptCreatorRightsTransfer(l.token);
        ++rightsTransfers;
    }

    function changeCreatorFeeRecipient(uint256 seed) external {
        (Launch memory l,) = _pick(seed);
        address to = actors[(seed / 19) % actors.length];
        address current = factory.currentCreatorOf(l.token);
        vm.prank(current);
        factory.setCreatorFeeRecipient(l.token, to);
    }

    function attackLiquidity(uint256 seed, bool remove) external {
        (Launch memory l,) = _pick(seed);
        ++liquidityAttempts;
        int256 delta = remove ? -int256(uint256(l.seedLiquidity)) : int256(1e18);
        try attacker.modify(l.key, ModifyLiquidityParams(l.tickLower, l.tickUpper, delta, bytes32(0))) {
            liquidityBreach = true;
        } catch {}
    }

    /// @dev At most one additional launch per run (salt mining is the expensive part).
    function extraLaunch(uint256 seed) external {
        if (extraLaunches != 0) return;
        address creator = actors[seed % actors.length];
        address quote = currencies[0];
        for (uint256 i; i < currencies.length; ++i) {
            if (_isQuote(currencies[i]) && (seed / 3) % currencies.length == i) quote = currencies[i];
        }
        if (!_isQuote(quote)) return;
        LaunchFactoryCore.LaunchParams memory p;
        p.feeSlots = new LaunchHook.FeeSlotInput[](0);
        p.tokenName = "Extra";
        p.tokenSymbol = "XTR";
        p.quoteToken = quote;
        p.expectedConfigVersion = factory.configVersion();
        p.deadline = uint64(block.timestamp + 1);
        p.metadataKeys = new string[](0);
        p.metadataValues = new string[](0);
        uint32 tax = uint32(bound(seed / 5, 1_000_000, 10_000_000));
        bool dividends = seed % 2 == 0;
        p.taxConfiguration = FeeMath.TaxConfiguration(
            tax,
            tax,
            50_000_000,
            25_000_000,
            dividends ? 25_000_000 : 0,
            dividends ? 0 : 25_000_000,
            dividends ? 1e22 : 0
        );
        p.creatorFeeRecipient = actors[(seed / 23) % actors.length];
        p.integratorFeeRecipient = dividends ? address(0) : actors[(seed / 29) % actors.length];
        p.antiSnipeEnabled = seed % 3 == 0;
        bytes32 initCodeHash = factory.launchTokenInitCodeHash(p);
        (p.creatorSalt,) = _mine(creator, initCodeHash);
        vm.prank(creator);
        (address token,) = factory.createLaunch(p);
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(uint160(token) < uint160(quote) ? token : quote),
            currency1: Currency.wrap(uint160(token) < uint160(quote) ? quote : token),
            fee: 0,
            tickSpacing: factory.tickSpacing(),
            hooks: hook
        });
        (int24 lower, int24 upper, uint128 liq) = _seedOf(key, token);
        addLaunch(token, key, lower, upper, liq);
        ++extraLaunches;
    }

    function _isQuote(address c) internal view returns (bool registered) {
        (registered,,) = factory.quoteConfig(c);
    }

    function _mine(address creator, bytes32 initCodeHash) internal returns (bytes32 salt, address predicted) {
        address deployer = address(factory.tokenDeployer());
        for (uint256 i = saltCursor; i < saltCursor + 4_000_000; ++i) {
            bytes32 scoped = keccak256(abi.encode(creator, bytes32(i)));
            address candidate =
                address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), deployer, scoped, initCodeHash)))));
            if (uint160(candidate) & 0xffff == 0xdc7d) {
                saltCursor = i + 1;
                return (bytes32(i), candidate);
            }
        }
        revert("salt");
    }

    function _seedOf(PoolKey memory key, address token) internal view returns (int24 lower, int24 upper, uint128 liq) {
        bool tokenIs0 = Currency.unwrap(key.currency0) == token;
        int24 spacing = key.tickSpacing;
        (,, int24 frame) = factory.quoteConfig(Currency.unwrap(tokenIs0 ? key.currency1 : key.currency0));
        int24 start = tokenIs0 ? frame : -frame;
        start = (start / spacing) * spacing;
        if (tokenIs0) {
            lower = start;
            upper = (TickMath.MAX_TICK / spacing) * spacing;
        } else {
            upper = start;
            lower = (TickMath.MIN_TICK / spacing) * spacing;
        }
        (liq,,) = StateLibrary.getPositionInfo(IPoolManager(address(pm)), key.toId(), address(hook), lower, upper, 0);
    }
}

/// forge-config: default.invariant.runs = 48
/// forge-config: default.invariant.depth = 40
/// forge-config: default.invariant.fail-on-revert = false
/// forge-config: ci.invariant.runs = 1000
/// forge-config: ci.invariant.depth = 30
/// forge-config: ci.invariant.fail-on-revert = false
contract InvariantsTest is LaunchBase {
    using PoolIdLibrary for PoolKey;

    LaunchHandler internal handler;
    address[] internal actors;

    function setUp() public override {
        super.setUp();
        for (uint256 i; i < 4; ++i) {
            address a = makeAddr(string.concat("actor", vm.toString(i)));
            vm.deal(a, 10_000 ether);
            fundQuote(a, address(quote18), 10_000 ether);
            fundQuote(a, address(quote6), 10_000_000e6);
            actors.push(a);
        }
        address[] memory slotRecipients = new address[](2);
        slotRecipients[0] = makeAddr("slotR0");
        slotRecipients[1] = makeAddr("slotR1");
        address[] memory baseRecipients = new address[](4);
        baseRecipients[0] = creatorFeeA;
        baseRecipients[1] = integratorEOA;
        baseRecipients[2] = slotRecipients[0];
        baseRecipients[3] = slotRecipients[1];
        handler = new LaunchHandler(
            factory, hook, escrow, poolManager, swapper, attacker, weth, protocolRecipient, actors, baseRecipients
        );

        // L0: ETH, 5%/5%, creator 100%, anti-snipe on
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.antiSnipeEnabled = true;
        (address t0,, PoolKey memory k0) = launch(creatorA, p);
        _register(t0, k0);
        // L1: quote18 (token is currency0), 5%/8%, creator 60% across two slots, burn 20%, integrator 20%
        p = defaultParams(address(quote18));
        p.taxConfiguration = taxConfig(5 * PCT, 8 * PCT, 60 * PCT, 20 * PCT, 0, 20 * PCT, 0);
        p.integratorFeeRecipient = integratorEOA;
        p.feeSlots = new LaunchHook.FeeSlotInput[](2);
        p.feeSlots[0] = LaunchHook.FeeSlotInput(slotRecipients[0], slotRecipients[0], 6500, false);
        p.feeSlots[1] = LaunchHook.FeeSlotInput(slotRecipients[1], slotRecipients[1], 3500, false);
        (address t1,, PoolKey memory k1) = launch(creatorB, p);
        _register(t1, k1);
        // L2: quote6, 3%/3%, creator 30%, dividend 50%, burn 20%
        p = defaultParams(address(quote6));
        p.taxConfiguration = taxConfig(3 * PCT, 3 * PCT, 30 * PCT, 20 * PCT, 50 * PCT, 0, MIN_DIVIDEND_HOLDING);
        (address t2,, PoolKey memory k2) = launch(creatorA, p);
        _register(t2, k2);

        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](12);
        selectors[0] = LaunchHandler.buyExactIn.selector;
        selectors[1] = LaunchHandler.buyExactOut.selector;
        selectors[2] = LaunchHandler.sellExactIn.selector;
        selectors[3] = LaunchHandler.sellExactOut.selector;
        selectors[4] = LaunchHandler.warp.selector;
        selectors[5] = LaunchHandler.claim.selector;
        selectors[6] = LaunchHandler.withdrawDividends.selector;
        selectors[7] = LaunchHandler.transferTokens.selector;
        selectors[8] = LaunchHandler.transferCreatorRights.selector;
        selectors[9] = LaunchHandler.changeCreatorFeeRecipient.selector;
        selectors[10] = LaunchHandler.attackLiquidity.selector;
        selectors[11] = LaunchHandler.extraLaunch.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function _register(address token, PoolKey memory key) internal {
        bool tokenIs0 = tokenIsCurrency0(key);
        (int24 lower, int24 upper, uint128 liq) = expectedSeed(tokenIs0, startTickFor(quoteOf(key), tokenIs0));
        handler.addLaunch(token, key, lower, upper, liq);
    }

    // ============================================================
    //                        INVARIANTS
    // ============================================================

    /// @notice For every currency the escrow's ERC-6909 balance equals the sum of what it owes.
    function invariant_escrowClaimsEqualOwed() public view {
        uint256 nc = handler.currencyCount();
        uint256 nr = handler.recipientCount();
        for (uint256 i; i < nc; ++i) {
            address c = handler.currencies(i);
            uint256 sum;
            for (uint256 j; j < nr; ++j) {
                sum += escrow.owed(handler.recipients(j), c);
            }
            assertEq(claimsOf(c, address(escrow)), sum, "sum(owed) == escrow claims");
            assertEq(sum + handler.ghostClaimed(c), handler.ghostMinted(c), "owed + claimed == minted");
        }
    }

    /// @notice Token-side fees go to the burn sink and nowhere else; quote-side fees never touch the token.
    function invariant_burnIsTheOnlyTokenRecipient() public view {
        uint256 n = handler.launchCount();
        uint256 nr = handler.recipientCount();
        for (uint256 i; i < n; ++i) {
            LaunchHandler.Launch memory l = handler.getLaunch(i);
            uint256 others;
            for (uint256 j; j < nr; ++j) {
                address r = handler.recipients(j);
                if (r != BURN_SINK) others += escrow.owed(r, l.token);
            }
            assertEq(others, 0, "only the sink is credited in the launched token");
            assertEq(claimsOf(l.token, address(escrow)), escrow.owed(BURN_SINK, l.token));
            assertEq(escrow.owed(BURN_SINK, l.quote), 0, "the sink never earns quote");
            (,,,,,,,,,,,, FeeMath.TaxConfiguration memory tc) = hook.poolConfig(l.poolId);
            if (tc.burnAllocationShare == 0) assertEq(handler.ghostMinted(l.token), 0, "no burn share: no token fee");
        }
    }

    /// @notice Supply accounting: the hook keeps its seed dust, the pool backs every token claim, and whatever is
    ///         not in the hook or the pool is held by known addresses (actors, sink, trackers).
    function invariant_supplyConservation() public view {
        uint256 n = handler.launchCount();
        uint256 na = handler.actorCount();
        for (uint256 i; i < n; ++i) {
            LaunchHandler.Launch memory l = handler.getLaunch(i);
            IERC20 t = IERC20(l.token);
            assertEq(t.totalSupply(), SUPPLY);
            assertEq(t.balanceOf(address(hook)), l.hookDust, "the hook never spends its leftover");
            uint256 inPool = t.balanceOf(address(poolManager));
            assertGe(inPool, claimsOf(l.token, address(escrow)), "burn claims are backed by real tokens");
            uint256 circulating = t.totalSupply() - l.hookDust - inPool;
            uint256 known = t.balanceOf(BURN_SINK) + t.balanceOf(address(swapper)) + t.balanceOf(address(escrow));
            if (l.dividend != address(0)) known += t.balanceOf(l.dividend);
            for (uint256 j; j < na; ++j) {
                known += t.balanceOf(handler.actors(j));
            }
            assertEq(circulating, known, "circulating supply is held by known addresses only");
            assertEq(t.balanceOf(address(swapper)), 0);
            assertEq(t.balanceOf(address(escrow)), 0);
            assertEq(t.balanceOf(address(factory)), 0);
        }
    }

    /// @notice The genesis positions are untouched and belong to the hook; third parties never get through.
    function invariant_liquidityLocked() public view {
        uint256 n = handler.launchCount();
        for (uint256 i; i < n; ++i) {
            LaunchHandler.Launch memory l = handler.getLaunch(i);
            assertEq(positionLiquidity(l.key, l.tickLower, l.tickUpper), l.seedLiquidity, "seed liquidity constant");
            (uint128 attackerPos,,) = StateLibrary.getPositionInfo(
                IPoolManager(address(poolManager)), l.poolId, address(attacker), l.tickLower, l.tickUpper, 0
            );
            assertEq(attackerPos, 0);
        }
        assertFalse(handler.liquidityBreach(), "a third-party liquidity change succeeded");
    }

    /// @notice The hook holds no value: no claims, no native, no quote. Fee custody is the escrow's alone.
    function invariant_hookHoldsNothing() public view {
        assertFalse(handler.hookHeldValue());
        assertEq(address(hook).balance, 0);
        assertEq(quote18.balanceOf(address(hook)), 0);
        assertEq(quote6.balanceOf(address(hook)), 0);
        uint256 nc = handler.currencyCount();
        for (uint256 i; i < nc; ++i) {
            assertEq(claimsOf(handler.currencies(i), address(hook)), 0);
            assertEq(claimsOf(handler.currencies(i), address(factory)), 0);
        }
        assertEq(address(escrow).balance, 0, "the escrow never holds funds between claims");
    }

    /// @notice Dividend trackers are always fully backed and their shares mirror eligible balances.
    function invariant_dividendBacking() public view {
        uint256 n = handler.launchCount();
        uint256 na = handler.actorCount();
        for (uint256 i; i < n; ++i) {
            LaunchHandler.Launch memory l = handler.getLaunch(i);
            if (l.dividend == address(0)) continue;
            Dividend d = Dividend(payable(l.dividend));
            assertEq(d.rewardBackingDeficit(), 0, "no deficit without emergency withdrawals");
            uint256 held = IERC20(d.rewardToken()).balanceOf(l.dividend);
            if (l.quote == NATIVE) held += l.dividend.balance;
            assertEq(
                d.totalDividendsAllocated(),
                escrow.owed(l.dividend, l.quote) + held + d.totalDividendsWithdrawn(),
                "allocated == pending in escrow + held + paid"
            );
            uint256 shares;
            uint256 entitled;
            for (uint256 j; j < na; ++j) {
                address a = handler.actors(j);
                (uint256 s,,) = d.userInfo(a);
                uint256 bal = IERC20(l.token).balanceOf(a);
                assertEq(s, bal >= d.minimumDividendHolding() ? bal : 0, "share mirrors the eligible balance");
                shares += s;
                entitled += d.withdrawableDividendOf(a);
            }
            assertEq(d.totalShares(), shares, "total shares == sum of actor shares");
            assertLe(entitled, d.requiredRewardBacking(), "entitlements never exceed the recorded backing");
        }
    }

    /// @notice Frozen per-pool economics stay within the admitted ceiling at every point in time.
    function invariant_ratesBounded() public view {
        uint256 n = handler.launchCount();
        for (uint256 i; i < n; ++i) {
            LaunchHandler.Launch memory l = handler.getLaunch(i);
            for (uint256 side; side < 2; ++side) {
                (FeeMath.Rates memory r,) = hook.effectiveFeeRates(l.poolId, side == 0);
                assertLe(r.quoteRate + r.burnRate, uint256(LaunchConstants.MAX_TOTAL_FEE_RATE) * 1e16);
                assertEq(
                    r.quoteRate,
                    r.protocolRate + r.creatorRate + r.dividendRate + r.integratorRate + r.surchargeRate,
                    "quote rate is the sum of its parts"
                );
            }
        }
    }

    /// @notice Creator rights and the hook's view of them never diverge.
    function invariant_creatorRightsMirrored() public view {
        uint256 n = handler.launchCount();
        for (uint256 i; i < n; ++i) {
            LaunchHandler.Launch memory l = handler.getLaunch(i);
            LaunchFactoryCore.CreatorRights memory r = factory.creatorRights(l.token);
            LaunchHook.PoolConfig memory cfg = poolCfg(l.poolId);
            assertEq(cfg.currentCreator, r.currentCreator);
            assertEq(cfg.creatorFeeRecipient, r.creatorFeeRecipient);
            LaunchHook.FeeSlot[] memory slots = hook.poolFeeSlots(l.poolId);
            uint256 weight;
            for (uint256 j; j < slots.length; ++j) {
                weight += slots[j].weightBps;
                if (slots[j].isCreator) {
                    assertEq(slots[j].recipient, r.creatorFeeRecipient, "creator slot follows the rights");
                    assertEq(slots[j].admin, r.currentCreator);
                }
            }
            assertEq(weight, 10_000);
        }
    }

    function invariant_callSummary() public view {
        // keeps the run informative in verbose mode; the assertions above are what matters
        assertLe(handler.extraLaunches(), 1);
    }
}
