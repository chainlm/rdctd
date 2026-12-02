// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateView} from "v4-periphery/lens/StateView.sol";
import {V4Quoter} from "v4-periphery/lens/V4Quoter.sol";
import {LaunchDeployLib} from "./LaunchDeployLib.sol";
import {ShieldRouter} from "../src/launchpad/periphery/ShieldRouter.sol";

/// @notice The rules a production deployment must pass, apart from the script so tests reach them without its code.
abstract contract DeployProductionRules is LaunchDeployLib {
    /// @dev Production rules. The owner and the treasury may be the same wallet (a project decision: one EOA owns the
    ///      factory and receives the protocol fee), and the deployer may be that wallet too. Neither may be an EOA that
    ///      delegates its code (EIP-7702: someone else's contract would decide for it). The price updater (if any) is a
    ///      separate hot key: not the owner and not the treasury. The PoolManager is one that already exists. The
    ///      genesis token has a name and a symbol.
    function _requireProduction(LaunchConfig memory cfg) internal view {
        require(address(cfg.poolManager).code.length != 0, "POOL_MANAGER has no code");
        require(cfg.admin != address(0), "ADMIN_ADDRESS is zero");
        require(cfg.treasury != address(0), "TREASURY_ADDRESS is zero");
        require(!_isDelegatedEoa(cfg.admin), "ADMIN_ADDRESS is an EIP-7702 delegated EOA");
        require(!_isDelegatedEoa(cfg.treasury), "TREASURY_ADDRESS is an EIP-7702 delegated EOA");
        require(
            cfg.priceUpdater != cfg.admin && cfg.priceUpdater != cfg.treasury,
            "PRICE_UPDATER_ADDRESS is the owner or treasury"
        );
        require(cfg.usdc == address(0) || cfg.usdc.code.length != 0, "USDC has no code");
        for (uint256 i; i < cfg.dividendExclusions.length; ++i) {
            require(cfg.dividendExclusions[i].code.length != 0, "dividend exclusion has no code");
        }
        require(bytes(cfg.genesisName).length != 0 && bytes(cfg.genesisSymbol).length != 0, "GENESIS_NAME/SYMBOL");
    }

    /// @dev An EOA whose code is an EIP-7702 delegation designator (`0xef0100 ++ address`).
    function _isDelegatedEoa(address a) internal view returns (bool) {
        bytes memory code = a.code;
        return code.length == 23 && code[0] == 0xef && code[1] == 0x01 && code[2] == 0x00;
    }
}

