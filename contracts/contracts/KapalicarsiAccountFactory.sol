// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {KapalicarsiAccount} from "./KapalicarsiAccount.sol";

/**
 * @title KapalicarsiAccountFactory
 * @notice Deploys one KapalicarsiAccount (EIP-1167 minimal proxy) per user, at a
 *         deterministic address derived from the owner. This is the Grand Bazaar account
 *         model: each user trades on HyperCore through their own account contract,
 *         since CoreWriter actions act on the calling contract's HyperCore account.
 *
 * Clones are ~cheap to deploy (vs a full contract per user) and all share one
 * implementation's logic. The implementation is deployed once and passed in.
 */
contract KapalicarsiAccountFactory {
    using Clones for address;

    /// @notice Shared KapalicarsiAccount implementation cloned for every user.
    address public immutable implementation;

    /// @notice owner => their account (one canonical account per owner).
    mapping(address => address) public accountOf;

    event AccountCreated(address indexed owner, address account);

    error AccountExists();
    error ZeroOwner();

    constructor(address implementation_) {
        require(implementation_ != address(0), "Factory: zero implementation");
        implementation = implementation_;
    }

    /// @notice Create the caller-or-given owner's account (idempotent per owner).
    function createAccount(address owner) external returns (address account) {
        if (owner == address(0)) revert ZeroOwner();
        if (accountOf[owner] != address(0)) revert AccountExists();

        account = implementation.cloneDeterministic(_salt(owner));
        KapalicarsiAccount(account).initialize(owner);

        accountOf[owner] = account;
        emit AccountCreated(owner, account);
    }

    /// @notice Address the account for `owner` will have (or already has).
    function predictAccount(address owner) external view returns (address) {
        return implementation.predictDeterministicAddress(_salt(owner), address(this));
    }

    function _salt(address owner) private pure returns (bytes32) {
        return bytes32(uint256(uint160(owner)));
    }
}
