// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

// Audit PoCs (narrow scan 20261123, part C): the deploy library's wiring, numbers, opening tick, the genesis launch,
// hook salt mining and the two-step ownership hand-over. Local PoolManager; WETH9Mock etched at the OP predeploy.

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchDeployLib} from "../../script/LaunchDeployLib.sol";
import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {FeeMath} from "../../src/launchpad/FeeMath.sol";
import {WETH9Mock} from "../mocks/WETH9Mock.sol";
import {HookMiner} from "../utils/HookMiner.sol";

contract DeployLibAudit is Test, LaunchDeployLib {
    using StateLibrary for IPoolManager;

    address internal constant DET_FACTORY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    // runtime code of the canonical deterministic-deployment proxy (the same bytes on every chain)
    bytes internal constant CREATE2_FACTORY_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

    PoolManager internal pm;
    LaunchConfig internal cfg;
    LaunchDeployment internal d;
    address internal treasury = makeAddr("treasury");
    address internal admin = makeAddr("admin");
    address internal updater = makeAddr("updater");

    function setUp() public {
        WETH9Mock w = new WETH9Mock();
        vm.etch(WETH, address(w).code);
        pm = new PoolManager(address(this));
        cfg.poolManager = pm;
        cfg.treasury = treasury;
        cfg.admin = admin;
        cfg.priceUpdater = updater;
        cfg.ethUsd = 2100;
        cfg.openingMcapUsd = 5000;
        cfg.genesisName = "Rdctd Genesis";
        cfg.genesisSymbol = "GENESIS";
        cfg.genesisContractURI = "ipfs://uri";
        cfg.genesisLogo = "ipfs://logo";
        cfg.launchEnabled = true;
        d = _deployLaunchpad(cfg, address(this), address(this));
    }

    // ---------------------------------------------------------------- opening tick

    function test_openingTick_matchesBaseReference() public pure {
        // Base registered -198600 for ETH: 5,000 USD of market cap at 2,100 USD/ETH
        assertEq(_openingTick(5000, 2100, 1e27, 200), -198_600);
        // at 3,000 USD/ETH (the testnet default) the same 5,000 USD target lands 3,600 ticks lower
        assertEq(_openingTick(5000, 3000, 1e27, 200), -202_200);
    }

    function test_openingTick_registeredAsEthQuote() public view {
        assertEq(d.ethStartTick, -198_600);
        (bool registered, uint8 decimals, int24 frame) = d.factory.quoteConfig(address(0));
        assertTrue(registered);
        assertEq(decimals, 18);
        assertEq(frame, -198_600);
    }

    /// @dev The tick is a multiple of the spacing and the market cap at that tick is at or below the target, while
    ///      one spacing higher it is above the target (floor toward -infinity in the token0 frame).
    function testFuzz_openingTick_flooredToSpacing(uint256 mcapUsd, uint256 ethUsd) public pure {
        mcapUsd = bound(mcapUsd, 100, 1_000_000_000);
        ethUsd = bound(ethUsd, 1, 1_000_000);
        int24 tick = _openingTick(mcapUsd, ethUsd, 1e27, 200);
        assertEq(tick % 200, 0, "aligned");
        uint256 target = FullMath.mulDiv(mcapUsd * 1e18, 1 << 192, ethUsd * 1e27);
        uint256 lo = uint256(TickMath.getSqrtPriceAtTick(tick));
        uint256 hi = uint256(TickMath.getSqrtPriceAtTick(tick + 200));
        assertLe(lo * lo, target, "price at tick <= target");
        assertGt(hi * hi, target, "price one spacing up > target");
    }

    function test_openingTick_rejectsZeroAndAbsurd() public {
        vm.expectRevert(bytes("ETH_USD and OPENING_MCAP_USD required"));
        this.openingTick(0, 2100, 1e27, 200);
        vm.expectRevert(bytes("ETH_USD and OPENING_MCAP_USD required"));
        this.openingTick(5000, 0, 1e27, 200);
        // price far above MAX_SQRT_PRICE: mcap 1e30 USD at 1 USD/ETH
        vm.expectRevert();
        this.openingTick(1e30, 1, 1e27, 200);
    }

    function openingTick(uint256 a, uint256 b, uint256 c, int24 s) external pure returns (int24) {
        return _openingTick(a, b, c, s);
    }

    // ---------------------------------------------------------------- wiring & numbers

    function test_wiring_matchesValidateFactoryWiring() public view {
        assertTrue(d.factory.launchCreationEnabled());
        assertEq(d.factory.owner(), address(this), "deployer still owner");
        assertEq(d.factory.pendingOwner(), admin, "admin pending");
        assertEq(d.hook.factory(), address(d.factory));
        assertEq(d.hook.feeEscrow(), address(d.escrow));
        assertTrue(d.hook.wired());
        assertEq(address(d.escrow.hook()), address(d.hook));
        assertEq(d.claimHelper.factory(), address(d.factory));
        assertEq(d.factory.announcementRegistry(), address(d.announcements));
        assertEq(d.announcements.factory(), address(d.factory));
        assertEq(d.factory.launchBuyAdapter(), address(d.launchBuyAdapter));
        assertEq(d.launchBuyAdapter.swapCaller(), address(d.swapRouter));
        assertEq(d.factory.priceUpdater(), updater);
        assertEq(address(d.factory.poolManager()), address(pm));
        // hook address carries exactly its permission bits
        assertEq(uint160(address(d.hook)) & uint160(Hooks.ALL_HOOK_MASK), 0x2ACC);
        assertEq(HOOK_FLAGS, 0x2ACC);
    }

    function test_factoryInitialization_equalsBase() public view {
        assertEq(d.factory.launchSupply(), 1e27);
        assertEq(d.factory.tickSpacing(), 200);
        FeeMath.TaxPolicy memory p = d.factory.taxPolicy();
        assertEq(p.taxFeeBounds.minimumBuyTaxRate, 1_000_000);
        assertEq(p.taxFeeBounds.maximumBuyTaxRate, 10_000_000);
        assertEq(p.taxFeeBounds.minimumSellTaxRate, 1_000_000);
        assertEq(p.taxFeeBounds.maximumSellTaxRate, 10_000_000);
        assertEq(p.protocolFeeConfiguration.protocolTaxShare, 10_000_000);
        // our own terms from here on: the protocol floor is 0.2% of volume and every launch after genesis pays a fee
        assertEq(p.protocolFeeConfiguration.minimumProtocolFeeRate, 500_000);
        assertEq(p.protocolFeeConfiguration.maximumProtocolFeeRate, 1_000_000);
        assertEq(p.protocolFeeConfiguration.protocolFeeRecipient, treasury);
        assertEq(p.antiSnipeConfiguration.startTotalFeeRate, 99_000_000);
        assertEq(p.antiSnipeConfiguration.windowSeconds, 20);
        assertEq(p.minimumDividendHoldingRequirement, 1e22);
        LaunchFactoryCore.Band[] memory bands = d.factory.bandTemplate();
        assertEq(bands.length, 1);
        assertEq(bands[0].lowerOffset, 0);
        assertEq(bands[0].upperOffset, type(int24).max);
        assertEq(bands[0].supplyShareBps, 10_000);
        assertEq(d.factory.nativeLaunchFee(), 0.0005 ether);
    }

    // ---------------------------------------------------------------- genesis launch

    function test_ballastGenesis_creatorIsTreasuryNotDeployer() public view {
        LaunchFactoryCore.CreatorRights memory r = d.factory.creatorRights(d.genesis);
        assertEq(r.originalCreator, treasury, "originalCreator of record");
        assertEq(r.currentCreator, treasury);
        assertEq(r.creatorFeeRecipient, treasury);
        assertEq(d.factory.currentCreatorOf(d.genesis), treasury);
        assertEq(uint160(d.genesis) & 0xffff, 0xdc7d);
        assertEq(IERC20(d.genesis).totalSupply(), 1e27);
        (
            bool initialized,
            bool tokenIsCurrency0,
            address token,
            address quoteToken,
            address currentCreator,
            address creatorFeeRecipient,,,,
            bool antiSnipeEnabled,,
            address dividend,
            FeeMath.TaxConfiguration memory tax
        ) = d.hook.poolConfig(d.genesisPoolId);
        assertTrue(initialized);
        assertFalse(tokenIsCurrency0, "native ETH is currency0");
        assertEq(token, d.genesis);
        assertEq(quoteToken, address(0));
        assertEq(currentCreator, treasury);
        assertEq(creatorFeeRecipient, treasury);
        assertTrue(antiSnipeEnabled);
        assertEq(dividend, address(0));
        assertEq(tax.buyTaxRate, 1_000_000);
        assertEq(tax.sellTaxRate, 1_000_000);
        assertEq(tax.creatorAllocationShare, 100_000_000);
        // pool opened at +198600 in the pool's own (token1) frame, the whole supply seeded below it
        (, int24 tick,,) = IPoolManager(address(pm)).getSlot0(d.genesisPoolId);
        assertEq(tick, 198_600);
        int24 minUsable = (TickMath.MIN_TICK / 200) * 200;
        (uint128 liq,,) =
            IPoolManager(address(pm)).getPositionInfo(d.genesisPoolId, address(d.hook), minUsable, 198_600, bytes32(0));
        assertGt(liq, 0, "seeded");
        // the whole supply is in the pool except the rounding dust LiquidityAmounts leaves in the hook
        assertEq(IERC20(d.genesis).balanceOf(address(pm)) + IERC20(d.genesis).balanceOf(address(d.hook)), 1e27);
        assertLt(IERC20(d.genesis).balanceOf(address(d.hook)), 1e6, "dust only");
    }

    // ---------------------------------------------------------------- Ownable2Step hand-over

    function test_ownership_pendingUntilAdminAccepts() public {
        // the deployer keeps every owner power until the admin accepts
        d.factory.setPriceUpdater(address(0));
        assertEq(d.factory.priceUpdater(), address(0));
        vm.prank(makeAddr("stranger"));
        vm.expectRevert();
        d.factory.acceptOwnership();
        vm.prank(admin);
        d.factory.acceptOwnership();
        assertEq(d.factory.owner(), admin);
        assertEq(d.factory.pendingOwner(), address(0));
        vm.expectRevert();
        d.factory.setPriceUpdater(updater); // deployer has lost it
    }

    // ---------------------------------------------------------------- CREATE2 hook salt

    /// @dev A stranger who front-runs the mined salt through the public CREATE2 factory can only deploy the same init
    ///      code, so the hook at that address is still bound to our deployer; different constructor args land
    ///      elsewhere. Our own deployment then fails loudly and a re-mine skips the occupied address.
    function test_hookSalt_frontRunCannotSquatWithOtherArgs() public {
        vm.etch(DET_FACTORY, CREATE2_FACTORY_CODE);
        bytes memory initCode = abi.encodePacked(type(LaunchHook).creationCode, abi.encode(pm, address(this)));
        bytes32 salt = _mineHookSalt(DET_FACTORY, keccak256(initCode));
        address predicted = HookMiner.computeAddress(DET_FACTORY, salt, keccak256(initCode));

        address stranger = makeAddr("stranger");
        // 1. same salt, same init code: the stranger deploys OUR hook (deployer = address(this))
        vm.prank(stranger);
        (bool ok, bytes memory ret) = DET_FACTORY.call(abi.encodePacked(salt, initCode));
        assertTrue(ok);
        address squatted = address(bytes20(ret));
        assertEq(squatted, predicted);
        assertEq(LaunchHook(squatted).deployer(), address(this), "constructor args are inside the init code");
        vm.prank(stranger);
        vm.expectRevert(LaunchHook.NotDeployer.selector);
        LaunchHook(squatted).initialize(address(1), address(2));

        // 2. same salt, stranger as deployer arg: a different address (and almost surely invalid flag bits)
        bytes memory otherInit = abi.encodePacked(type(LaunchHook).creationCode, abi.encode(pm, stranger));
        assertTrue(HookMiner.computeAddress(DET_FACTORY, salt, keccak256(otherInit)) != predicted);

        // 3. our deployment with the now-taken salt fails (the 0x4e59 proxy burns the whole gas budget on a failed
        //    CREATE2: a squatted address costs the deployer one full-gas-limit transaction); re-mining skips it
        (ok,) = DET_FACTORY.call{gas: 5_000_000}(abi.encodePacked(salt, initCode));
        assertFalse(ok, "address occupied");
        bytes32 salt2 = _mineHookSalt(DET_FACTORY, keccak256(initCode));
        assertTrue(salt2 != salt);
        assertEq(HookMiner.computeAddress(DET_FACTORY, salt2, keccak256(initCode)).code.length, 0);
    }

    function test_hookSalt_maskRequiresExactFlags() public {
        // one extra permission bit (afterInitialize) at an otherwise matching address is rejected by the constructor
        bytes memory initCode = abi.encodePacked(type(LaunchHook).creationCode, abi.encode(pm, address(this)));
        uint160 wrongFlags = HOOK_FLAGS | uint160(Hooks.AFTER_INITIALIZE_FLAG);
        (address predicted, bytes32 salt) = HookMiner.find(address(this), wrongFlags, keccak256(initCode));
        vm.expectRevert(abi.encodeWithSelector(Hooks.HookAddressNotValid.selector, predicted));
        this.deployHookWithSalt(salt);
    }

    function deployHookWithSalt(bytes32 salt) external {
        new LaunchHook{salt: salt}(pm, address(this));
    }
}
