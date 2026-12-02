// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {LaunchBase} from "./LaunchBase.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {FeeEscrow} from "../../src/launchpad/FeeEscrow.sol";
import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {RevertingReceiver, PayableReceiver} from "../mocks/Receivers.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";

/// @notice Recipient that tries to re-enter `claimFor` when paid in native currency.
contract ReentrantClaimer {
    FeeEscrow public escrow;
    bool public attempted;

    constructor(FeeEscrow escrow_) {
        escrow = escrow_;
    }

    receive() external payable {
        attempted = true;
        escrow.claimFor(address(this), address(0));
    }
}

contract EscrowTest is LaunchBase, IUnlockCallback {
    /// @dev A standalone escrow whose "hook" is this test contract, so credits can be issued directly.
    FeeEscrow internal e;
    ERC20Mock internal usd;

    function setUp() public override {
        super.setUp();
        e = new FeeEscrow(poolManager, address(this));
        usd = new ERC20Mock(6);
        usd.mint(address(this), 1_000_000e6);
    }

    /// @dev Pay `amount` of `currency` into the PoolManager and mint the matching ERC-6909 claim to the escrow,
    ///      exactly as the hook does inside a swap.
    function fundEscrow(address currency, uint256 amount) internal {
        poolManager.unlock(abi.encode(currency, amount));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(poolManager));
        (address currency, uint256 amount) = abi.decode(data, (address, uint256));
        Currency c = Currency.wrap(currency);
        if (currency == NATIVE) {
            poolManager.settle{value: amount}();
        } else {
            poolManager.sync(c);
            IERC20(currency).transfer(address(poolManager), amount);
            poolManager.settle();
        }
        poolManager.mint(address(e), c.toId(), amount);
        return "";
    }

    function nativeTransferFailed(address to, bytes memory reason) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(
            CustomRevert.WrappedError.selector,
            to,
            bytes4(0),
            reason,
            abi.encodeWithSelector(CurrencyLibrary.NativeTransferFailed.selector)
        );
    }

    // ============================================================
    //                        CONSTRUCTION / CREDIT
    // ============================================================

    function test_constructor_rejectsBadWiring() public {
        vm.expectRevert(FeeEscrow.ZeroAddress.selector);
        new FeeEscrow(IPoolManager(address(0)), address(hook));
        vm.expectRevert(FeeEscrow.ZeroAddress.selector);
        new FeeEscrow(IPoolManager(stranger), address(hook));
        vm.expectRevert(FeeEscrow.ZeroAddress.selector);
        new FeeEscrow(poolManager, address(0));
        vm.expectRevert(FeeEscrow.ZeroAddress.selector);
        new FeeEscrow(poolManager, stranger);
        assertEq(escrow.hook(), address(hook));
        assertEq(address(escrow.poolManager()), address(poolManager));
    }

    function test_credit_onlyHook() public {
        vm.prank(stranger);
        vm.expectRevert(FeeEscrow.NotHook.selector);
        e.credit(stranger, NATIVE, 1);
        vm.prank(address(factory));
        vm.expectRevert(FeeEscrow.NotHook.selector);
        e.credit(stranger, NATIVE, 1);
        // the real escrow only accepts the real hook
        vm.expectRevert(FeeEscrow.NotHook.selector);
        escrow.credit(stranger, NATIVE, 1);
    }

    function test_credit_zeroRecipientAndZeroAmount() public {
        vm.expectRevert(FeeEscrow.ZeroAddress.selector);
        e.credit(address(0), NATIVE, 1);
        vm.recordLogs();
        e.credit(trader1, NATIVE, 0);
        assertEq(vm.getRecordedLogs().length, 0, "zero credit is a silent no-op");
        assertEq(e.owed(trader1, NATIVE), 0);
    }

    function test_credit_accumulatesAndEmits() public {
        vm.expectEmit(address(e));
        emit FeeEscrow.Credited(trader1, NATIVE, 5);
        e.credit(trader1, NATIVE, 5);
        e.credit(trader1, NATIVE, 7);
        e.credit(trader1, address(usd), 3);
        assertEq(e.owed(trader1, NATIVE), 12);
        assertEq(e.owed(trader1, address(usd)), 3);
        assertEq(e.owed(trader2, NATIVE), 0);
    }

    // ============================================================
    //                        CLAIMS
    // ============================================================

    function test_claimFor_native_byAnyone_paysRecipient() public {
        fundEscrow(NATIVE, 3 ether);
        e.credit(trader1, NATIVE, 1 ether);
        e.credit(trader2, NATIVE, 2 ether);
        uint256 before = trader1.balance;
        vm.expectEmit(address(e));
        emit FeeEscrow.Claimed(trader1, NATIVE, trader1, 1 ether);
        vm.prank(stranger);
        e.claimFor(trader1, NATIVE);
        assertEq(trader1.balance - before, 1 ether, "paid to the recipient, not the caller");
        assertEq(e.owed(trader1, NATIVE), 0);
        assertEq(claimsOf(NATIVE, address(e)), 2 ether, "claims burned");
        assertEq(e.owed(trader2, NATIVE), 2 ether, "others untouched");
        vm.expectRevert(FeeEscrow.NothingToClaim.selector);
        e.claimFor(trader1, NATIVE);
        e.claimFor(trader2, NATIVE);
        assertEq(claimsOf(NATIVE, address(e)), 0);
        assertEq(address(e).balance, 0, "escrow never holds funds");
    }

    function test_claimFor_erc20() public {
        fundEscrow(address(usd), 1000e6);
        e.credit(trader1, address(usd), 400e6);
        e.credit(trader2, address(usd), 600e6);
        e.claimFor(trader2, address(usd));
        assertEq(usd.balanceOf(trader2), 600e6);
        assertEq(e.owed(trader2, address(usd)), 0);
        assertEq(claimsOf(address(usd), address(e)), 400e6);
        e.claimFor(trader1, address(usd));
        assertEq(usd.balanceOf(trader1), 400e6);
        assertEq(claimsOf(address(usd), address(e)), 0);
        assertEq(usd.balanceOf(address(e)), 0);
    }

    function test_claimFor_nothing() public {
        vm.expectRevert(FeeEscrow.NothingToClaim.selector);
        e.claimFor(trader1, NATIVE);
        vm.expectRevert(FeeEscrow.NothingToClaim.selector);
        e.claimFor(trader1, address(usd));
    }

    function test_claimTo_onlyOwnBalance() public {
        fundEscrow(NATIVE, 1 ether);
        e.credit(trader1, NATIVE, 1 ether);
        vm.prank(trader2);
        vm.expectRevert(FeeEscrow.NothingToClaim.selector);
        e.claimTo(NATIVE, trader2);
        vm.prank(trader1);
        vm.expectRevert(FeeEscrow.ZeroDestination.selector);
        e.claimTo(NATIVE, address(0));
        uint256 before = trader2.balance;
        vm.expectEmit(address(e));
        emit FeeEscrow.Claimed(trader1, NATIVE, trader2, 1 ether);
        vm.prank(trader1);
        e.claimTo(NATIVE, trader2);
        assertEq(trader2.balance - before, 1 ether);
        assertEq(e.owed(trader1, NATIVE), 0);
        vm.prank(trader1);
        vm.expectRevert(FeeEscrow.NothingToClaim.selector);
        e.claimTo(NATIVE, trader2);
    }

    function test_revertingRecipient_blocksOnlyItself_canRedirect() public {
        RevertingReceiver sink = new RevertingReceiver();
        PayableReceiver dest = new PayableReceiver();
        fundEscrow(NATIVE, 2 ether);
        e.credit(address(sink), NATIVE, 1 ether);
        e.credit(trader1, NATIVE, 1 ether);

        vm.expectRevert(nativeTransferFailed(address(sink), ""));
        e.claimFor(address(sink), NATIVE);
        assertEq(e.owed(address(sink), NATIVE), 1 ether, "balance intact after the failed claim");

        // everybody else is unaffected
        e.claimFor(trader1, NATIVE);
        assertEq(e.owed(trader1, NATIVE), 0);

        // and the stuck recipient can redirect its own balance
        vm.prank(address(sink));
        e.claimTo(NATIVE, address(dest));
        assertEq(address(dest).balance, 1 ether);
        assertEq(claimsOf(NATIVE, address(e)), 0);
    }

    function test_reentrantClaim_rejected() public {
        ReentrantClaimer attackerContract = new ReentrantClaimer(e);
        fundEscrow(NATIVE, 2 ether);
        e.credit(address(attackerContract), NATIVE, 1 ether);
        // the inner claimFor hits the guard; the native transfer therefore fails and the whole claim reverts
        bytes memory inner = abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.expectRevert(nativeTransferFailed(address(attackerContract), inner));
        e.claimFor(address(attackerContract), NATIVE);
        assertEq(e.owed(address(attackerContract), NATIVE), 1 ether);
        assertEq(claimsOf(NATIVE, address(e)), 2 ether);
    }

    function test_unlockCallback_onlyPoolManager() public {
        vm.prank(stranger);
        vm.expectRevert(FeeEscrow.NotPoolManager.selector);
        e.unlockCallback(abi.encode(stranger, NATIVE, 1 ether));
        vm.prank(stranger);
        vm.expectRevert(FeeEscrow.NotPoolManager.selector);
        escrow.unlockCallback(abi.encode(stranger, NATIVE, 1 ether));
    }

    function testFuzz_creditsThenClaimsConserve(uint96 a, uint96 b, uint96 c) public {
        uint256 total = uint256(a) + b + c;
        if (total == 0) return;
        vm.deal(address(this), total);
        fundEscrow(NATIVE, total);
        if (a != 0) e.credit(trader1, NATIVE, a);
        if (b != 0) e.credit(trader2, NATIVE, b);
        if (c != 0) e.credit(stranger, NATIVE, c);
        assertEq(e.owed(trader1, NATIVE) + e.owed(trader2, NATIVE) + e.owed(stranger, NATIVE), total);
        assertEq(claimsOf(NATIVE, address(e)), total);
        uint256 t1 = trader1.balance;
        if (a != 0) e.claimFor(trader1, NATIVE);
        assertEq(trader1.balance - t1, a);
        assertEq(claimsOf(NATIVE, address(e)), total - a);
        assertEq(e.owed(trader2, NATIVE) + e.owed(stranger, NATIVE), total - a);
    }

    // ============================================================
    //                        INTEGRATED (real hook + swaps)
    // ============================================================

    function test_integrated_native_claims() public {
        (address token,, PoolKey memory key) = launchDefault(creatorA, NATIVE);
        buyExactIn(key, trader1, 10 ether);
        approveToken(trader1, token);
        sellExactIn(key, trader1, IERC20(token).balanceOf(trader1) / 2);
        uint256 creatorOwed = escrow.owed(creatorFeeA, NATIVE);
        uint256 protocolOwed = escrow.owed(protocolRecipient, NATIVE);
        assertGt(creatorOwed, 0);
        assertEq(claimsOf(NATIVE, address(escrow)), creatorOwed + protocolOwed);

        vm.prank(stranger);
        escrow.claimFor(creatorFeeA, NATIVE);
        assertEq(creatorFeeA.balance, creatorOwed);
        assertEq(escrow.owed(creatorFeeA, NATIVE), 0);
        assertEq(claimsOf(NATIVE, address(escrow)), protocolOwed);

        // more trading re-credits and is claimable again
        buyExactIn(key, trader2, 1 ether);
        assertEq(escrow.owed(creatorFeeA, NATIVE), 0.045 ether);
        escrow.claimFor(creatorFeeA, NATIVE);
        assertEq(creatorFeeA.balance, creatorOwed + 0.045 ether);

        vm.prank(protocolRecipient);
        escrow.claimTo(NATIVE, trader2);
        assertEq(claimsOf(NATIVE, address(escrow)), 0);
        assertEq(address(escrow).balance, 0);
    }

    function test_integrated_erc20_claims_and_burnSink() public {
        (address token,, PoolKey memory key) = _launchBurnPool();
        fundQuote(trader1, address(quote6), 100_000e6);
        buyExactIn(key, trader1, 10_000e6);
        uint256 burnOwed = escrow.owed(BURN_SINK, token);
        assertGt(burnOwed, 0);
        assertEq(claimsOf(token, address(escrow)), burnOwed);
        // anyone can push the burn allocation to the sink; it then sits at 0x…dEaD forever
        escrow.claimFor(BURN_SINK, token);
        assertEq(IERC20(token).balanceOf(BURN_SINK), burnOwed);
        assertEq(claimsOf(token, address(escrow)), 0);

        uint256 creatorOwed = escrow.owed(creatorFeeA, address(quote6));
        escrow.claimFor(creatorFeeA, address(quote6));
        assertEq(quote6.balanceOf(creatorFeeA), creatorOwed);
        escrow.claimFor(protocolRecipient, address(quote6));
        assertEq(claimsOf(address(quote6), address(escrow)), 0);
    }

    function _launchBurnPool() internal returns (address token, PoolId poolId, PoolKey memory key) {
        LaunchFactoryCore.LaunchParams memory p = defaultParams(address(quote6));
        p.taxConfiguration = taxConfig(5 * PCT, 5 * PCT, 50 * PCT, 50 * PCT, 0, 0, 0);
        return launch(creatorA, p);
    }
}

