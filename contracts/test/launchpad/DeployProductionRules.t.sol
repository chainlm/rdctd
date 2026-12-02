// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";

import {DeployProductionRules} from "../../script/DeployLaunchpad.s.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";

/// @notice The production rules of DeployLaunchpad.s.sol. One wallet may be both owner and treasury (the project runs
///         on a single EOA), but neither may be an EIP-7702 delegated EOA, the price updater is a separate key, and
///         every address that must be a contract has code.
contract DeployProductionRulesTest is Test, DeployProductionRules {
    LaunchConfig internal cfg;
    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal updater = makeAddr("updater");
    address internal someContract;

    function setUp() public {
        someContract = address(new ERC20Mock(6));
        cfg.poolManager = new PoolManager(address(this));
        cfg.admin = owner;
        cfg.treasury = treasury;
        cfg.priceUpdater = updater;
        cfg.ethUsd = 3000;
        cfg.openingMcapUsd = 5000;
        cfg.usdc = someContract;
        cfg.dividendExclusions.push(someContract);
        cfg.genesisName = "Rdctd Genesis";
        cfg.genesisSymbol = "GENESIS";
    }

    /// @dev External, so a failed `require` can be expected as the revert of a call.
    function requireProduction() external view {
        _requireProduction(cfg);
    }

    function _rejects(string memory reason) internal {
        vm.expectRevert(bytes(reason));
        this.requireProduction();
    }

    /// @dev `0xef0100 ++ target`: the code an EOA carries once it delegates to `target` (EIP-7702).
    function _delegate(address eoa) internal {
        vm.etch(eoa, abi.encodePacked(hex"ef0100", someContract));
    }

    // ---------------------------------------------------------------- accepted

    function test_freshWalletOwnerAndTreasury_accepted() public view {
        assertEq(owner.code.length, 0);
        assertEq(treasury.code.length, 0);
        this.requireProduction();
    }

    /// @dev The project decision: one EOA owns the factory and receives the protocol fee.
    function test_sameOwnerAndTreasury_accepted() public {
        cfg.treasury = owner;
        this.requireProduction();
    }

    function test_noPriceUpdater_accepted() public {
        cfg.priceUpdater = address(0);
        this.requireProduction();
    }

    function test_contractOwnerAndTreasury_accepted() public {
        cfg.admin = someContract;
        cfg.treasury = address(new ERC20Mock(18));
        this.requireProduction();
    }

    function test_noUsdc_accepted() public {
        cfg.usdc = address(0);
        this.requireProduction();
    }

    function test_noDividendExclusions_accepted() public {
        delete cfg.dividendExclusions;
        this.requireProduction();
    }

    // ---------------------------------------------------------------- owner and treasury

    function test_zeroOwner_rejected() public {
        cfg.admin = address(0);
        _rejects("ADMIN_ADDRESS is zero");
    }

    function test_zeroTreasury_rejected() public {
        cfg.treasury = address(0);
        _rejects("TREASURY_ADDRESS is zero");
    }

    function test_delegatedEoaOwner_rejected() public {
        _delegate(owner);
        assertEq(owner.code.length, 23);
        _rejects("ADMIN_ADDRESS is an EIP-7702 delegated EOA");
    }

    function test_delegatedEoaTreasury_rejected() public {
        _delegate(treasury);
        _rejects("TREASURY_ADDRESS is an EIP-7702 delegated EOA");
    }

    // ---------------------------------------------------------------- price updater

    function test_updaterIsOwner_rejected() public {
        cfg.priceUpdater = owner;
        _rejects("PRICE_UPDATER_ADDRESS is the owner or treasury");
    }

    function test_updaterIsTreasury_rejected() public {
        cfg.priceUpdater = treasury;
        _rejects("PRICE_UPDATER_ADDRESS is the owner or treasury");
    }

    // ---------------------------------------------------------------- contracts that must exist

    function test_poolManagerWithoutCode_rejected() public {
        cfg.poolManager = PoolManager(makeAddr("nothing"));
        _rejects("POOL_MANAGER has no code");
    }

    function test_usdcWithoutCode_rejected() public {
        cfg.usdc = makeAddr("no usdc");
        _rejects("USDC has no code");
    }

    function test_dividendExclusionWithoutCode_rejected() public {
        cfg.dividendExclusions.push(makeAddr("no vault"));
        _rejects("dividend exclusion has no code");
    }

    // ---------------------------------------------------------------- genesis

    function test_noGenesisName_rejected() public {
        cfg.genesisName = "";
        _rejects("GENESIS_NAME/SYMBOL");
    }

    function test_noGenesisSymbol_rejected() public {
        cfg.genesisSymbol = "";
        _rejects("GENESIS_NAME/SYMBOL");
    }
}
