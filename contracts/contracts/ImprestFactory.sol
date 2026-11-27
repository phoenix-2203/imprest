// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ImprestPolicy} from "./ImprestPolicy.sol";

/// @title ImprestFactory
/// @notice A business's Altana wallet calls `create` and becomes the float of a new policy.
/// Smart-wallet calls can't deploy contracts directly, so the factory does it for them.
contract ImprestFactory {
    address public immutable token;
    mapping(address => address) public policyOf; // float => policy

    event PolicyCreated(address indexed float, address policy, uint128 floatDailyCap);

    error AlreadyCreated();

    constructor(address token_) {
        token = token_;
    }

    function create(uint128 floatDailyCap) external returns (address policy) {
        if (policyOf[msg.sender] != address(0)) revert AlreadyCreated();
        policy = address(new ImprestPolicy(msg.sender, token, floatDailyCap));
        policyOf[msg.sender] = policy;
        emit PolicyCreated(msg.sender, policy, floatDailyCap);
    }
}
