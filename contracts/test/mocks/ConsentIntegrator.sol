// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ILaunchConsent} from "../../src/launchpad/interfaces/ILaunchConsent.sol";

/// @notice Integrator contract whose answer to `launchConsent` is configurable.
contract ConsentIntegrator is ILaunchConsent {
    enum Mode {
        ACCEPT,
        REJECT,
        OTHER_WORD,
        REVERT,
        BURN_GAS,
        LONG_RETURN,
        SHORT_RETURN
    }

    Mode public mode;
    uint256 public gasSeen;

    receive() external payable {}

    function setMode(Mode newMode) external {
        mode = newMode;
    }

    function launchConsent(LaunchContext calldata) external view override returns (bytes4) {
        Mode m = mode;
        if (m == Mode.ACCEPT) return ILaunchConsent.launchConsent.selector;
        if (m == Mode.REJECT) return bytes4(keccak256("LAUNCH_REJECTED"));
        if (m == Mode.OTHER_WORD) return bytes4(0x12345678);
        if (m == Mode.REVERT) revert("integrator: no thanks");
        if (m == Mode.BURN_GAS) {
            // Spin until the 50k-gas budget is exhausted: the caller must treat this as "no answer".
            uint256 x;
            while (true) {
                x = uint256(keccak256(abi.encode(x)));
            }
        }
        if (m == Mode.LONG_RETURN) {
            assembly {
                mstore(0x00, shl(224, 0x12345678))
                mstore(0x20, 1)
                return(0x00, 0x40)
            }
        }
        // SHORT_RETURN: fewer than 32 bytes
        assembly {
            mstore(0x00, shl(224, 0x12345678))
            return(0x00, 0x04)
        }
    }
}

/// @notice A contract that does not implement `launchConsent` at all (fallback-free).
contract SilentIntegrator {
    receive() external payable {}
}
