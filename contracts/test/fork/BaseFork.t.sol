// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

// Base mainnet fork: the whole suite on the canonical Uniswap v4 PoolManager, with the real confidential-token
// wrapper factory. Skipped unless BASE_FORK_RPC is set.

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchDeployLib} from "../../script/LaunchDeployLib.sol";
import {LaunchFactoryCore} from "../../src/launchpad/LaunchFactoryCore.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {FeeMath} from "../../src/launchpad/FeeMath.sol";
import {IDividend} from "../../src/launchpad/interfaces/IDividend.sol";
import {SwapRouter} from "../../src/launchpad/periphery/SwapRouter.sol";
import {ShieldRouter, IWrapperFactory} from "../../src/launchpad/periphery/ShieldRouter.sol";

contract BaseForkTest is Test, LaunchDeployLib {
    address internal constant POOL_MANAGER = 0x498581fF718922c3f8e6A244956aF099B2652b2b;
    address internal constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address internal constant WRAPPER_FACTORY = 0x6f9a0ECD77C3Dade8Dc14a507cAbABFD746575f8;
    address internal constant COMMON_VAULT = 0x35A38eFec618cD1924CBf4FB84bE187323Fa7E55;
    address internal constant SANCTIONS = 0x3A91A31cB3dC49b4db9Ce721F50a9D076c8D739B;

    LaunchDeployment internal d;
    ShieldRouter internal shieldRouter;
    address internal treasury = makeAddr("treasury");
    address internal creator = makeAddr("creator");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    bool internal forked;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_FORK_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        forked = true;

        LaunchConfig memory cfg;
        cfg.poolManager = IPoolManager(POOL_MANAGER);
        cfg.treasury = treasury;
        cfg.admin = address(this);
        cfg.ethUsd = 3000;
        cfg.openingMcapUsd = 5000;
        cfg.usdc = USDC;
        cfg.dividendExclusions = new address[](1);
        cfg.dividendExclusions[0] = COMMON_VAULT;
        cfg.genesisName = "Rdctd Genesis";
        cfg.genesisSymbol = "GENESIS";
        cfg.launchEnabled = true;
        d = _deployLaunchpad(cfg, address(this), address(this));
        shieldRouter = new ShieldRouter(IPoolManager(POOL_MANAGER), WRAPPER_FACTORY, SANCTIONS);
        vm.deal(creator, 10 ether);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
    }

    function _launch(address quote, uint32 dividendShare) internal returns (address token, PoolKey memory key) {
        LaunchFactoryCore.LaunchParams memory p;
        p.feeSlots = new LaunchHook.FeeSlotInput[](0);
        p.tokenName = "Fork Token";
        p.tokenSymbol = "FORK";
        p.quoteToken = quote;
        p.expectedConfigVersion = d.factory.configVersion();
        p.deadline = uint64(block.timestamp + 1 hours);
        p.metadataKeys = new string[](0);
        p.metadataValues = new string[](0);
        p.taxConfiguration = FeeMath.TaxConfiguration({
            buyTaxRate: 5_000_000,
            sellTaxRate: 5_000_000,
            creatorAllocationShare: FULL_SHARE - dividendShare,
            burnAllocationShare: 0,
            dividendAllocationShare: dividendShare,
            integratorAllocationShare: 0,
            minimumDividendHolding: dividendShare == 0 ? 0 : MIN_DIVIDEND_HOLDING
        });
        p.creatorFeeRecipient = creator;
        p.creatorSalt = _mineCreatorSalt(creator, address(d.tokenDeployer), d.factory.launchTokenInitCodeHash(p));
        uint256 fee = d.factory.nativeLaunchFee();
        vm.prank(creator);
        (token,) = d.factory.createLaunch{value: fee}(p);
        (Currency c0, Currency c1) =
            quote < token ? (Currency.wrap(quote), Currency.wrap(token)) : (Currency.wrap(token), Currency.wrap(quote));
        key = PoolKey({currency0: c0, currency1: c1, fee: 0, tickSpacing: TICK_SPACING, hooks: IHooks(address(d.hook))});
    }

    function _shieldBuy(address buyer, address token, PoolKey memory key, uint256 amountIn)
        internal
        returns (uint256 out)
    {
        vm.prank(buyer);
        out = shieldRouter.buyAndShield{value: amountIn}(
            ShieldRouter.BuyParams({
                poolKey: key,
                token: token,
                amountIn: amountIn,
                amountOutMinimum: 1,
                recipient: buyer,
                deadline: block.timestamp + 60,
                comment: bytes32(0)
            })
        );
    }

    function test_fork_deploysOnCanonicalPoolManager() public view {
        if (!forked) return;
        assertEq(address(d.factory.poolManager()), POOL_MANAGER);
        assertEq(uint160(d.genesis) & 0xffff, 0xdc7d);
        assertEq(d.factory.nativeLaunchFee(), 0.0005 ether);
        assertTrue(d.factory.launchCreationEnabled());
        (bool usdcRegistered,,) = d.factory.quoteConfig(USDC);
        assertTrue(usdcRegistered, "USDC quote registered");
    }

    function test_fork_buyAndShield_realWrapper() public {
        if (!forked) return;
        (address token, PoolKey memory key) = _launch(address(0), 0);
        assertEq(IWrapperFactory(WRAPPER_FACTORY).getWrapper(token), address(0), "no wrapper yet");

        uint256 vaultBefore = IERC20(token).balanceOf(COMMON_VAULT);
        uint256 out = _shieldBuy(alice, token, key, 0.1 ether);

        address wrapper = IWrapperFactory(WRAPPER_FACTORY).getWrapper(token);
        assertTrue(wrapper.code.length != 0, "wrapper created by the real factory");
        assertGt(out, 0);
        assertEq(IERC20(token).balanceOf(COMMON_VAULT) - vaultBefore, out, "underlying in the common vault");
        assertEq(IERC20(token).balanceOf(alice), 0, "no public balance");
        assertEq(IERC20(token).balanceOf(address(shieldRouter)), 0);
        // the wrapper keeps the token's own decimals and exposes an encrypted balance handle for the recipient
        (, bytes memory dec) = wrapper.staticcall(abi.encodeWithSignature("decimals()"));
        assertEq(abi.decode(dec, (uint8)), 18);
        (bool ok, bytes memory handle) =
            wrapper.staticcall(abi.encodeWithSignature("confidentialBalanceOf(address)", alice));
        assertTrue(ok && abi.decode(handle, (bytes32)) != bytes32(0), "encrypted balance handle set");
    }

    function test_fork_commonVaultExcludedFromDividends() public {
        if (!forked) return;
        (address token, PoolKey memory key) = _launch(address(0), FULL_SHARE);
        IDividend dividend = IDividend(d.factory.dividendOf(token));
        assertTrue(dividend.excludedFromDividends(COMMON_VAULT), "vault excluded by default");

        // bob holds in public, alice wraps
        vm.prank(bob);
        d.swapRouter.swapExactInputSingle{value: 0.1 ether}(
            SwapRouter.ExactInputSingleParams({
                poolKey: key,
                zeroForOne: true,
                amountIn: 0.1 ether,
                amountOutMinimum: 1,
                recipient: bob,
                deadline: block.timestamp + 60,
                hookData: ""
            })
        );
        _shieldBuy(alice, token, key, 0.1 ether);
        assertGt(dividend.withdrawableDividendOf(bob), 0, "the public holder earned from alice's buy");
        assertEq(dividend.withdrawableDividendOf(COMMON_VAULT), 0);
        assertEq(dividend.totalShares(), IERC20(token).balanceOf(bob), "only the public balance counts");
    }
}
