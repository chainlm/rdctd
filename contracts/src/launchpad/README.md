# Ballast v2 launch suite (`contracts/src/launchpad`)

A port of an MIT-licensed Uniswap v4 tax-token launch suite (verified source fetched from Base, 2026) onto our own
Uniswap v4 libraries for GIWA Sepolia (chain id 91342, Cancun). Mechanics, numbers, constants, struct fields, event and
error names are unchanged; only contract/library/file names were made Ballast-neutral. Every ported file carries the MIT
SPDX tag plus the line `// Ported from an MIT-licensed launch suite deployed on Base (2026); mechanics unchanged.`
`DojangGate.sol` is Ballast's own and untouched.

## File map (new ← original)

| New file | Original | Notes |
|---|---|---|
| `LaunchFactory.sol` | `TaxRWAERC20LaunchpadFactory` | deployed factory: quote registry, price updater, creation switch |
| `LaunchFactoryBase.sol` | `TaxERC20FactoryBase` | abstract; binds token/dividend deployers |
| `LaunchFactoryCore.sol` | `TaxLaunchpadFactoryCore` | abstract; genesis, governance, creator rights |
| `LaunchValidation.sol` | `TaxLaunchValidation` | stateless; `new`-ed by the factory constructor |
| `LaunchOperations.sol` | `TaxLaunchOperations` | **external library** (public functions), see linking below |
| `LaunchHook.sol` | `TaxLaunchHook` | the single shared v4 hook |
| `BaseHook.sol` | `BaseHook` (in-repo) | kept, see below |
| `FeeEscrow.sol` | `FeeEscrow` | replaces the old Ballast `FeeEscrow.sol` |
| `LaunchTokenDeployer.sol` / `LaunchToken.sol` | `TaxLaunchTokenDeployer` / `TaxLaunchToken` | `ITaxLaunchTokenFactory` → `ILaunchTokenFactory` |
| `Dividend.sol` / `DividendDeployer.sol` / `DividendClaimHelper.sol` | `TaxDividend` / `TaxDividendDeployer` / `TaxDividendClaimHelper` | inner interfaces lose the `Tax` prefix the same way |
| `LaunchConsent.sol`, `AnnouncementRegistry.sol` | same names | |
| `FeeMath.sol` | `TaxFeeMath` | structs keep their names (`TaxConfiguration`, `TaxPolicy`, ...) |
| `LaunchConstants.sol` | `TaxSuiteConstants` | plus two Ballast constants for DojangGate (see deviations) |
| `LaunchBuyAdapterBase.sol` | `LaunchBuyAdapterBase` | abstract base for the adapter C2 writes; the original router-specific adapter and its two router interfaces were not ported |
| `interfaces/IQuoteRegistry.sol` | `IRWAQuoteRegistry` | |
| `interfaces/IDividend.sol`, `IDividendClaimHelper.sol`, `IFeeAdmin.sol` | `ITaxDividend`, `ITaxDividendClaimHelper`, `ITaxFeeAdmin` | |
| `interfaces/ILaunchBuyAdapter.sol`, `ICreatorRightsReceiver.sol`, `ILaunchTokenMetadata.sol`, `ILaunchConsent.sol` | same names | |
| `libraries/CurrencySettler.sol` | v4-core `test/utils/CurrencySettler.sol` (MIT) | see substitutions |
| `interfaces/ILaunch.sol` | — (Ballast) | only `IDojangScroll`, so the untouched `DojangGate.sol` compiles |

## Uniswap v4 version adaptations

The original compiled against v4-core v1.0.x, where `SwapParams` / `ModifyLiquidityParams` lived inside `IPoolManager`.
Ours is v4-periphery `main` @ 9969eec4 with v4-core v4.0.0, which moved them to `types/PoolOperation.sol`. Changes:

- `IPoolManager.SwapParams` → `SwapParams`, `IPoolManager.ModifyLiquidityParams` → `ModifyLiquidityParams`, imported via
  `import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";` in `BaseHook.sol`
  and `LaunchHook.sol` (the only two files that use them). `IHooks` callback signatures are otherwise identical.
- Import prefix `v4-core/src/...` → `@uniswap/v4-core/src/...` (our remapping; same files).
- OpenZeppelin v5.0.2 is reached through `lib/v4-periphery/lib/v4-core/lib/openzeppelin-contracts`; the remapping
  `@openzeppelin/contracts/=...` was added to `contracts/remappings.txt`. The original used OZ 5.0.x; the APIs used
  (`Ownable2Step`, `ReentrancyGuard._reentrancyGuardEntered`, `Initializable`, `Clones`, `SafeERC20`, `Math.mulDiv`,
  `Address.sendValue`, `IERC20Errors`) are unchanged.
- `BaseHook`: their 212-line in-repo base was ported rather than using v4-periphery's. It is MIT, fail-closed on
  unimplemented callbacks, validates `getHookPermissions()` against the address in the constructor exactly like the
  original, and defines `NotPoolManager`, which `LaunchHook.unlockCallback` reverts with. Swapping in v4-periphery's
  base would have changed error selectors and the `poolManager` getter type for no functional gain.

