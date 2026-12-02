// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, Vm} from "forge-std/Test.sol";

import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LiquidityAmounts} from "v4-periphery/libraries/LiquidityAmounts.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchFactory} from "../../src/launchpad/LaunchFactory.sol";
import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {FeeEscrow} from "../../src/launchpad/FeeEscrow.sol";
import {FeeMath} from "../../src/launchpad/FeeMath.sol";
import {LaunchConstants} from "../../src/launchpad/LaunchConstants.sol";
import {LaunchToken} from "../../src/launchpad/LaunchToken.sol";
import {LaunchTokenDeployer} from "../../src/launchpad/LaunchTokenDeployer.sol";
import {Dividend} from "../../src/launchpad/Dividend.sol";
import {DividendDeployer} from "../../src/launchpad/DividendDeployer.sol";
import {DividendClaimHelper} from "../../src/launchpad/DividendClaimHelper.sol";
import {AnnouncementRegistry} from "../../src/launchpad/AnnouncementRegistry.sol";
import {LaunchValidation} from "../../src/launchpad/LaunchValidation.sol";

import {HookMiner} from "../utils/HookMiner.sol";
import {TestSwapper, LiquidityAttacker} from "../utils/TestSwapper.sol";
import {WETH9Mock} from "../mocks/WETH9Mock.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";

