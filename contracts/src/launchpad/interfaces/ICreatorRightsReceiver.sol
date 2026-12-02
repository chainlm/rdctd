// SPDX-License-Identifier: MIT
// Ported from an MIT-licensed launch suite deployed on Base (2026); mechanics unchanged.
pragma solidity 0.8.26;

interface ICreatorRightsReceiver {
    function onCreatorRightsReceived(address previousCreator, address token, bytes calldata callbackData)
        external
        payable
        returns (bytes4 selector);
}
