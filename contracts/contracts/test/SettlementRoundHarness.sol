// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IAggregatorV3} from "../hisse/IAggregatorV3.sol";
import {SettlementRound} from "../hisse/SettlementRound.sol";

/// @notice Test-only: exposes SettlementRound so it can be checked against real feeds on a fork.
contract SettlementRoundHarness {
    function firstAtOrAfter(IAggregatorV3 feed, uint80 roundId, uint256 target)
        external
        view
        returns (int256 answer, uint256 updatedAt)
    {
        return SettlementRound.firstAtOrAfter(feed, roundId, target);
    }
}
