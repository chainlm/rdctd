// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";

import {LaunchFactory} from "../src/launchpad/LaunchFactory.sol";
import {LaunchFactoryCore} from "../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../src/launchpad/LaunchHook.sol";
import {LaunchOperations} from "../src/launchpad/LaunchOperations.sol";
import {FeeEscrow} from "../src/launchpad/FeeEscrow.sol";
import {FeeMath} from "../src/launchpad/FeeMath.sol";
import {LaunchTokenDeployer} from "../src/launchpad/LaunchTokenDeployer.sol";
import {Dividend} from "../src/launchpad/Dividend.sol";
import {DividendDeployer} from "../src/launchpad/DividendDeployer.sol";
import {DividendClaimHelper} from "../src/launchpad/DividendClaimHelper.sol";
import {AnnouncementRegistry} from "../src/launchpad/AnnouncementRegistry.sol";
import {SwapRouter} from "../src/launchpad/periphery/SwapRouter.sol";
import {LaunchBuyAdapter} from "../src/launchpad/periphery/LaunchBuyAdapter.sol";

/// @notice Deterministic deployment of the launchpad suite, shared by tests and the deploy script.
/// @dev Order follows the suite's reciprocal wiring: hook (CREATE2 at a mined address carrying its permission flags)
///      -> escrow -> token deployer -> claim helper -> dividend implementation -> dividend deployer -> factory (which
///      deploys LaunchValidation itself) -> hook.initialize -> deployers' initializeFactory -> announcement registry ->
///      SwapRouter + LaunchBuyAdapter -> default dividend exclusions -> price updater -> ETH quote (and any extra
///      quotes) -> creation on -> genesis launch -> launch fee ->
///      ownership handed to the admin when it is not the deployer (two-step: the admin accepts). The linked LaunchOperations library is deployed by
///      forge before the script's own transactions.
abstract contract LaunchDeployLib {
    uint160 internal constant HOOK_FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG
            | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
            | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG
    );
    /// @dev "to the furthest usable tick" in a band template.
    int24 internal constant TAIL = type(int24).max;
    /// @dev OP-stack WETH predeploy (Base is an OP-stack chain): the dividend tracker wraps ETH quotes with it.
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    uint16 internal constant TOKEN_ADDRESS_SUFFIX = 0xdc7d;

    // The same economics as the reference deployment on Base. PERCENTAGE_SCALE = 1e8, so 1e6 = 1%.
    uint256 internal constant LAUNCH_SUPPLY = 1e27; // 1,000,000,000 tokens
    int24 internal constant TICK_SPACING = 200;
    uint32 internal constant MIN_TAX = 1_000_000; // 1%
    uint32 internal constant MAX_TAX = 10_000_000; // 10%
    uint32 internal constant PROTOCOL_TAX_SHARE = 10_000_000; // 10% of the tax ...
    uint32 internal constant MIN_PROTOCOL_FEE_RATE = 500_000; // ... floored at 0.5% of volume
    uint32 internal constant MAX_PROTOCOL_FEE_RATE = 1_000_000; // ... capped at 1% of volume
    uint256 internal constant NATIVE_LAUNCH_FEE = 0.0005 ether; // paid in ETH by every launch after the genesis one
    uint32 internal constant ANTI_SNIPE_START = 99_000_000; // 99% total fee at launch ...
    uint32 internal constant ANTI_SNIPE_WINDOW = 20; // ... decaying to the normal tax over 20 s
    uint256 internal constant MIN_DIVIDEND_HOLDING = 1e22; // 10,000 tokens
    uint32 internal constant FULL_SHARE = 100_000_000;

    struct LaunchConfig {
        IPoolManager poolManager;
        address treasury; // protocol fee recipient; creator and fee recipient of the genesis token
        address admin; // owner of the factory (the deployer itself, or a wallet that accepts the two-step transfer)
        address priceUpdater; // the bot allowed to re-peg opening ticks (zero = owner only)
        uint256 ethUsd; // ETH price in whole USD, for the opening tick
        uint256 openingMcapUsd; // target opening market cap in whole USD
        address usdc; // registered as a second quote when non-zero (6 decimals assumed)
        address[] dividendExclusions; // holders that never earn dividends on any launch (the Inco CommonVault)
        string genesisName;
        string genesisSymbol;
        string genesisContractURI;
        string genesisLogo; // stored as the "image" metadata key when non-empty (the site reads "image")
        string genesisDescription; // stored as the "description" metadata key when non-empty
        bool launchEnabled; // leave launching open to everyone after the genesis
    }

    struct LaunchDeployment {
        LaunchFactory factory;
        LaunchHook hook;
        FeeEscrow escrow;
        LaunchTokenDeployer tokenDeployer;
        Dividend dividendImpl;
        DividendDeployer dividendDeployer;
        DividendClaimHelper claimHelper;
        AnnouncementRegistry announcements;
        SwapRouter swapRouter;
        LaunchBuyAdapter launchBuyAdapter;
        address launchValidation;
        address operationsLib;
        address genesis;
        PoolId genesisPoolId;
        int24 ethStartTick;
        int24 usdcStartTick; // zero when no USDC quote was registered
    }

    /// @param deployer Account broadcasting (or the test contract): hook deployer, deployers' initializer, first owner
    ///        of the factory and launcher of the genesis token. Hands ownership to `cfg.admin` at the end (pending acceptance).
    /// @param create2Deployer Account executing CREATE2 (the test contract, or the canonical 0x4e59 factory).
    function _deployLaunchpad(LaunchConfig memory cfg, address deployer, address create2Deployer)
        internal
        returns (LaunchDeployment memory d)
    {
        IPoolManager pm = cfg.poolManager;
        bytes32 salt = _mineHookSalt(
            create2Deployer, keccak256(abi.encodePacked(type(LaunchHook).creationCode, abi.encode(pm, deployer)))
        );
        d.hook = new LaunchHook{salt: salt}(pm, deployer);
        d.escrow = new FeeEscrow(pm, address(d.hook));
        d.tokenDeployer = new LaunchTokenDeployer(deployer);
        d.claimHelper = new DividendClaimHelper(address(d.hook));
        d.dividendImpl = new Dividend(WETH, address(d.claimHelper));
        d.dividendDeployer = new DividendDeployer(deployer, d.dividendImpl);
        d.factory = new LaunchFactory(pm, d.hook, d.tokenDeployer, d.dividendDeployer, _initialization(cfg.treasury));
        d.launchValidation = address(d.factory.launchValidation());
        d.operationsLib = address(LaunchOperations);

        d.hook.initialize(address(d.factory), address(d.escrow));
        d.tokenDeployer.initializeFactory(address(d.factory));
        d.dividendDeployer.initializeFactory(address(d.factory));
        d.announcements = new AnnouncementRegistry(address(d.factory));
        d.factory.setAnnouncementRegistry(address(d.announcements));

        // tags our hook's hook data with the payer; WETH where the chain has the OP Stack predeploy
        d.swapRouter = new SwapRouter(pm, address(d.hook), WETH.code.length != 0 ? WETH : address(0));
        d.launchBuyAdapter =
            new LaunchBuyAdapter(address(d.factory), address(d.hook), address(pm), address(d.swapRouter));
        d.factory.setLaunchBuyAdapter(address(d.launchBuyAdapter));

        for (uint256 i; i < cfg.dividendExclusions.length; ++i) {
            d.factory.setDefaultDividendExclusion(cfg.dividendExclusions[i], true);
        }

        if (cfg.priceUpdater != address(0)) d.factory.setPriceUpdater(cfg.priceUpdater);
        d.ethStartTick = _openingTick(cfg.openingMcapUsd, cfg.ethUsd, LAUNCH_SUPPLY, TICK_SPACING);
        d.factory.registerQuote(address(0), d.ethStartTick);
        if (cfg.usdc != address(0)) {
            d.usdcStartTick = _openingTickStable(cfg.openingMcapUsd, 6, LAUNCH_SUPPLY, TICK_SPACING);
            d.factory.registerQuote(cfg.usdc, d.usdcStartTick);
        }
        // re-validates the whole wiring; the genesis launch below needs it on
        d.factory.setLaunchCreationEnabled(true);

        (d.genesis, d.genesisPoolId) = _launchGenesis(d, cfg, deployer);
        // the launch fee applies from the next launch on (the genesis launch above paid none)
        d.factory.setNativeLaunchFee(NATIVE_LAUNCH_FEE);
        if (!cfg.launchEnabled) d.factory.setLaunchCreationEnabled(false);

        // last, while the deployer still owns everything: the admin accepts with `acceptOwnership`
        if (cfg.admin != deployer) d.factory.transferOwnership(cfg.admin);
    }

    /// @dev Genesis: the first token, launched like every token so the whole path is exercised once at deployment.
    ///      Creator and fee recipient are the treasury, tax at the policy minimum (1% buy, 1% sell), the whole creator
    ///      share to the creator, no dividends, anti-snipe on, no launch buy. The salt is mined so the token address
    ///      ends in the factory's suffix.
    function _launchGenesis(LaunchDeployment memory d, LaunchConfig memory cfg, address deployer)
        internal
        returns (address token, PoolId poolId)
    {
        // the metadata keys the site reads back: image, description
        uint256 n = (bytes(cfg.genesisLogo).length != 0 ? 1 : 0) + (bytes(cfg.genesisDescription).length != 0 ? 1 : 0);
        string[] memory keys = new string[](n);
        string[] memory values = new string[](n);
        uint256 k;
        if (bytes(cfg.genesisLogo).length != 0) {
            keys[k] = "image";
            values[k++] = cfg.genesisLogo;
        }
        if (bytes(cfg.genesisDescription).length != 0) {
            keys[k] = "description";
            values[k++] = cfg.genesisDescription;
        }
        LaunchFactoryCore.LaunchParams memory params = LaunchFactoryCore.LaunchParams({
            creator: cfg.treasury,
            feeSlots: new LaunchHook.FeeSlotInput[](0),
            tokenName: cfg.genesisName,
            tokenSymbol: cfg.genesisSymbol,
            tokenContractURI: cfg.genesisContractURI,
            creatorSalt: bytes32(0),
            quoteToken: address(0),
            expectedConfigVersion: d.factory.configVersion(),
            deadline: uint64(block.timestamp + 1 hours),
            metadataEditable: false,
            metadataKeys: keys,
            metadataValues: values,
            taxConfiguration: FeeMath.TaxConfiguration({
                buyTaxRate: MIN_TAX,
                sellTaxRate: MIN_TAX,
                creatorAllocationShare: FULL_SHARE,
                burnAllocationShare: 0,
                dividendAllocationShare: 0,
                integratorAllocationShare: 0,
                minimumDividendHolding: 0
            }),
            creatorFeeRecipient: cfg.treasury,
            integratorFeeRecipient: address(0),
            antiSnipeEnabled: true
        });
        // the init code hash depends on every genesis parameter, so it is read once the params are final
        bytes32 initCodeHash = d.factory.launchTokenInitCodeHash(params);
        params.creatorSalt = _mineCreatorSalt(deployer, address(d.tokenDeployer), initCodeHash);
        (token, poolId) = d.factory.createLaunch(params);
        require((uint160(token) & 0xffff) == TOKEN_ADDRESS_SUFFIX, "genesis suffix");
    }

    function _initialization(address treasury)
        internal
        pure
        returns (LaunchFactoryCore.FactoryInitialization memory init)
    {
        init.launchSupply = LAUNCH_SUPPLY;
        init.tickSpacing = TICK_SPACING;
        init.taxPolicy = FeeMath.TaxPolicy({
            taxFeeBounds: FeeMath.TaxFeeBounds({
                minimumBuyTaxRate: MIN_TAX,
                maximumBuyTaxRate: MAX_TAX,
                minimumSellTaxRate: MIN_TAX,
                maximumSellTaxRate: MAX_TAX
            }),
            protocolFeeConfiguration: FeeMath.ProtocolFeeConfiguration({
                protocolTaxShare: PROTOCOL_TAX_SHARE,
                minimumProtocolFeeRate: MIN_PROTOCOL_FEE_RATE,
                maximumProtocolFeeRate: MAX_PROTOCOL_FEE_RATE,
                protocolFeeRecipient: treasury
            }),
            antiSnipeConfiguration: FeeMath.AntiSnipeConfiguration({
                startTotalFeeRate: ANTI_SNIPE_START, windowSeconds: ANTI_SNIPE_WINDOW
            }),
            minimumDividendHoldingRequirement: MIN_DIVIDEND_HOLDING
        });
        // one band: the whole supply from the opening price to the edge
        init.bandTemplate = new LaunchFactoryCore.Band[](1);
        init.bandTemplate[0] = LaunchFactoryCore.Band({lowerOffset: 0, upperOffset: TAIL, supplyShareBps: 10_000});
    }

    /// @notice Opening tick of a native-ETH quote in the token0 frame (price = ETH per token, both 18 decimals), from
    ///         a target opening market cap: price = mcapUsd / (ethUsd * supply / 1e18), so
    ///         sqrtPriceX96 = sqrt(mcapUsd * 1e18 * 2^192 / (ethUsd * supply)); the tick of that price is then
    ///         floored to a multiple of `spacing` (the market cap lands at or just below the target).
    ///         Reference: the Base deployment's -198600 is 2.37 ETH of market cap, i.e. 5,000 USD at 2,100 USD/ETH.
    function _openingTick(uint256 mcapUsd, uint256 ethUsd, uint256 supply, int24 spacing)
        internal
        pure
        returns (int24 tick)
    {
        require(mcapUsd != 0 && ethUsd != 0, "ETH_USD and OPENING_MCAP_USD required");
        uint256 ratioX192 = FullMath.mulDiv(mcapUsd * 1e18, 1 << 192, ethUsd * supply);
        uint256 sqrtPriceX96 = FixedPointMathLib.sqrt(ratioX192);
        require(
            sqrtPriceX96 >= TickMath.MIN_SQRT_PRICE && sqrtPriceX96 < TickMath.MAX_SQRT_PRICE,
            "opening price out of range"
        );
        // forge-lint: disable-next-item(unsafe-typecast) bounded by MAX_SQRT_PRICE (a uint160) just above
        tick = TickMath.getTickAtSqrtPrice(uint160(sqrtPriceX96));
        tick -= ((tick % spacing) + spacing) % spacing; // floor toward -infinity
        require(tick >= TickMath.MIN_TICK + spacing && tick <= TickMath.MAX_TICK - spacing, "opening tick out of range");
    }

    /// @notice Opening tick of a USD stablecoin quote in the token0 frame (price = quote base units per token base
    ///         unit): price = mcapUsd * 10^quoteDecimals / supply, floored to a multiple of `spacing`.
    function _openingTickStable(uint256 mcapUsd, uint8 quoteDecimals, uint256 supply, int24 spacing)
        internal
        pure
        returns (int24 tick)
    {
        require(mcapUsd != 0, "OPENING_MCAP_USD required");
        uint256 ratioX192 = FullMath.mulDiv(mcapUsd * 10 ** quoteDecimals, 1 << 192, supply);
        uint256 sqrtPriceX96 = FixedPointMathLib.sqrt(ratioX192);
        require(
            sqrtPriceX96 >= TickMath.MIN_SQRT_PRICE && sqrtPriceX96 < TickMath.MAX_SQRT_PRICE,
            "opening price out of range"
        );
        // forge-lint: disable-next-item(unsafe-typecast) bounded by MAX_SQRT_PRICE (a uint160) just above
        tick = TickMath.getTickAtSqrtPrice(uint160(sqrtPriceX96));
        tick -= ((tick % spacing) + spacing) % spacing; // floor toward -infinity
        require(tick >= TickMath.MIN_TICK + spacing && tick <= TickMath.MAX_TICK - spacing, "opening tick out of range");
    }

    /// @dev CREATE2 salt giving the hook an address whose low 14 bits are exactly its permission flags.
    function _mineHookSalt(address create2Deployer, bytes32 initCodeHash) internal view returns (bytes32) {
        uint160 mask = uint160(Hooks.ALL_HOOK_MASK);
        // constant memory: one scratch buffer rewritten per candidate (per-try allocation made the simulation run
        // out of gas on the quadratic memory cost once a search needed ~100k tries)
        for (uint256 i; i < 400_000; ++i) {
            uint256 raw;
            assembly ("memory-safe") {
                let ptr := mload(0x40)
                mstore8(ptr, 0xff)
                mstore(add(ptr, 0x01), shl(96, create2Deployer))
                mstore(add(ptr, 0x15), i)
                mstore(add(ptr, 0x35), initCodeHash)
                raw := and(keccak256(ptr, 0x55), 0xffffffffffffffffffffffffffffffffffffffff)
            }
            // forge-lint: disable-next-item(unsafe-typecast) masked to 160 bits above
            address a = address(uint160(raw));
            if (uint160(a) & mask == HOOK_FLAGS && a.code.length == 0) return bytes32(i);
        }
        revert("hook salt not found");
    }

    /// @dev `creatorSalt` such that the token the factory predicts for `creator` ends in the suffix: the factory scopes the
    ///      salt as keccak256(abi.encode(creator, creatorSalt)) and the deployer uses CREATE2 with it. One in 65,536
    ///      salts matches; the cap makes a miss astronomically unlikely and a bug loud.
    function _mineCreatorSalt(address creator, address tokenDeployer, bytes32 initCodeHash)
        internal
        pure
        returns (bytes32)
    {
        // constant memory: the same scratch buffer is rewritten on every candidate (see _mineHookSalt)
        for (uint256 i; i < 4_000_000; ++i) {
            uint256 a;
            assembly ("memory-safe") {
                let ptr := mload(0x40)
                mstore(ptr, creator)
                mstore(add(ptr, 0x20), i)
                let scoped := keccak256(ptr, 0x40)
                mstore8(ptr, 0xff)
                mstore(add(ptr, 0x01), shl(96, tokenDeployer))
                mstore(add(ptr, 0x15), scoped)
                mstore(add(ptr, 0x35), initCodeHash)
                a := and(keccak256(ptr, 0x55), 0xffffffffffffffffffffffffffffffffffffffff)
            }
            if (a & 0xffff == TOKEN_ADDRESS_SUFFIX) return bytes32(i);
        }
        revert("creator salt not found");
    }
}