/// @notice Deploys the Rdctd launchpad on Base (the ported tax-token suite on Uniswap v4, SwapRouter,
///         LaunchBuyAdapter and ShieldRouter), launches a genesis token and writes
///         deployments/launchpad/<chainId>.json.
/// Env: TREASURY_ADDRESS (protocol fee recipient, genesis creator), ADMIN_ADDRESS (owner; default deployer),
///      PRICE_UPDATER_ADDRESS (tick re-peg bot; default none on test chains), POOL_MANAGER / STATE_VIEW / QUOTER
///      (the canonical Uniswap v4 of the chain; fresh ones are deployed only on anvil when unset),
///      ETH_USD (whole USD; default 3000 on anvil) and OPENING_MCAP_USD (default 5000) for the opening ticks,
///      USDC (second quote; optional), INCO_WRAPPER_FACTORY and INCO_COMMON_VAULT (the confidential-token wrapper
///      factory and the vault that holds every wrapped token: the vault is excluded from dividends on every launch),
///      SANCTIONS_ORACLE (Chainalysis-style `isSanctioned(address)`; zero switches the check off),
///      GENESIS_NAME, GENESIS_SYMBOL, GENESIS_CONTRACT_URI, GENESIS_LOGO, GENESIS_DESCRIPTION, LAUNCH_ENABLED.
/// @dev Base mainnet (8453) is production: every value is read from the environment with no default and
///      `_requireProduction` checks the result. When the admin is not the deployer, ownership goes over in two steps:
///      the admin must call `acceptOwnership` on the factory afterwards.
contract DeployLaunchpad is Script, DeployProductionRules {
    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    uint256 internal constant BASE = 8453;
    uint256 internal constant BASE_SEPOLIA = 84532;
    uint256 internal constant ANVIL = 31337;

    function run() external {
        require(block.chainid == BASE || block.chainid == BASE_SEPOLIA || block.chainid == ANVIL, "unsupported chain");
        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        uint256 startBlock = block.number;
        // on production nothing has a default: a value left out stops the script
        bool production = block.chainid == BASE;
        bool local = block.chainid == ANVIL;
        address admin = production ? vm.envAddress("ADMIN_ADDRESS") : vm.envOr("ADMIN_ADDRESS", deployer);

        IPoolManager pm = IPoolManager(vm.envOr("POOL_MANAGER", address(0)));
        if (address(pm) == address(0)) {
            // our own PoolManager only on anvil; Base and Base Sepolia use the canonical one
            require(local, "POOL_MANAGER required on this chain");
            pm = IPoolManager(address(new PoolManager(admin)));
        }
        address stateView = vm.envOr("STATE_VIEW", address(0));
        address quoter = vm.envOr("QUOTER", address(0));
        if (!local) {
            // the lens contracts of that same PoolManager, already deployed
            require(stateView.code.length != 0 && quoter.code.length != 0, "STATE_VIEW and QUOTER required");
            require(
                address(StateView(stateView).poolManager()) == address(pm)
                    && address(V4Quoter(quoter).poolManager()) == address(pm),
                "STATE_VIEW or QUOTER of another PoolManager"
            );
        }
        if (stateView == address(0)) stateView = address(new StateView(pm));
        if (quoter == address(0)) quoter = address(new V4Quoter(pm));

        address wrapperFactory =
            local ? vm.envOr("INCO_WRAPPER_FACTORY", address(0)) : vm.envAddress("INCO_WRAPPER_FACTORY");
        address commonVault = local ? vm.envOr("INCO_COMMON_VAULT", address(0)) : vm.envAddress("INCO_COMMON_VAULT");
        address sanctionsOracle =
            production ? vm.envAddress("SANCTIONS_ORACLE") : vm.envOr("SANCTIONS_ORACLE", address(0));
        if (!local) require(wrapperFactory.code.length != 0, "INCO_WRAPPER_FACTORY has no code");
        if (production) require(sanctionsOracle.code.length != 0, "SANCTIONS_ORACLE has no code");

        LaunchConfig memory cfg;
        cfg.poolManager = pm;
        cfg.treasury = vm.envAddress("TREASURY_ADDRESS");
        cfg.admin = admin;
        cfg.priceUpdater =
            production ? vm.envAddress("PRICE_UPDATER_ADDRESS") : vm.envOr("PRICE_UPDATER_ADDRESS", address(0));
        cfg.ethUsd = local ? vm.envOr("ETH_USD", uint256(3000)) : vm.envUint("ETH_USD");
        cfg.openingMcapUsd = production ? vm.envUint("OPENING_MCAP_USD") : vm.envOr("OPENING_MCAP_USD", uint256(5000));
        cfg.usdc = production ? vm.envAddress("USDC") : vm.envOr("USDC", address(0));
        if (commonVault != address(0)) {
            cfg.dividendExclusions = new address[](1);
            cfg.dividendExclusions[0] = commonVault;
        }
        cfg.genesisName = vm.envOr("GENESIS_NAME", string("Rdctd Genesis"));
        cfg.genesisSymbol = vm.envOr("GENESIS_SYMBOL", string("GENESIS"));
        cfg.genesisContractURI = vm.envOr("GENESIS_CONTRACT_URI", string(""));
        cfg.genesisLogo = vm.envOr("GENESIS_LOGO", string(""));
        cfg.genesisDescription = vm.envOr("GENESIS_DESCRIPTION", string(""));
        // production: said out loud, true or false (a blank or mistyped value must not open launching)
        cfg.launchEnabled = production ? vm.envBool("LAUNCH_ENABLED") : vm.envOr("LAUNCH_ENABLED", true);
        if (!local) _requireProduction(cfg);

        LaunchDeployment memory d = _deployLaunchpad(cfg, deployer, CREATE2_DEPLOYER);
        // the shield router needs the wrapper factory: skipped on a bare anvil without one
        address shieldRouter;
        if (wrapperFactory != address(0)) {
            // WETH is the OP Stack predeploy on Base and Base Sepolia; a bare anvil has none
            shieldRouter = address(new ShieldRouter(pm, wrapperFactory, sanctionsOracle, local ? address(0) : WETH));
        }
        vm.stopBroadcast();

        string memory k = "launchpad";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "startBlock", startBlock);
        vm.serializeAddress(k, "poolManager", address(pm));
        vm.serializeAddress(k, "stateView", stateView);
        vm.serializeAddress(k, "quoter", quoter);
        vm.serializeAddress(k, "weth", WETH);
        vm.serializeAddress(k, "usdc", cfg.usdc);
        vm.serializeAddress(k, "factory", address(d.factory));
        vm.serializeAddress(k, "hook", address(d.hook));
        vm.serializeAddress(k, "escrow", address(d.escrow));
        vm.serializeAddress(k, "tokenDeployer", address(d.tokenDeployer));
        vm.serializeAddress(k, "dividendImpl", address(d.dividendImpl));
        vm.serializeAddress(k, "dividendDeployer", address(d.dividendDeployer));
        vm.serializeAddress(k, "claimHelper", address(d.claimHelper));
        vm.serializeAddress(k, "operationsLib", d.operationsLib);
        vm.serializeAddress(k, "launchValidation", d.launchValidation);
        vm.serializeAddress(k, "announcements", address(d.announcements));
        vm.serializeAddress(k, "swapRouter", address(d.swapRouter));
        vm.serializeAddress(k, "launchBuyAdapter", address(d.launchBuyAdapter));
        vm.serializeAddress(k, "shieldRouter", shieldRouter);
        vm.serializeAddress(k, "incoWrapperFactory", wrapperFactory);
        vm.serializeAddress(k, "incoCommonVault", commonVault);
        vm.serializeAddress(k, "sanctionsOracle", sanctionsOracle);
        vm.serializeAddress(k, "genesis", d.genesis);
        vm.serializeBytes32(k, "genesisPoolId", PoolId.unwrap(d.genesisPoolId));
        vm.serializeInt(k, "ethStartTick", int256(d.ethStartTick));
        vm.serializeInt(k, "usdcStartTick", int256(d.usdcStartTick));
        vm.serializeAddress(k, "admin", admin);
        vm.serializeAddress(k, "treasury", cfg.treasury);
        vm.serializeAddress(k, "priceUpdater", cfg.priceUpdater);
        string memory json = vm.serializeAddress(k, "deployer", deployer);
        string memory path =
            string.concat(vm.projectRoot(), "/deployments/launchpad/", vm.toString(block.chainid), ".json");
        vm.writeJson(json, path);
        console2.log("factory", address(d.factory));
        console2.log("genesis", d.genesis);
        console2.log("shieldRouter", shieldRouter);
        console2.log("ETH opening tick (token0 frame)", int256(d.ethStartTick));
        console2.log("written to", path);
        if (admin != deployer) console2.log("admin must call factory.acceptOwnership()");
    }
}
