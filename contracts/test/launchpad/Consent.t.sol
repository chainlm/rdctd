// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {LaunchBase} from "./LaunchBase.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";

import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchConsent} from "../../src/launchpad/LaunchConsent.sol";
import {ILaunchConsent} from "../../src/launchpad/interfaces/ILaunchConsent.sol";
import {FeeMath} from "../../src/launchpad/FeeMath.sol";
import {ConsentIntegrator, SilentIntegrator} from "../mocks/ConsentIntegrator.sol";

/// @notice Thin wrapper to exercise the library's gas accounting directly.
contract ConsentHarness {
    function ask(address integrator, ILaunchConsent.LaunchContext memory context) external view returns (bool) {
        return LaunchConsent.requireConsentFor(integrator, context);
    }
}

/// @notice Integrator that accepts only when it was handed at most the documented 50k gas budget.
contract GasCheckingIntegrator is ILaunchConsent {
    function launchConsent(LaunchContext calldata) external view override returns (bytes4) {
        if (gasleft() > 50_000) return bytes4(keccak256("LAUNCH_REJECTED"));
        return ILaunchConsent.launchConsent.selector;
    }
}

/// @notice Integrator that records what it was asked (for a view call it can only echo it back as the verdict).
contract ContextCheckingIntegrator is ILaunchConsent {
    address public immutable expectedQuote;
    address public immutable expectedCreator;

    constructor(address quote, address creator) {
        expectedQuote = quote;
        expectedCreator = creator;
    }

    function launchConsent(LaunchContext calldata context) external view override returns (bytes4) {
        bool ok = context.quoteToken == expectedQuote && context.creator == expectedCreator
            && context.taxConfiguration.integratorAllocationShare == 20 * 1_000_000 && context.antiSnipeEnabled
            && uint160(context.token) & 0xffff == 0xdc7d;
        return ok ? ILaunchConsent.launchConsent.selector : bytes4(keccak256("LAUNCH_REJECTED"));
    }
}