/// @notice Deploys the whole launch suite locally in the documented order with the Base genesis configuration and
///         offers launch / swap / fee helpers to the test files.
abstract contract LaunchBase is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    // ---- genesis constants (Base `FactoryInitialization`) ----
    uint256 internal constant SUPPLY = 1e27;
    int24 internal constant TICK_SPACING = 200;
    int24 internal constant TAIL = type(int24).max;
    uint32 internal constant PCT = 1_000_000; // 1% in PERCENTAGE_SCALE
    uint32 internal constant MIN_TAX = 1 * PCT;
    uint32 internal constant MAX_TAX = 10 * PCT;
    uint32 internal constant PROTOCOL_SHARE = 10 * PCT; // 10% of the tax
    uint32 internal constant PROTOCOL_MIN = PCT / 2; // 0.5% of volume
    uint32 internal constant PROTOCOL_MAX = PCT; // 1% of volume
    uint32 internal constant ANTI_SNIPE_START = 99 * PCT;
    uint32 internal constant ANTI_SNIPE_WINDOW = 20;
    uint256 internal constant MIN_DIVIDEND_HOLDING = 1e22;
    int24 internal constant ETH_START_TICK = -198_600;
    int24 internal constant USDC_START_TICK = -400_600;
    uint160 internal constant HOOK_FLAGS = 0x2ACC;
    uint256 internal constant SCALE = LaunchConstants.PERCENTAGE_SCALE;
    uint256 internal constant RATE_SCALE = LaunchConstants.RATE_SCALE;
    address internal constant BURN_SINK = LaunchConstants.BURN_SINK;
    address internal constant NATIVE = address(0);

    // ---- suite ----
    PoolManager internal poolManager;
    LaunchHook internal hook;
    FeeEscrow internal escrow;
    DividendClaimHelper internal claimHelper;
    WETH9Mock internal weth;
    Dividend internal dividendImpl;
    DividendDeployer internal dividendDeployer;
    LaunchTokenDeployer internal tokenDeployer;
    LaunchFactory internal factory;
    LaunchValidation internal validation;
    AnnouncementRegistry internal registry;
    TestSwapper internal swapper;
    LiquidityAttacker internal attacker;

    // ---- quotes: ETH (token is always currency1), a low ERC20 (token = currency1), a high ERC20 (token = currency0)
    ERC20Mock internal quote6; // 6 decimals, address 0x…1111 → sorts before the token
    ERC20Mock internal quote18; // 18 decimals, address 0xFFFF…0000 → sorts after the token

    // ---- actors ----
    address internal protocolRecipient = makeAddr("protocolRecipient");
    address internal creatorA = makeAddr("creatorA");
    address internal creatorB = makeAddr("creatorB");
    address internal creatorFeeA = makeAddr("creatorFeeA");
    address internal integratorEOA = makeAddr("integratorEOA");
    address internal trader1 = makeAddr("trader1");
    address internal trader2 = makeAddr("trader2");
    address internal stranger = makeAddr("stranger");

    mapping(address => uint256) internal saltCursor;

    function setUp() public virtual {
        _deploySuite();
    }

    // ============================================================
    //                        DEPLOYMENT
    // ============================================================

    function _deploySuite() internal {
        poolManager = new PoolManager(address(this));

        // 1. hook at a CREATE2-mined address with permission bits 0x2ACC
        bytes memory hookInitCode =
            abi.encodePacked(type(LaunchHook).creationCode, abi.encode(poolManager, address(this)));
        (address predictedHook, bytes32 hookSalt) = HookMiner.find(address(this), HOOK_FLAGS, keccak256(hookInitCode));
        hook = new LaunchHook{salt: hookSalt}(poolManager, address(this));
        assertEq(address(hook), predictedHook, "hook address mismatch");

        // 2..6
        escrow = new FeeEscrow(poolManager, address(hook));
        claimHelper = new DividendClaimHelper(address(hook));
        weth = new WETH9Mock();
        dividendImpl = new Dividend(address(weth), address(claimHelper));
        dividendDeployer = new DividendDeployer(address(this), dividendImpl);
        tokenDeployer = new LaunchTokenDeployer(address(this));

        // 7. factory
        factory = new LaunchFactory(poolManager, hook, tokenDeployer, dividendDeployer, baseInitialization());
        validation = factory.launchValidation();

        // 8..10
        hook.initialize(address(factory), address(escrow));
        tokenDeployer.initializeFactory(address(factory));
        dividendDeployer.initializeFactory(address(factory));
        registry = new AnnouncementRegistry(address(factory));
        factory.setAnnouncementRegistry(address(registry));

        // quotes
        quote6 = _etchQuote(address(0x1111), 6);
        quote18 = _etchQuote(address(uint160(type(uint160).max) - 0xffff), 18);
        factory.registerQuote(NATIVE, ETH_START_TICK);
        factory.registerQuote(address(quote6), USDC_START_TICK);
        factory.registerQuote(address(quote18), ETH_START_TICK);

        // 11. enable
        factory.setLaunchCreationEnabled(true);

        swapper = new TestSwapper(poolManager);
        attacker = new LiquidityAttacker(poolManager);
        vm.deal(creatorA, 1000 ether);
        vm.deal(creatorB, 1000 ether);
        vm.deal(trader1, 1_000_000 ether);
        vm.deal(trader2, 1_000_000 ether);
        vm.deal(stranger, 1000 ether);
    }

    function baseInitialization() internal view returns (LaunchFactoryCore.FactoryInitialization memory init) {
        init.launchSupply = SUPPLY;
        init.tickSpacing = TICK_SPACING;
        init.taxPolicy = basePolicy();
        init.bandTemplate = new LaunchFactoryCore.Band[](1);
        init.bandTemplate[0] = LaunchFactoryCore.Band({lowerOffset: 0, upperOffset: TAIL, supplyShareBps: 10_000});
    }

    function basePolicy() internal view returns (FeeMath.TaxPolicy memory policy) {
        policy.taxFeeBounds = FeeMath.TaxFeeBounds(MIN_TAX, MAX_TAX, MIN_TAX, MAX_TAX);
        policy.protocolFeeConfiguration =
            FeeMath.ProtocolFeeConfiguration(PROTOCOL_SHARE, PROTOCOL_MIN, PROTOCOL_MAX, protocolRecipient);
        policy.antiSnipeConfiguration = FeeMath.AntiSnipeConfiguration(ANTI_SNIPE_START, ANTI_SNIPE_WINDOW);
        policy.minimumDividendHoldingRequirement = MIN_DIVIDEND_HOLDING;
    }

    /// @dev Deploy a mock, then copy its runtime code to a chosen address so the ordering against the token is fixed.
    function _etchQuote(address target, uint8 decimals) internal returns (ERC20Mock) {
        ERC20Mock impl = new ERC20Mock(decimals);
        vm.etch(target, address(impl).code);
        vm.label(target, decimals == 6 ? "QUOTE6" : "QUOTE18");
        return ERC20Mock(target);
    }

    // ============================================================
    //                        LAUNCH HELPERS
    // ============================================================

    function defaultParams(address quote) internal view returns (LaunchFactoryCore.LaunchParams memory p) {
        p.creator = address(0);
        p.feeSlots = new LaunchHook.FeeSlotInput[](0);
        p.tokenName = "Test Token";
        p.tokenSymbol = "TEST";
        p.tokenContractURI = "ipfs://test";
        p.quoteToken = quote;
        p.expectedConfigVersion = factory.configVersion();
        p.deadline = uint64(block.timestamp + 1 hours);
        p.metadataEditable = false;
        p.metadataKeys = new string[](0);
        p.metadataValues = new string[](0);
        p.taxConfiguration = taxConfig(5 * PCT, 5 * PCT, uint32(SCALE), 0, 0, 0, 0);
        p.creatorFeeRecipient = creatorFeeA;
        p.integratorFeeRecipient = address(0);
        p.antiSnipeEnabled = false;
    }

    function taxConfig(
        uint32 buy,
        uint32 sell,
        uint32 creatorShare,
        uint32 burnShare,
        uint32 dividendShare,
        uint32 integratorShare,
        uint256 minHolding
    ) internal pure returns (FeeMath.TaxConfiguration memory) {
        return FeeMath.TaxConfiguration(buy, sell, creatorShare, burnShare, dividendShare, integratorShare, minHolding);
    }

    /// @notice Mine a creator salt for `launcher` so the predicted token ends in 0xdc7d.
    function mineCreatorSalt(address launcher, LaunchFactoryCore.LaunchParams memory p)
        internal
        returns (bytes32 salt, address predicted)
    {
        bytes32 initCodeHash = factory.launchTokenInitCodeHash(p);
        (salt, predicted) = HookMiner.findCreatorSalt(
            address(tokenDeployer), launcher, initCodeHash, factory.TOKEN_ADDRESS_SUFFIX(), saltCursor[launcher]
        );
        saltCursor[launcher] = uint256(salt) + 1;
    }

    function launch(address launcher, LaunchFactoryCore.LaunchParams memory p)
        internal
        returns (address token, PoolId poolId, PoolKey memory key)
    {
        (p.creatorSalt,) = mineCreatorSalt(launcher, p);
        uint256 fee = factory.nativeLaunchFee();
        vm.prank(launcher);
        (token, poolId) = factory.createLaunch{value: fee}(p);
        key = poolKeyFor(token, p.quoteToken);
    }

    function launchDefault(address launcher, address quote)
        internal
        returns (address token, PoolId poolId, PoolKey memory key)
    {
        return launch(launcher, defaultParams(quote));
    }

    function poolKeyFor(address token, address quote) internal view returns (PoolKey memory key) {
        bool tokenIs0 = uint160(token) < uint160(quote);
        key = PoolKey({
            currency0: Currency.wrap(tokenIs0 ? token : quote),
            currency1: Currency.wrap(tokenIs0 ? quote : token),
            fee: 0,
            tickSpacing: factory.tickSpacing(),
            hooks: IHooks(address(hook))
        });
    }

    function tokenOf(PoolKey memory key) internal view returns (address) {
        (,, address token,,,,,,,,,,) = hook.poolConfig(key.toId());
        return token;
    }

    function quoteOf(PoolKey memory key) internal view returns (address) {
        (,,, address quote,,,,,,,,,) = hook.poolConfig(key.toId());
        return quote;
    }

    function tokenIsCurrency0(PoolKey memory key) internal view returns (bool is0) {
        (, is0,,,,,,,,,,,) = hook.poolConfig(key.toId());
    }

    function poolCfg(PoolId poolId) internal view returns (LaunchHook.PoolConfig memory cfg) {
        (
            cfg.initialized,
            cfg.tokenIsCurrency0,
            cfg.token,
            cfg.quoteToken,
            cfg.currentCreator,
            cfg.creatorFeeRecipient,
            cfg.protocolFeeConfiguration,
            cfg.antiSnipeConfiguration,
            cfg.launchTime,
            cfg.antiSnipeEnabled,
            cfg.integratorFeeRecipient,
            cfg.dividend,
            cfg.taxConfiguration
        ) = hook.poolConfig(poolId);
    }

    // ============================================================
    //                        SWAP HELPERS
    // ============================================================

    /// @notice Give `trader` quote funds and approvals (ERC20) for swaps; native traders are already funded.
    function fundQuote(address trader, address quote, uint256 amount) internal {
        if (quote == NATIVE) {
            vm.deal(trader, trader.balance + amount);
        } else {
            ERC20Mock(quote).mint(trader, amount);
            vm.prank(trader);
            ERC20Mock(quote).approve(address(swapper), type(uint256).max);
        }
    }

    function approveToken(address trader, address token) internal {
        vm.prank(trader);
        IERC20(token).approve(address(swapper), type(uint256).max);
    }

    function swapParams(PoolKey memory key, bool buy, int256 amountSpecified)
        internal
        view
        returns (SwapParams memory)
    {
        bool tokenIs0 = tokenIsCurrency0(key);
        bool zeroForOne = buy ? !tokenIs0 : tokenIs0;
        return SwapParams({
            zeroForOne: zeroForOne,
            amountSpecified: amountSpecified,
            sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        });
    }

    /// @dev `amountSpecified < 0` = exact input, `> 0` = exact output. Native input is paid with `nativeBudget`.
    function doSwap(PoolKey memory key, address trader, bool buy, int256 amountSpecified, bytes memory hookData)
        internal
        returns (BalanceDelta delta)
    {
        SwapParams memory params = swapParams(key, buy, amountSpecified);
        address inputCurrency = Currency.unwrap(params.zeroForOne ? key.currency0 : key.currency1);
        uint256 value;
        if (inputCurrency == NATIVE) {
            value = amountSpecified < 0 ? uint256(-amountSpecified) : trader.balance;
        }
        vm.prank(trader);
        delta = swapper.swap{value: value}(key, params, hookData);
    }

    bytes32 internal constant SWAP_TOPIC =
        keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)");

    /// @notice Swap while recording logs; also returns the raw pool-level deltas from the PoolManager `Swap` event
    ///         (what the pool itself moved, before the hook's fee deltas) and keeps the logs available via
    ///         `vm.getRecordedLogs` consumers through `lastLogs`.
    Vm.Log[] internal lastLogs;

    function swapAndCapture(PoolKey memory key, address trader, bool buy, int256 amountSpecified, bytes memory hookData)
        internal
        returns (BalanceDelta delta, int256 poolAmount0, int256 poolAmount1)
    {
        vm.recordLogs();
        delta = doSwap(key, trader, buy, amountSpecified, hookData);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        delete lastLogs;
        bool found;
        for (uint256 i; i < logs.length; ++i) {
            lastLogs.push(logs[i]);
            if (logs[i].emitter == address(poolManager) && logs[i].topics[0] == SWAP_TOPIC) {
                (int128 a0, int128 a1,,,,) = abi.decode(logs[i].data, (int128, int128, uint160, uint128, int24, uint24));
                poolAmount0 = a0;
                poolAmount1 = a1;
                found = true;
            }
        }
        assertTrue(found, "no Swap event");
    }

    /// @notice Count recorded logs from `emitter` with `topic0` (after `swapAndCapture`).
    function countLogs(address emitter, bytes32 topic0) internal view returns (uint256 n) {
        for (uint256 i; i < lastLogs.length; ++i) {
            if (lastLogs[i].emitter == emitter && lastLogs[i].topics[0] == topic0) ++n;
        }
    }

    function buyExactIn(PoolKey memory key, address trader, uint256 quoteIn) internal returns (BalanceDelta) {
        return doSwap(key, trader, true, -int256(quoteIn), "");
    }

    function sellExactIn(PoolKey memory key, address trader, uint256 tokenIn) internal returns (BalanceDelta) {
        return doSwap(key, trader, false, -int256(tokenIn), "");
    }

    function buyExactOut(PoolKey memory key, address trader, uint256 tokenOut) internal returns (BalanceDelta) {
        return doSwap(key, trader, true, int256(tokenOut), "");
    }

    function sellExactOut(PoolKey memory key, address trader, uint256 quoteOut) internal returns (BalanceDelta) {
        return doSwap(key, trader, false, int256(quoteOut), "");
    }

    /// @notice Signed token / quote deltas of a swap from the trader's perspective.
    function split(PoolKey memory key, BalanceDelta delta)
        internal
        view
        returns (int256 tokenDelta, int256 quoteDelta)
    {
        bool tokenIs0 = tokenIsCurrency0(key);
        tokenDelta = tokenIs0 ? delta.amount0() : delta.amount1();
        quoteDelta = tokenIs0 ? delta.amount1() : delta.amount0();
    }

    function balanceOf(address currency, address account) internal view returns (uint256) {
        return currency == NATIVE ? account.balance : IERC20(currency).balanceOf(account);
    }

    function claimsOf(address currency, address account) internal view returns (uint256) {
        return poolManager.balanceOf(account, Currency.wrap(currency).toId());
    }

    // ============================================================
    //                        FEE / MATH HELPERS
    // ============================================================

    function hookRevert(bytes4 hookSelector, bytes memory reason) internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            CustomRevert.WrappedError.selector,
            address(hook),
            hookSelector,
            reason,
            abi.encodeWithSelector(Hooks.HookCallFailed.selector)
        );
    }

    function hookRevert(bytes4 hookSelector, bytes4 errorSelector) internal view returns (bytes memory) {
        return hookRevert(hookSelector, abi.encodeWithSelector(errorSelector));
    }

    function ratesFor(PoolId poolId, bool isBuy) internal view returns (FeeMath.Rates memory) {
        LaunchHook.PoolConfig memory cfg = poolCfg(poolId);
        uint256 sideTax = isBuy ? cfg.taxConfiguration.buyTaxRate : cfg.taxConfiguration.sellTaxRate;
        uint256 extra = FeeMath.surcharge(
            sideTax,
            cfg.antiSnipeConfiguration.startTotalFeeRate,
            cfg.launchTime,
            cfg.antiSnipeConfiguration.windowSeconds,
            block.timestamp,
            cfg.antiSnipeEnabled
        );
        return FeeMath.rates(sideTax, cfg.protocolFeeConfiguration, cfg.taxConfiguration, extra);
    }

    /// @notice Expected seed positions for the live template (one TAIL band) and the launch ordering.
    function expectedSeed(bool tokenIs0, int24 startTick)
        internal
        pure
        returns (int24 tickLower, int24 tickUpper, uint128 liquidity)
    {
        int24 maxUsable = (TickMath.MAX_TICK / TICK_SPACING) * TICK_SPACING;
        int24 minUsable = (TickMath.MIN_TICK / TICK_SPACING) * TICK_SPACING;
        if (tokenIs0) {
            tickLower = startTick;
            tickUpper = maxUsable;
        } else {
            tickUpper = startTick;
            tickLower = minUsable;
        }
        uint160 sqrtA = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 sqrtB = TickMath.getSqrtPriceAtTick(tickUpper);
        liquidity = tokenIs0
            ? LiquidityAmounts.getLiquidityForAmount0(sqrtA, sqrtB, SUPPLY)
            : LiquidityAmounts.getLiquidityForAmount1(sqrtA, sqrtB, SUPPLY);
    }

    function startTickFor(address quote, bool tokenIs0) internal view returns (int24) {
        (,, int24 frame) = factory.quoteConfig(quote);
        int24 start = tokenIs0 ? frame : -frame;
        return (start / TICK_SPACING) * TICK_SPACING;
    }

    function positionLiquidity(PoolKey memory key, int24 tickLower, int24 tickUpper) internal view returns (uint128 l) {
        (l,,) = IPoolManager(address(poolManager))
            .getPositionInfo(key.toId(), address(hook), tickLower, tickUpper, bytes32(0));
    }

    function currentTick(PoolKey memory key) internal view returns (int24 tick) {
        (, tick,,) = IPoolManager(address(poolManager)).getSlot0(key.toId());
    }

    function sqrtPrice(PoolKey memory key) internal view returns (uint160 price) {
        (price,,,) = IPoolManager(address(poolManager)).getSlot0(key.toId());
    }

    function creatorRightsOf(address token) internal view returns (LaunchFactoryCore.CreatorRights memory) {
        return factory.creatorRights(token);
    }

    function abs(int256 x) internal pure returns (uint256) {
        return x < 0 ? uint256(-x) : uint256(x);
    }

    receive() external payable {}
}
