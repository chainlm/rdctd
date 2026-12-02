// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {LaunchBase} from "./LaunchBase.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchOperations} from "../../src/launchpad/LaunchOperations.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {LaunchToken} from "../../src/launchpad/LaunchToken.sol";
import {LaunchValidation} from "../../src/launchpad/LaunchValidation.sol";
import {AnnouncementRegistry} from "../../src/launchpad/AnnouncementRegistry.sol";
import {RightsReceiver} from "../mocks/Receivers.sol";

contract CreatorRightsTest is LaunchBase {
    address internal token;
    PoolId internal poolId;
    PoolKey internal key;
    address internal slotAdmin = makeAddr("slotAdmin");
    address internal slotRecipient = makeAddr("slotRecipient");

    function setUp() public override {
        super.setUp();
        LaunchFactoryCore.LaunchParams memory p = defaultParams(NATIVE);
        p.metadataEditable = true;
        p.feeSlots = new LaunchHook.FeeSlotInput[](2);
        p.feeSlots[0] = LaunchHook.FeeSlotInput(creatorFeeA, creatorA, 7000, true);
        p.feeSlots[1] = LaunchHook.FeeSlotInput(slotRecipient, slotAdmin, 3000, false);
        (token, poolId, key) = launch(creatorA, p);
    }

    // ============================================================
    //                        PROPOSE / ACCEPT / CANCEL
    // ============================================================

    function test_transfer_proposeAccept() public {
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.CreatorRightsTransferProposed(token, creatorA, creatorB);
        vm.prank(creatorA);
        factory.proposeCreatorRightsTransfer(token, creatorB);
        LaunchFactoryCore.CreatorRights memory r = creatorRightsOf(token);
        assertEq(r.pendingCreator, creatorB);
        assertEq(r.currentCreator, creatorA, "nothing changes until accepted");
        assertEq(poolCfg(poolId).currentCreator, creatorA);

        vm.expectEmit(address(hook));
        emit LaunchHook.FeeSlotRecipientUpdated(poolId, 0, creatorFeeA, creatorB);
        vm.expectEmit(address(hook));
        emit LaunchHook.FeeSlotAdminUpdated(poolId, 0, creatorA, creatorB);
        vm.expectEmit(address(hook));
        emit LaunchHook.CreatorRightsUpdated(poolId, creatorA, creatorB, creatorFeeA, creatorB);
        vm.expectEmit(address(factory));
        emit LaunchOperations.CreatorRightsTransferred(token, creatorA, creatorB, creatorFeeA, creatorB);
        vm.prank(creatorB);
        factory.acceptCreatorRightsTransfer(token);

        r = creatorRightsOf(token);
        assertEq(r.originalCreator, creatorA, "original never changes");
        assertEq(r.currentCreator, creatorB);
        assertEq(r.pendingCreator, address(0));
        assertEq(r.creatorFeeRecipient, creatorB, "fee recipient resets to the new creator");
        assertEq(factory.currentCreatorOf(token), creatorB);
        LaunchHook.PoolConfig memory cfg = poolCfg(poolId);
        assertEq(cfg.currentCreator, creatorB);
        assertEq(cfg.creatorFeeRecipient, creatorB);
        LaunchHook.FeeSlot[] memory slots = hook.poolFeeSlots(poolId);
        assertEq(slots[0].recipient, creatorB);
        assertEq(slots[0].admin, creatorB);
        assertEq(slots[1].recipient, slotRecipient, "other slots untouched");
        assertEq(slots[1].admin, slotAdmin);

        // fees now flow to the new creator (70% of the creator tax)
        buyExactIn(key, trader1, 1 ether);
        assertEq(escrow.owed(creatorB, NATIVE), 0.045 ether * 7000 / 10_000);
        assertEq(escrow.owed(slotRecipient, NATIVE), 0.045 ether - 0.045 ether * 7000 / 10_000);
        assertEq(escrow.owed(creatorFeeA, NATIVE), 0);

        // the old creator lost every right
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.NotCurrentCreator.selector);
        factory.proposeCreatorRightsTransfer(token, creatorA);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.NotCurrentCreator.selector);
        factory.updateTokenName(token, "x");
        vm.prank(creatorB);
        factory.updateTokenName(token, "Renamed by B");
        assertEq(LaunchToken(token).name(), "Renamed by B");
    }

    function test_transfer_guards() public {
        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotCurrentCreator.selector);
        factory.proposeCreatorRightsTransfer(token, creatorB);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.UnknownLaunchToken.selector);
        factory.proposeCreatorRightsTransfer(address(0xBEEF), creatorB);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.UnknownLaunchToken.selector);
        factory.acceptCreatorRightsTransfer(address(0xBEEF));
        // self and protocol addresses
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.proposeCreatorRightsTransfer(token, creatorA);
        address[6] memory denied =
            [address(0), token, address(factory), address(hook), address(poolManager), address(escrow)];
        for (uint256 i; i < denied.length; ++i) {
            vm.prank(creatorA);
            vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
            factory.proposeCreatorRightsTransfer(token, denied[i]);
        }
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.proposeCreatorRightsTransfer(token, address(registry));
        // accept by the wrong party
        vm.prank(creatorA);
        factory.proposeCreatorRightsTransfer(token, creatorB);
        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotPendingCreator.selector);
        factory.acceptCreatorRightsTransfer(token);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.NotPendingCreator.selector);
        factory.acceptCreatorRightsTransfer(token);
        // proposing the same pending again is a silent no-op
        vm.recordLogs();
        vm.prank(creatorA);
        factory.proposeCreatorRightsTransfer(token, creatorB);
        assertEq(vm.getRecordedLogs().length, 0);
        // re-proposing someone else replaces the pending creator
        vm.prank(creatorA);
        factory.proposeCreatorRightsTransfer(token, stranger);
        assertEq(creatorRightsOf(token).pendingCreator, stranger);
        vm.prank(creatorB);
        vm.expectRevert(LaunchFactoryCore.NotPendingCreator.selector);
        factory.acceptCreatorRightsTransfer(token);
    }

    function test_transfer_cancel() public {
        vm.prank(creatorA);
        factory.proposeCreatorRightsTransfer(token, creatorB);
        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotCurrentCreator.selector);
        factory.cancelCreatorRightsTransfer(token);
        vm.expectEmit(address(factory));
        emit LaunchFactoryCore.CreatorRightsTransferCancelled(token, creatorA, creatorB);
        vm.prank(creatorA);
        factory.cancelCreatorRightsTransfer(token);
        assertEq(creatorRightsOf(token).pendingCreator, address(0));
        vm.prank(creatorB);
        vm.expectRevert(LaunchFactoryCore.NotPendingCreator.selector);
        factory.acceptCreatorRightsTransfer(token);
        // cancelling nothing is a no-op
        vm.recordLogs();
        vm.prank(creatorA);
        factory.cancelCreatorRightsTransfer(token);
        assertEq(vm.getRecordedLogs().length, 0);
    }

    function test_transfer_pendingSurvivesFeeRecipientChange_butAcceptResetsRecipient() public {
        vm.prank(creatorA);
        factory.proposeCreatorRightsTransfer(token, creatorB);
        vm.prank(creatorA);
        factory.setCreatorFeeRecipient(token, stranger);
        assertEq(creatorRightsOf(token).pendingCreator, creatorB);
        vm.prank(creatorB);
        factory.acceptCreatorRightsTransfer(token);
        assertEq(creatorRightsOf(token).creatorFeeRecipient, creatorB);
    }

    function test_transfer_toLaunchedToken_blockedAtAccept() public {
        // the propose step only applies the core deny list; the recipient validation (which also denies launched
        // tokens) runs when the rights actually move, so a launched token can be named but can never take over
        (address other,,) = launchDefault(creatorB, NATIVE);
        vm.prank(creatorA);
        factory.proposeCreatorRightsTransfer(token, other);
        assertEq(creatorRightsOf(token).pendingCreator, other);
        vm.prank(other);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.acceptCreatorRightsTransfer(token);
        vm.prank(creatorA);
        vm.expectRevert();
        factory.safeTransferCreatorRights(token, other, "");
        assertEq(creatorRightsOf(token).currentCreator, creatorA);
    }

    // ============================================================
    //                        SAFE TRANSFER TO CONTRACTS
    // ============================================================

    function test_safeTransfer_toReceiverContract() public {
        RightsReceiver receiver = new RightsReceiver();
        bytes memory data = hex"c0ffee";
        vm.expectEmit(address(hook));
        emit LaunchHook.CreatorRightsUpdated(poolId, creatorA, address(receiver), creatorFeeA, address(receiver));
        vm.prank(creatorA);
        factory.safeTransferCreatorRights{value: 0.1 ether}(token, address(receiver), data);
        assertEq(receiver.lastPreviousCreator(), creatorA);
        assertEq(receiver.lastToken(), token);
        assertEq(receiver.lastData(), data);
        assertEq(receiver.lastValue(), 0.1 ether);
        assertEq(address(receiver).balance, 0.1 ether);
        LaunchFactoryCore.CreatorRights memory r = creatorRightsOf(token);
        assertEq(r.currentCreator, address(receiver));
        assertEq(r.creatorFeeRecipient, address(receiver));
        assertEq(r.pendingCreator, address(0));
        assertEq(poolCfg(poolId).currentCreator, address(receiver));
        assertEq(hook.poolFeeSlots(poolId)[0].recipient, address(receiver));
    }

    function test_safeTransfer_rejections() public {
        RightsReceiver receiver = new RightsReceiver();
        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotCurrentCreator.selector);
        factory.safeTransferCreatorRights(token, address(receiver), "");
        // EOAs and self are refused
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.InvalidCreatorRightsReceiver.selector);
        factory.safeTransferCreatorRights(token, creatorB, "");
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.InvalidConfig.selector);
        factory.safeTransferCreatorRights(token, address(hook), "");
        // wrong magic value: the whole transfer is rolled back
        receiver.setWrongSelector(true);
        vm.prank(creatorA);
        vm.expectRevert(LaunchFactoryCore.InvalidCreatorRightsReceiver.selector);
        factory.safeTransferCreatorRights(token, address(receiver), "");
        assertEq(creatorRightsOf(token).currentCreator, creatorA);
        assertEq(poolCfg(poolId).currentCreator, creatorA);
        // reverting receiver bubbles its reason
        receiver.setWrongSelector(false);
        receiver.setShouldRevert(true);
        vm.prank(creatorA);
        vm.expectRevert("RightsReceiver: no");
        factory.safeTransferCreatorRights(token, address(receiver), "");
        // a contract without the callback at all
        vm.prank(creatorA);
        vm.expectRevert();
        factory.safeTransferCreatorRights(token, address(weth), "");
        assertEq(creatorRightsOf(token).currentCreator, creatorA);
    }

    // ============================================================
    //                        CREATOR FEE RECIPIENT
    // ============================================================

    function test_setCreatorFeeRecipient_updatesHookSlot() public {
        vm.expectEmit(address(hook));
        emit LaunchHook.FeeSlotRecipientUpdated(poolId, 0, creatorFeeA, creatorB);
        vm.expectEmit(address(hook));
        emit LaunchHook.FeeSlotAdminUpdated(poolId, 0, creatorA, creatorA);
        vm.expectEmit(address(hook));
        emit LaunchHook.CreatorRightsUpdated(poolId, creatorA, creatorA, creatorFeeA, creatorB);
        vm.expectEmit(address(factory));
        emit LaunchOperations.CreatorFeeRecipientUpdated(token, creatorFeeA, creatorB);
        vm.prank(creatorA);
        factory.setCreatorFeeRecipient(token, creatorB);
        assertEq(creatorRightsOf(token).creatorFeeRecipient, creatorB);
        assertEq(creatorRightsOf(token).currentCreator, creatorA);
        assertEq(poolCfg(poolId).creatorFeeRecipient, creatorB);
        assertEq(hook.poolFeeSlots(poolId)[0].recipient, creatorB);
        assertEq(hook.poolFeeSlots(poolId)[0].admin, creatorA);
        buyExactIn(key, trader1, 1 ether);
        assertEq(escrow.owed(creatorB, NATIVE), 0.0315 ether);
        assertEq(escrow.owed(creatorFeeA, NATIVE), 0);

        // same value is a silent no-op
        vm.recordLogs();
        vm.prank(creatorA);
        factory.setCreatorFeeRecipient(token, creatorB);
        assertEq(vm.getRecordedLogs().length, 0);
    }

    function test_setCreatorFeeRecipient_guards() public {
        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotCurrentCreator.selector);
        factory.setCreatorFeeRecipient(token, stranger);
        address[7] memory denied = [
            address(0),
            address(factory),
            address(hook),
            address(poolManager),
            address(escrow),
            address(tokenDeployer),
            address(claimHelper)
        ];
        for (uint256 i; i < denied.length; ++i) {
            vm.prank(creatorA);
            vm.expectRevert(LaunchValidation.InvalidConfig.selector);
            factory.setCreatorFeeRecipient(token, denied[i]);
        }
        vm.prank(creatorA);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setCreatorFeeRecipient(token, token);
        (address other,,) = launchDefault(creatorB, NATIVE);
        vm.prank(creatorA);
        vm.expectRevert(LaunchValidation.InvalidConfig.selector);
        factory.setCreatorFeeRecipient(token, other);
        // hook entrypoint is factory-only
        vm.prank(creatorA);
        vm.expectRevert(LaunchHook.NotFactory.selector);
        hook.updateCreatorRights(poolId, creatorA, creatorB);
    }

    // ============================================================
    //                        METADATA
    // ============================================================

    function test_metadata_editsByCurrentCreatorOnly() public {
        LaunchToken t = LaunchToken(token);
        vm.expectEmit(token);
        emit LaunchToken.NameUpdated(address(factory), "New Name");
        vm.prank(creatorA);
        factory.updateTokenName(token, "New Name");
        vm.prank(creatorA);
        factory.updateTokenSymbol(token, "NEW");
        vm.prank(creatorA);
        factory.updateTokenContractURI(token, "ipfs://new");
        vm.prank(creatorA);
        factory.updateTokenExtraMetadata(token, "website", "https://new.example");
        assertEq(t.name(), "New Name");
        assertEq(t.symbol(), "NEW");
        assertEq(t.contractURI(), "ipfs://new");
        assertEq(t.extraMetadata("website"), "https://new.example");

        vm.prank(stranger);
        vm.expectRevert(LaunchFactoryCore.NotCurrentCreator.selector);
        factory.updateTokenSymbol(token, "X");
        vm.prank(creatorA);
        vm.expectRevert(LaunchToken.InvalidConfig.selector);
        factory.updateTokenName(token, "");
        vm.prank(creatorA);
        vm.expectRevert(LaunchToken.InvalidConfig.selector);
        factory.updateTokenExtraMetadata(token, "", "v");
        // the owner of the factory has no metadata power
        vm.expectRevert(LaunchFactoryCore.NotCurrentCreator.selector);
        factory.updateTokenName(token, "Owner");
        // nor does anyone calling the token directly, including the creator
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(LaunchToken.MetadataUnauthorized.selector, creatorA));
        t.updateSymbol("DIRECT");
    }

    function test_metadata_notEditableLaunch() public {
        (address plain,,) = launchDefault(creatorB, NATIVE);
        vm.prank(creatorB);
        vm.expectRevert(LaunchFactoryCore.MetadataNotEditable.selector);
        factory.updateTokenContractURI(plain, "x");
        vm.prank(creatorB);
        vm.expectRevert(LaunchFactoryCore.MetadataNotEditable.selector);
        factory.updateTokenExtraMetadata(plain, "k", "v");
        assertEq(LaunchToken(plain).metadataAuthority(), address(0));
        // even the factory cannot edit an immutable token
        vm.prank(address(factory));
        vm.expectRevert(abi.encodeWithSelector(LaunchToken.MetadataUnauthorized.selector, address(factory)));
        LaunchToken(plain).updateName("x");
    }

    // ============================================================
    //                        SLOT ADMIN
    // ============================================================

    function test_slotAdmin_updatesNonCreatorSlot() public {
        address newRecipient = makeAddr("newRecipient");
        address newAdmin = makeAddr("newAdmin");
        vm.prank(stranger);
        vm.expectRevert(LaunchHook.NotSlotAdmin.selector);
        hook.updateFeeSlotRecipient(poolId, 1, newRecipient);
        vm.prank(creatorA);
        vm.expectRevert(LaunchHook.NotSlotAdmin.selector);
        hook.updateFeeSlotRecipient(poolId, 1, newRecipient);

        vm.expectEmit(address(hook));
        emit LaunchHook.FeeSlotRecipientUpdated(poolId, 1, slotRecipient, newRecipient);
        vm.prank(slotAdmin);
        hook.updateFeeSlotRecipient(poolId, 1, newRecipient);
        assertEq(hook.poolFeeSlots(poolId)[1].recipient, newRecipient);
        buyExactIn(key, trader1, 1 ether);
        assertEq(escrow.owed(newRecipient, NATIVE), 0.045 ether * 3000 / 10_000);

        vm.expectEmit(address(hook));
        emit LaunchHook.FeeSlotAdminUpdated(poolId, 1, slotAdmin, newAdmin);
        vm.prank(slotAdmin);
        hook.updateFeeSlotAdmin(poolId, 1, newAdmin);
        vm.prank(slotAdmin);
        vm.expectRevert(LaunchHook.NotSlotAdmin.selector);
        hook.updateFeeSlotRecipient(poolId, 1, slotRecipient);
        vm.prank(newAdmin);
        hook.updateFeeSlotRecipient(poolId, 1, slotRecipient);
        assertEq(hook.poolFeeSlots(poolId)[1].weightBps, 3000, "weight is fixed");
    }

    function test_slotAdmin_creatorSlotManagedByFactory() public {
        vm.prank(creatorA);
        vm.expectRevert(LaunchHook.CreatorSlotManagedByFactory.selector);
        hook.updateFeeSlotRecipient(poolId, 0, creatorB);
        vm.prank(creatorA);
        vm.expectRevert(LaunchHook.CreatorSlotManagedByFactory.selector);
        hook.updateFeeSlotAdmin(poolId, 0, creatorB);
        vm.prank(slotAdmin);
        vm.expectRevert(LaunchHook.InvalidFeeSlots.selector);
        hook.updateFeeSlotRecipient(poolId, 2, creatorB);
    }

    function test_slotAdmin_recipientDenyList() public {
        vm.prank(slotAdmin);
        vm.expectRevert(LaunchHook.InvalidFeeConfig.selector);
        hook.updateFeeSlotRecipient(poolId, 1, token);
        address[5] memory denied = [address(0), address(factory), address(hook), address(escrow), address(poolManager)];
        for (uint256 i; i < denied.length; ++i) {
            vm.prank(slotAdmin);
            vm.expectRevert(LaunchValidation.InvalidConfig.selector);
            hook.updateFeeSlotRecipient(poolId, 1, denied[i]);
            vm.prank(slotAdmin);
            vm.expectRevert(LaunchValidation.InvalidConfig.selector);
            hook.updateFeeSlotAdmin(poolId, 1, denied[i]);
        }
    }

    // ============================================================
    //                        ANNOUNCEMENTS
    // ============================================================

    function test_announcements_followCreatorRights() public {
        vm.expectEmit(address(registry));
        emit AnnouncementRegistry.AnnouncementPosted(token, creatorA, bytes32("a1"), "hello", "ipfs://a1");
        vm.prank(creatorA);
        registry.postAnnouncement(token, bytes32("a1"), "hello", "ipfs://a1");
        vm.prank(creatorA);
        vm.expectRevert(AnnouncementRegistry.IdAlreadyUsed.selector);
        registry.postAnnouncement(token, bytes32("a1"), "again", "");
        vm.prank(stranger);
        vm.expectRevert(AnnouncementRegistry.NotCreator.selector);
        registry.postAnnouncement(token, bytes32("a2"), "", "");
        vm.prank(creatorA);
        vm.expectRevert(AnnouncementRegistry.NotCreator.selector);
        registry.postAnnouncement(address(weth), bytes32("a2"), "", "");
        vm.prank(stranger);
        vm.expectRevert(AnnouncementRegistry.NotFactory.selector);
        registry.registerToken(address(weth));

        vm.prank(creatorA);
        factory.proposeCreatorRightsTransfer(token, creatorB);
        vm.prank(creatorB);
        factory.acceptCreatorRightsTransfer(token);
        vm.prank(creatorA);
        vm.expectRevert(AnnouncementRegistry.NotCreator.selector);
        registry.postAnnouncement(token, bytes32("a2"), "", "");
        vm.prank(creatorB);
        registry.postAnnouncement(token, bytes32("a2"), "new creator", "");
        assertTrue(registry.isAnnouncementIdUsed(token, bytes32("a2")));
    }
}