contract ConsentTest is LaunchBase {
    using PoolIdLibrary for PoolKey;

    ConsentIntegrator internal integrator;

    function setUp() public override {
        super.setUp();
        integrator = new ConsentIntegrator();
    }

    function paramsWithIntegrator(address who) internal view returns (LaunchFactoryCore.LaunchParams memory p) {
        p = defaultParams(NATIVE);
        p.taxConfiguration = taxConfig(5 * PCT, 5 * PCT, 80 * PCT, 0, 0, 20 * PCT, 0);
        p.integratorFeeRecipient = who;
    }

    function test_accept_recordsConsent() public {
        integrator.setMode(ConsentIntegrator.Mode.ACCEPT);
        LaunchFactoryCore.LaunchParams memory p = paramsWithIntegrator(address(integrator));
        (bytes32 salt, address predicted) = mineCreatorSalt(creatorA, p);
        p.creatorSalt = salt;
        PoolId expectedId = poolKeyFor(predicted, NATIVE).toId();
        vm.expectEmit(address(hook));
        emit LaunchConsent.LaunchConsented(expectedId, address(integrator));
        vm.prank(creatorA);
        (, PoolId poolId) = factory.createLaunch(p);
        assertTrue(hook.launchConsented(poolId));
        assertEq(poolCfg(poolId).integratorFeeRecipient, address(integrator));
        // the integrator earns its share like any recipient
        buyExactIn(poolKeyFor(predicted, NATIVE), trader1, 1 ether);
        assertEq(escrow.owed(address(integrator), NATIVE), 0.045 ether * 20 / 100);
    }

    function test_reject_blocksLaunch() public {
        integrator.setMode(ConsentIntegrator.Mode.REJECT);
        LaunchFactoryCore.LaunchParams memory p = paramsWithIntegrator(address(integrator));
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(LaunchConsent.IntegratorRejectedLaunch.selector, address(integrator)));
        factory.createLaunch(p);
        // nothing was recorded: the salt is still free and the launch can be retried once the integrator agrees
        assertFalse(factory.isLaunchSaltUsed(keccak256(abi.encode(creatorA, p.creatorSalt))));
        integrator.setMode(ConsentIntegrator.Mode.ACCEPT);
        vm.prank(creatorA);
        factory.createLaunch(p);
    }

    function test_nonAnswers_allowWithoutRecord() public {
        ConsentIntegrator.Mode[5] memory modes = [
            ConsentIntegrator.Mode.OTHER_WORD,
            ConsentIntegrator.Mode.REVERT,
            ConsentIntegrator.Mode.BURN_GAS,
            ConsentIntegrator.Mode.LONG_RETURN,
            ConsentIntegrator.Mode.SHORT_RETURN
        ];
        for (uint256 i; i < modes.length; ++i) {
            integrator.setMode(modes[i]);
            (, PoolId poolId,) = launch(creatorA, paramsWithIntegrator(address(integrator)));
            assertFalse(hook.launchConsented(poolId), "no consent recorded");
            assertEq(poolCfg(poolId).integratorFeeRecipient, address(integrator));
        }
        // a contract without the function at all
        SilentIntegrator silent = new SilentIntegrator();
        (, PoolId id,) = launch(creatorA, paramsWithIntegrator(address(silent)));
        assertFalse(hook.launchConsented(id));
        // an EOA integrator is never asked
        (, PoolId eoaId,) = launch(creatorA, paramsWithIntegrator(integratorEOA));
        assertFalse(hook.launchConsented(eoaId));
    }

    function test_integratorAskedEvenWithZeroShare() public {
        integrator.setMode(ConsentIntegrator.Mode.REJECT);
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.integratorFeeRecipient = address(integrator); // named, no share
        (p.creatorSalt,) = mineCreatorSalt(creatorA, p);
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(LaunchConsent.IntegratorRejectedLaunch.selector, address(integrator)));
        factory.createLaunch(p);
    }

    function test_contextPassedToIntegrator() public {
        ContextCheckingIntegrator checker = new ContextCheckingIntegrator(NATIVE, creatorA);
        LaunchFactoryCore.LaunchParams memory p = paramsWithIntegrator(address(checker));
        p.antiSnipeEnabled = true;
        (, PoolId poolId,) = launch(creatorA, p);
        assertTrue(hook.launchConsented(poolId), "context matched: consent recorded");
        // a different creator makes the checker reject
        p = paramsWithIntegrator(address(checker));
        p.antiSnipeEnabled = true;
        (p.creatorSalt,) = mineCreatorSalt(creatorB, p);
        vm.prank(creatorB);
        vm.expectRevert(abi.encodeWithSelector(LaunchConsent.IntegratorRejectedLaunch.selector, address(checker)));
        factory.createLaunch(p);
    }

    function test_gasBudget_isFiftyThousand() public {
        GasCheckingIntegrator gasChecker = new GasCheckingIntegrator();
        (, PoolId poolId,) = launch(creatorA, paramsWithIntegrator(address(gasChecker)));
        assertTrue(hook.launchConsented(poolId), "integrator saw <= 50k gas and accepted");
    }

    function test_gasStarvation_reverts() public {
        ConsentHarness harness = new ConsentHarness();
        integrator.setMode(ConsentIntegrator.Mode.REJECT);
        ILaunchConsent.LaunchContext memory ctx;
        // with too little gas left the caller must fail closed instead of letting a rejecting integrator go unheard
        vm.expectRevert(LaunchConsent.InsufficientGasForLaunchConsent.selector);
        harness.ask{gas: 45_000}(address(integrator), ctx);
        // with enough gas the rejection is heard
        vm.expectRevert(abi.encodeWithSelector(LaunchConsent.IntegratorRejectedLaunch.selector, address(integrator)));
        harness.ask{gas: 300_000}(address(integrator), ctx);
        integrator.setMode(ConsentIntegrator.Mode.ACCEPT);
        assertTrue(harness.ask{gas: 300_000}(address(integrator), ctx));
        integrator.setMode(ConsentIntegrator.Mode.BURN_GAS);
        uint256 before = gasleft();
        assertFalse(harness.ask{gas: 300_000}(address(integrator), ctx));
        assertLt(before - gasleft(), 120_000, "a gas-burning integrator cannot make the question expensive");
        assertFalse(harness.ask(integratorEOA, ctx));
    }

    function test_constants() public pure {
        assertEq(LaunchConsent.REJECTED, bytes4(keccak256("LAUNCH_REJECTED")));
        assertEq(LaunchConsent.ACCEPTED, ILaunchConsent.launchConsent.selector);
        assertEq(LaunchConsent.GAS, 50_000);
    }
}
