// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ICreatorRightsReceiver} from "../../src/launchpad/interfaces/ICreatorRightsReceiver.sol";

/// @notice A contract with code but no payable receive: native transfers to it revert.
contract RevertingReceiver {
    function ping() external pure returns (bool) {
        return true;
    }
}

/// @notice Accepts native currency.
contract PayableReceiver {
    receive() external payable {}
}

/// @notice `ICreatorRightsReceiver` that records the callback and can be told to answer wrongly.
contract RightsReceiver is ICreatorRightsReceiver {
    bool public wrongSelector;
    bool public shouldRevert;
    address public lastPreviousCreator;
    address public lastToken;
    bytes public lastData;
    uint256 public lastValue;

    function setWrongSelector(bool value) external {
        wrongSelector = value;
    }

    function setShouldRevert(bool value) external {
        shouldRevert = value;
    }

    function onCreatorRightsReceived(address previousCreator, address token, bytes calldata callbackData)
        external
        payable
        override
        returns (bytes4)
    {
        if (shouldRevert) revert("RightsReceiver: no");
        lastPreviousCreator = previousCreator;
        lastToken = token;
        lastData = callbackData;
        lastValue = msg.value;
        if (wrongSelector) return bytes4(0xdeadbeef);
        return ICreatorRightsReceiver.onCreatorRightsReceived.selector;
    }
}
