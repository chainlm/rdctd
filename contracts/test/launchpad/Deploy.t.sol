// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {LaunchBase} from "./LaunchBase.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";

import {LaunchFactory} from "../../src/launchpad/LaunchFactory.sol";
import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {FeeEscrow} from "../../src/launchpad/FeeEscrow.sol";
import {Dividend} from "../../src/launchpad/Dividend.sol";
import {DividendDeployer} from "../../src/launchpad/DividendDeployer.sol";
import {DividendClaimHelper} from "../../src/launchpad/DividendClaimHelper.sol";
import {LaunchTokenDeployer} from "../../src/launchpad/LaunchTokenDeployer.sol";
import {AnnouncementRegistry} from "../../src/launchpad/AnnouncementRegistry.sol";
import {LaunchValidation} from "../../src/launchpad/LaunchValidation.sol";
import {LaunchToken} from "../../src/launchpad/LaunchToken.sol";
import {FeeMath} from "../../src/launchpad/FeeMath.sol";
import {HookMiner} from "../utils/HookMiner.sol";
import {WETH9Mock} from "../mocks/WETH9Mock.sol";

/// @notice The documented deploy order is the only one the reciprocal wiring checks accept.
contract DeployTest is LaunchBase {
    PoolManager internal pm;
    WETH9Mock internal w;
    uint256 internal hookSaltCursor;

    /// @dev Do not deploy the shared suite; every test builds its own pieces.
    function setUp() public override {
        pm = new PoolManager(address(this));
        w = new WETH9Mock();
    }

    /// @dev Each hook needs its own salt (same init code, same deployer): keep a cursor across deployments.
    function mineHook(IPoolManager manager, address deployer) internal returns (LaunchHook h) {
        bytes memory initCode = abi.encodePacked(type(LaunchHook).creationCode, abi.encode(manager, deployer));
        (address predicted, bytes32 salt) =
            HookMiner.find(address(this), HOOK_FLAGS, keccak256(initCode), hookSaltCursor);
        hookSaltCursor = uint256(salt) + 1;
        h = new LaunchHook{salt: salt}(manager, deployer);
        assertEq(address(h), predicted);
    }

    struct Suite {
        LaunchHook hook;
        FeeEscrow escrow;
        DividendClaimHelper helper;
        Dividend impl;
        DividendDeployer dd;
        LaunchTokenDeployer td;
        LaunchFactory f;
        AnnouncementRegistry reg;
    }

    /// @dev Steps 1..7 of the documented order (nothing wired yet).
    function deployUnwired() internal returns (Suite memory s) {
        s.hook = mineHook(pm, address(this));
        s.escrow = new FeeEscrow(pm, address(s.hook));
        s.helper = new DividendClaimHelper(address(s.hook));
        s.impl = new Dividend(address(w), address(s.helper));
        s.dd = new DividendDeployer(address(this), s.impl);
        s.td = new LaunchTokenDeployer(address(this));
        s.f = new LaunchFactory(pm, s.hook, s.td, s.dd, baseInitialization());
    }

    function wire(Suite memory s) internal {
        s.hook.initialize(address(s.f), address(s.escrow));
        s.td.initializeFactory(address(s.f));
        s.dd.initializeFactory(address(s.f));
        s.reg = new AnnouncementRegistry(address(s.f));
        s.f.setAnnouncementRegistry(address(s.reg));
        // point the base helpers at this suite
        poolManager = pm;
        hook = s.hook;
        escrow = s.escrow;
        claimHelper = s.helper;
        dividendImpl = s.impl;
        dividendDeployer = s.dd;
        tokenDeployer = s.td;
        factory = s.f;
        registry = s.reg;
    }

    // ============================================================
    //                        HAPPY PATH
    // ============================================================

    function test_documentedOrder_passes() public {
        Suite memory s = deployUnwired();
        assertFalse(s.hook.wired());
        assertEq(s.hook.factory(), address(0));
        assertEq(s.td.factory(), address(0));
        assertEq(s.dd.factory(), address(0));
        assertEq(address(s.f.hook()), address(s.hook));
        assertEq(address(s.f.poolManager()), address(pm));
        assertEq(s.f.configVersion(), 1, "genesis version");
        assertFalse(s.f.launchCreationEnabled());

        vm.expectEmit(address(s.hook));
        emit LaunchHook.Wired(address(s.f), address(s.escrow));
        wire(s);
        assertTrue(s.hook.wired());
        assertEq(s.hook.factory(), address(s.f));
        assertEq(s.hook.feeEscrow(), address(s.escrow));
        assertEq(s.td.factory(), address(s.f));
        assertEq(s.dd.factory(), address(s.f));
        assertEq(s.helper.factory(), address(s.f), "claim helper resolves the factory through the hook");
        assertEq(s.f.announcementRegistry(), address(s.reg));

        // quotes can be registered before enabling; launches cannot happen yet
        s.f.registerQuote(NATIVE, ETH_START_TICK);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.expectedConfigVersion = s.f.configVersion();
        bytes32 initCodeHash = s.f.launchTokenInitCodeHash(p);
        (p.creatorSalt,) = HookMiner.findCreatorSalt(address(s.td), creatorA, initCodeHash, 0xdc7d, 0);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactory.LaunchCreationDisabled.selector);
        s.f.createLaunch(p);

        s.f.setLaunchCreationEnabled(true);
        assertTrue(s.f.launchCreationEnabled());
        p.expectedConfigVersion = s.f.configVersion();
        vm.prank(creatorA);
        (address token, PoolId poolId) = s.f.createLaunch(p);
        assertEq(uint160(token) & 0xffff, 0xdc7d);
        assertTrue(PoolId.unwrap(poolId) != bytes32(0));
        // toggling off and on re-runs the wiring validation on a complete suite
        s.f.setLaunchCreationEnabled(false);
        s.f.setLaunchCreationEnabled(true);
    }

    // ============================================================
    //                        HOOK
    // ============================================================

    function test_hook_requiresMinedAddressAndSaneWiring() public {
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectRevert(abi.encodeWithSelector(Hooks.HookAddressNotValid.selector, next));
        new LaunchHook(pm, address(this)); // plain CREATE: permission bits do not match
        // a mined address with bad constructor args
        bytes memory initCode = abi.encodePacked(type(LaunchHook).creationCode, abi.encode(pm, address(0)));
        (, bytes32 salt) = HookMiner.find(address(this), HOOK_FLAGS, keccak256(initCode));
        vm.expectRevert(LaunchHook.BadWiring.selector);
        new LaunchHook{salt: salt}(pm, address(0));
        initCode = abi.encodePacked(type(LaunchHook).creationCode, abi.encode(pm, address(pm)));
        (, salt) = HookMiner.find(address(this), HOOK_FLAGS, keccak256(initCode));
        vm.expectRevert(LaunchHook.BadWiring.selector);
        new LaunchHook{salt: salt}(pm, address(pm));
        initCode = abi.encodePacked(type(LaunchHook).creationCode, abi.encode(stranger, address(this)));
        (, salt) = HookMiner.find(address(this), HOOK_FLAGS, keccak256(initCode));
        vm.expectRevert(LaunchHook.BadWiring.selector);
        new LaunchHook{salt: salt}(IPoolManager(stranger), address(this));
        // the permission set is exactly the documented one
        LaunchHook h = mineHook(pm, address(this));
        assertEq(uint160(address(h)) & Hooks.ALL_HOOK_MASK, 0x2ACC);
        assertEq(h.deployer(), address(this));
    }

    function test_hook_initializeRequiresFactoryAndEscrow() public {
        Suite memory s = deployUnwired();
        vm.prank(stranger);
        vm.expectRevert(LaunchHook.NotDeployer.selector);
        s.hook.initialize(address(s.f), address(s.escrow));
        vm.expectRevert(LaunchHook.ZeroAddress.selector);
        s.hook.initialize(address(0), address(s.escrow));
        vm.expectRevert(LaunchHook.ZeroAddress.selector);
        s.hook.initialize(address(s.f), address(0));
        vm.expectRevert(LaunchHook.BadWiring.selector);
        s.hook.initialize(stranger, address(s.escrow)); // factory without code (deployed later than the hook)
        vm.expectRevert(LaunchHook.BadWiring.selector);
        s.hook.initialize(address(s.f), stranger);
        // a factory bound to another hook, an escrow bound to another hook / pool manager
        Suite memory other = deployUnwired();
        vm.expectRevert(LaunchHook.BadWiring.selector);
        s.hook.initialize(address(other.f), address(s.escrow));
        vm.expectRevert(LaunchHook.BadWiring.selector);
        s.hook.initialize(address(s.f), address(other.escrow));
        PoolManager pm2 = new PoolManager(address(this));
        FeeEscrow foreign = new FeeEscrow(pm2, address(s.hook));
        vm.expectRevert(LaunchHook.BadWiring.selector);
        s.hook.initialize(address(s.f), address(foreign));
        // correct, once
        s.hook.initialize(address(s.f), address(s.escrow));
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        s.hook.initialize(address(s.f), address(s.escrow));
        vm.prank(stranger);
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        s.hook.initialize(address(s.f), address(s.escrow));
    }

    // ============================================================
    //                        ESCROW / DIVIDEND PIECES
    // ============================================================

    function test_escrowAndHelper_needTheHookFirst() public {
        // the hook address is known before deployment, but the escrow refuses a codeless hook
        bytes memory initCode = abi.encodePacked(type(LaunchHook).creationCode, abi.encode(pm, address(this)));
        (address predicted,) = HookMiner.find(address(this), HOOK_FLAGS, keccak256(initCode));
        vm.expectRevert(FeeEscrow.ZeroAddress.selector);
        new FeeEscrow(pm, predicted);
        vm.expectRevert(DividendClaimHelper.InvalidConfiguration.selector);
        new DividendClaimHelper(predicted);
        vm.expectRevert(Dividend.InvalidConfiguration.selector);
        new Dividend(address(w), predicted);
        vm.expectRevert(DividendDeployer.InvalidConfiguration.selector);
        new DividendDeployer(address(this), Dividend(payable(predicted)));
        Dividend impl = new Dividend(address(w), address(new DividendClaimHelper(address(pm))));
        vm.expectRevert(DividendDeployer.InvalidConfiguration.selector);
        new DividendDeployer(address(0), impl);
        vm.expectRevert(LaunchTokenDeployer.InvalidConfig.selector);
        new LaunchTokenDeployer(address(0));
    }

    // ============================================================
    //                        FACTORY
    // ============================================================

    function test_factory_rejectsIncompleteOrForeignPieces() public {
        Suite memory s = deployUnwired();
        LaunchFactoryCore.FactoryInitialization memory init = baseInitialization();
        bytes memory initCode = abi.encodePacked(type(LaunchHook).creationCode, abi.encode(pm, address(this)));
        (address predictedHook,) = HookMiner.find(address(this), HOOK_FLAGS, keccak256(initCode), hookSaltCursor);
        assertEq(predictedHook.code.length, 0, "a valid hook address that is not deployed yet");

        // hook must exist and sit on the same PoolManager
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        new LaunchFactory(pm, LaunchHook(predictedHook), s.td, s.dd, init);
        PoolManager pm2 = new PoolManager(address(this));
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        new LaunchFactory(pm2, s.hook, s.td, s.dd, init);
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        new LaunchFactory(IPoolManager(address(0)), s.hook, s.td, s.dd, init);

        // deployers must be fresh (not yet bound to a factory)
        wire(s);
        DividendDeployer freshDd = new DividendDeployer(address(this), s.impl);
        LaunchTokenDeployer freshTd = new LaunchTokenDeployer(address(this));
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        new LaunchFactory(pm, s.hook, s.td, freshDd, init);
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        new LaunchFactory(pm, s.hook, freshTd, s.dd, init);
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        new LaunchFactory(pm, s.hook, LaunchTokenDeployer(address(0)), freshDd, init);

        // the dividend implementation's claim helper must point at this hook
        LaunchHook other = mineHook(pm, address(this));
        DividendClaimHelper otherHelper = new DividendClaimHelper(address(other));
        Dividend otherImpl = new Dividend(address(w), address(otherHelper));
        DividendDeployer otherDd = new DividendDeployer(address(this), otherImpl);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        new LaunchFactory(pm, s.hook, freshTd, otherDd, init);

        // genesis economics are validated like their setters
        init = baseInitialization();
        init.taxPolicy.protocolFeeConfiguration.protocolFeeRecipient = address(s.hook);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        new LaunchFactory(pm, s.hook, freshTd, freshDd, init);
        init = baseInitialization();
        init.launchSupply = 1;
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        new LaunchFactory(pm, s.hook, freshTd, freshDd, init);
        init = baseInitialization();
        init.tickSpacing = 0;
        vm.expectRevert(LaunchFactoryCore.OutOfBounds.selector);
        new LaunchFactory(pm, s.hook, freshTd, freshDd, init);
        init = baseInitialization();
        init.bandTemplate[0].supplyShareBps = 9999;
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        new LaunchFactory(pm, s.hook, freshTd, freshDd, init);
        init = baseInitialization();
        init.taxPolicy.taxFeeBounds.minimumBuyTaxRate = MAX_TAX + 1;
        vm.expectRevert(FeeMath.InvalidTaxBounds.selector);
        new LaunchFactory(pm, s.hook, freshTd, freshDd, init);
        // and a sane genesis with fresh deployers still works
        LaunchFactory ok = new LaunchFactory(pm, s.hook, freshTd, freshDd, baseInitialization());
        assertEq(ok.launchSupply(), SUPPLY);
    }

    function test_deployers_initializeFactoryChecks() public {
        Suite memory s = deployUnwired();
        vm.prank(stranger);
        vm.expectRevert(LaunchTokenDeployer.Unauthorized.selector);
        s.td.initializeFactory(address(s.f));
        vm.expectRevert(LaunchTokenDeployer.InvalidConfig.selector);
        s.td.initializeFactory(address(0));
        vm.expectRevert(LaunchTokenDeployer.InvalidConfig.selector);
        s.td.initializeFactory(stranger);
        Suite memory other = deployUnwired();
        vm.expectRevert(LaunchTokenDeployer.InvalidConfig.selector);
        s.td.initializeFactory(address(other.f)); // that factory names a different deployer
        s.td.initializeFactory(address(s.f));
        vm.expectRevert(LaunchTokenDeployer.AlreadyInitialized.selector);
        s.td.initializeFactory(address(s.f));

        vm.prank(stranger);
        vm.expectRevert(DividendDeployer.Unauthorized.selector);
        s.dd.initializeFactory(address(s.f));
        vm.expectRevert(DividendDeployer.InvalidConfiguration.selector);
        s.dd.initializeFactory(stranger);
        vm.expectRevert(DividendDeployer.InvalidConfiguration.selector);
        s.dd.initializeFactory(address(other.f));
        s.dd.initializeFactory(address(s.f));
        vm.expectRevert(DividendDeployer.AlreadyInitialized.selector);
        s.dd.initializeFactory(address(s.f));
        // deployers refuse to deploy for anyone but their factory
        vm.expectRevert(LaunchTokenDeployer.Unauthorized.selector);
        s.td.deploy(bytes32(0), _genesis(address(s.f), address(s.hook)));
        vm.expectRevert(DividendDeployer.Unauthorized.selector);
        s.dd.deploy(bytes32(0));
    }

    function _genesis(address f, address h) internal pure returns (LaunchToken.GenesisParams memory g) {
        g.factory = f;
        g.tokenName = "x";
        g.tokenSymbol = "x";
        g.initialRecipient = h;
        g.initialSupply = 1;
        g.metadataKeys = new string[](0);
        g.metadataValues = new string[](0);
    }

    // ============================================================
    //                        ENABLE GATE
    // ============================================================

    function test_enable_requiresEveryWiringStep() public {
        Suite memory s = deployUnwired();
        // nothing wired: no registry
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        s.f.setLaunchCreationEnabled(true);
        // registry only
        s.reg = new AnnouncementRegistry(address(s.f));
        s.f.setAnnouncementRegistry(address(s.reg));
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        s.f.setLaunchCreationEnabled(true); // hook not wired
        // registry bound to a different factory is refused at set time
        Suite memory other = deployUnwired();
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        other.f.setAnnouncementRegistry(address(s.reg));
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        other.f.setAnnouncementRegistry(stranger);
        // hook wired, deployers not yet
        s.hook.initialize(address(s.f), address(s.escrow));
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        s.f.setLaunchCreationEnabled(true);
        s.td.initializeFactory(address(s.f));
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        s.f.setLaunchCreationEnabled(true); // dividend deployer missing
        s.dd.initializeFactory(address(s.f));
        s.f.setLaunchCreationEnabled(true);
        assertTrue(s.f.launchCreationEnabled());
    }

    function test_enable_ordersOfWiringStepsAreInterchangeable_butAllRequired() public {
        // steps 8..10 may run in any order; only the enable step needs all of them
        Suite memory s = deployUnwired();
        s.dd.initializeFactory(address(s.f));
        s.reg = new AnnouncementRegistry(address(s.f));
        s.f.setAnnouncementRegistry(address(s.reg));
        s.td.initializeFactory(address(s.f));
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        s.f.setLaunchCreationEnabled(true);
        s.hook.initialize(address(s.f), address(s.escrow));
        s.f.setLaunchCreationEnabled(true);
        // the claim helper is bound through the hook, so a different helper in the dividend impl is impossible here
        assertEq(s.helper.factory(), address(s.f));
    }
}
