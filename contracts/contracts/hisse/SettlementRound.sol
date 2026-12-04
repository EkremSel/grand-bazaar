// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IAggregatorV3} from "./IAggregatorV3.sol";

/**
 * @title SettlementRound
 * @notice Proves that a feed round is the FIRST round published at or after a target time.
 *
 * A market settles on the first price published after its resolve time, not on whatever
 * the latest price happens to be when someone calls settle. The caller supplies a round id
 * as a hint and the contract verifies it, so settlement is permissionless and the outcome
 * is fully determined by the feed's history.
 *
 * Phase boundaries: when the hinted round is the first round of a new phase
 * (aggregatorRoundId == 1), the previous phase is not inspected. Feed phase upgrades are
 * rare; this is documented rather than handled.
 */
library SettlementRound {
    error RoundBeforeTarget(uint256 updatedAt, uint256 target);
    error NotFirstRound(uint256 previousUpdatedAt, uint256 target);
    error InvalidAnswer();

    /// @return answer The round's price.
    /// @return updatedAt When the round was published.
    function firstAtOrAfter(IAggregatorV3 feed, uint80 roundId, uint256 target)
        internal
        view
        returns (int256 answer, uint256 updatedAt)
    {
        (, answer,, updatedAt,) = feed.getRoundData(roundId);
        if (updatedAt == 0 || answer <= 0) revert InvalidAnswer();
        if (updatedAt < target) revert RoundBeforeTarget(updatedAt, target);

        // The previous round in the same phase must predate the target.
        if (uint64(roundId) > 1) {
            (,,, uint256 previousUpdatedAt,) = feed.getRoundData(roundId - 1);
            if (previousUpdatedAt >= target) revert NotFirstRound(previousUpdatedAt, target);
        }
    }
}
