// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ImprestTeam} from "./ImprestTeam.sol";

/// @title ImprestTeamFactory
/// @notice A team's Altana wallet calls `create` and becomes the float of new team rules.
/// The factory fixes the float currency (USD₮), the Textile reactor and the starting list of
/// currencies members may be paid in; the owner can change that list later.
contract ImprestTeamFactory {
    address public immutable usdt;
    address public immutable reactor;
    address[] private currencies;
    mapping(address => address) public teamOf; // float => rules

    event TeamCreated(address indexed float, address team, uint128 teamDailyCap);

    error AlreadyCreated();

    constructor(address usdt_, address reactor_, address[] memory currencies_) {
        usdt = usdt_;
        reactor = reactor_;
        currencies = currencies_;
    }

    function defaultCurrencies() external view returns (address[] memory) {
        return currencies;
    }

    function create(uint128 teamDailyCap) external returns (address team) {
        if (teamOf[msg.sender] != address(0)) revert AlreadyCreated();
        team = address(new ImprestTeam(msg.sender, usdt, reactor, teamDailyCap, currencies));
        teamOf[msg.sender] = team;
        emit TeamCreated(msg.sender, team, teamDailyCap);
    }
}
