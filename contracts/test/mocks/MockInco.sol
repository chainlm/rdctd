// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IERC20Like {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Stands in for the confidential-token wrapper: `wrap` pulls the underlying from the caller into the shared
///         vault and records the credited amount in the clear (the real one keeps it encrypted).
contract MockWrapper {
    address public immutable underlying;
    address public immutable vault;
    mapping(address => uint256) public wrappedOf;
    /// @dev Test switch: pull one unit less than asked, as a misbehaving wrapper would.
    bool public shortPull;

    constructor(address underlying_, address vault_) {
        underlying = underlying_;
        vault = vault_;
    }

    function setShortPull(bool on) external {
        shortPull = on;
    }

    function wrap(address to, uint256 amount) external returns (bytes32) {
        uint256 pulled = shortPull ? amount - 1 : amount;
        require(IERC20Like(underlying).transferFrom(msg.sender, vault, pulled), "pull");
        wrappedOf[to] += pulled;
        return keccak256(abi.encode(to, amount));
    }
}

/// @notice Stands in for the wrapper factory: one wrapper per token, created by anyone, all sharing one vault.
contract MockWrapperFactory {
    address public immutable vault;
    mapping(address => address) public getWrapper;
    uint256 public created;

    error WrapperAlreadyExists();

    constructor(address vault_) {
        vault = vault_;
    }

    function createWrapper(address token) external returns (address wrapper) {
        if (getWrapper[token] != address(0)) revert WrapperAlreadyExists();
        wrapper = address(new MockWrapper{salt: keccak256(abi.encode(token))}(token, vault));
        getWrapper[token] = wrapper;
        ++created;
    }
}

/// @notice A sanctions list in the shape of the Chainalysis oracle.
contract MockSanctions {
    mapping(address => bool) public isSanctioned;

    function set(address account, bool sanctioned) external {
        isSanctioned[account] = sanctioned;
    }
}