## Substitutions (licence-driven)

- `LiquidityAmounts`: the original used v4-core's `test/utils/LiquidityAmounts.sol` (UNLICENSED). `LaunchValidation`
  now imports `v4-periphery/libraries/LiquidityAmounts.sol` (MIT). `getLiquidityForAmount0/1` have the same signature
  and the same math; the only difference is the uint128 downcast (`SafeCast.toUint128`, which reverts with
  `SafeCastOverflow()` instead of `require(..., "liquidity overflow")`). `resolveSeedPositions` then rejects
  `liquidity >= int128.max` itself, as before.
- `CurrencySettler`: v4-periphery has no such library, so the v4-core test utility (MIT, byte-identical to the copy in
  the original bundle) is ported into `libraries/CurrencySettler.sol` instead of importing from a dependency's `test/`
  path. Only `settle` is used (the hook pays the single-sided seed from its own balance).
- No BUSL-1.1 file was copied. `Dividend` still imports v4-core's `TransientStateLibrary` (MIT) from our lib for
  `isUnlocked`; it transitively uses BUSL files inside v4-core, exactly as the original did.

## Not byte-for-byte, and why

- NatSpec only: references to other chains, the original router and an upstream reference were neutralised
  (`LaunchFactory`, `LaunchHook.initialize`, `Dividend`, `BaseHook`, `IQuoteRegistry`, `LaunchToken` titles). No code.
- `LaunchConstants` gained `MAX_ATTESTERS = 8` and `DOJANG_GAS = 100_000` (recovered from the pre-v2 constants file)
  and `interfaces/ILaunch.sol` holds `IDojangScroll`: both exist only so `DojangGate.sol` keeps compiling untouched.
- `forge fmt` (line length 120) reflowed a few signatures; token-for-token the code is identical to the original
  after the renames (verified by a whitespace/comment-insensitive diff during the port).
- Sizes are ~40-110 B smaller than on Base because our `foundry.toml` sets `bytecode_hash = "none"`.

## Hook permission bits (C2 mines the salt)

`Hooks.validateHookPermissions` runs in the `BaseHook` constructor, so `LaunchHook` can only be deployed at an
address whose low 14 bits equal: beforeInitialize (1<<13) | beforeAddLiquidity (1<<11) | beforeRemoveLiquidity
(1<<9) | beforeSwap (1<<7) | afterSwap (1<<6) | beforeSwapReturnDelta (1<<3) | afterSwapReturnDelta (1<<2)
= `0x2ACC`. The constructor is `LaunchHook(IPoolManager poolManager, address hookDeployer)`; `hookDeployer` is the
only account allowed to call the one-shot `initialize(factory, feeEscrow)`. Pool LP fee is 0 (not dynamic).

## External library linking (required)

`LaunchOperations` is a library with `public` functions and is linked, not inlined (it exists to keep `LaunchFactory`
under 24,576 B). It must be deployed once and its address linked into `LaunchFactory` (and nothing else). With
`forge script` this happens automatically (the script deploys and links libraries in the same broadcast); for
`forge create` / verification pass `--libraries src/launchpad/LaunchOperations.sol:LaunchOperations:<address>` or put
the same string in `libraries = [...]` in `foundry.toml`. `LaunchValidation` needs no linking (the factory `new`s it).

Deploy order the wiring checks force: `LaunchHook` (CREATE2, mined) → `FeeEscrow(poolManager, hook)` →
`DividendClaimHelper(hook)` → `Dividend(wrappedNative, claimHelper)` implementation → `DividendDeployer(initializer,
impl)` → `LaunchTokenDeployer(initializer)` → `LaunchFactory(poolManager, hook, tokenDeployer, dividendDeployer,
FactoryInitialization)` → `hook.initialize(factory, feeEscrow)` → `tokenDeployer.initializeFactory` /
`dividendDeployer.initializeFactory` → `AnnouncementRegistry(factory)` + `factory.setAnnouncementRegistry` →
optional `setLaunchBuyAdapter` → `setLaunchCreationEnabled(true)` (re-validates the whole wiring).

## Build status (2026-11-22)

`forge build`: compiler run successful, no solc warnings (forge-lint prints style notes only). `forge fmt --check
src/launchpad` clean. Runtime sizes: `LaunchFactory` 23,735 B, `LaunchHook` 23,644 B, `LaunchOperations` 10,520 B,
`LaunchValidation` 13,671 B, `Dividend` 11,519 B, `LaunchToken` 5,758 B, `LaunchTokenDeployer` 10,091 B,
`DividendClaimHelper` 2,412 B, `FeeEscrow` 1,832 B, `AnnouncementRegistry` 1,139 B, `DividendDeployer` 986 B.
The pre-v2 deploy script is parked in `contracts/script/_old/` and excluded via `skip` in `foundry.toml`.
