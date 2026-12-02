// Struct types derived from the generated ABIs, so they always match the contracts (uint32 -> number, uint256 ->
// bigint, as viem encodes them).
import type { ContractFunctionArgs, ContractFunctionReturnType } from 'viem'
import type { launchFactoryAbi, launchTokenDeployerAbi } from './generated/abis.ts'

/** `LaunchFactoryCore.LaunchParams`, the argument of `createLaunch` / `createLaunchAndBuy`. */
export type LaunchParams = ContractFunctionArgs<typeof launchFactoryAbi, 'payable', 'createLaunch'>[0]
export type LaunchBuyParams = ContractFunctionArgs<typeof launchFactoryAbi, 'payable', 'createLaunchAndBuy'>[1]
/** `LaunchHook.FeeSlotInput`. */
export type FeeSlotInput = LaunchParams['feeSlots'][number]
/** `FeeMath.TaxConfiguration` (rates and shares in PERCENTAGE_SCALE, 1e6 = 1%). */
export type TaxConfiguration = LaunchParams['taxConfiguration']
/** `FeeMath.TaxPolicy`, as `factory.taxPolicy()` returns it. */
export type TaxPolicy = ContractFunctionReturnType<typeof launchFactoryAbi, 'view', 'taxPolicy'>
export type ProtocolFeeConfiguration = TaxPolicy['protocolFeeConfiguration']
/** `LaunchToken.GenesisParams` (its ABI encoding is part of the token's CREATE2 init code). */
export type GenesisParams = ContractFunctionArgs<typeof launchTokenDeployerAbi, 'view', 'predictTokenAddress'>[1]
