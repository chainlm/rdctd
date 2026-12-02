// SPDX-License-Identifier: MIT
// Ported from an MIT-licensed launch suite deployed on Base (2026); mechanics unchanged.
pragma solidity 0.8.26;
import {FeeMath} from "../FeeMath.sol";

/// @notice One inclusive tax policy, with atomic complete and focused future-launch updates.
interface IFeeAdmin {
    event TaxPolicyUpdated(uint64 indexed configVersion, FeeMath.TaxPolicy policy);
    function setTaxPolicy(FeeMath.TaxPolicy calldata policy) external;
    function setTaxFeeBounds(FeeMath.TaxFeeBounds calldata bounds) external;
    function setProtocolFeeConfiguration(FeeMath.ProtocolFeeConfiguration calldata configuration) external;
    function setAntiSnipeConfiguration(FeeMath.AntiSnipeConfiguration calldata configuration) external;
    function setMinimumDividendHoldingRequirement(uint256 minimumHolding) external;
    function taxPolicy() external view returns (FeeMath.TaxPolicy memory);
    function previewTaxConfiguration(FeeMath.TaxConfiguration calldata configuration)
        external
        view
        returns (FeeMath.TaxConfigurationPreview memory);
}
