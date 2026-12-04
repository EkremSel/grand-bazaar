// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IAggregatorV3} from "../IAggregatorV3.sol";

/**
 * @title MirrorPriceFeed
 * @notice TESTNET ONLY. An AggregatorV3-compatible feed whose rounds are copied by a trusted
 *         updater from a real feed on another chain (the Coinbase tokenized-stock NAV feeds
 *         exist on Base mainnet only). Each mirrored round keeps the source's answer and
 *         `updatedAt`, so markets on testnet settle exactly as they would against the source.
 *
 * Never use this on mainnet: whoever owns it decides the price. On mainnet, markets read
 * the real Chainlink feeds directly.
 */
contract MirrorPriceFeed is IAggregatorV3, Ownable {
    struct Round {
        int256 answer;
        uint256 updatedAt;
    }

    uint8 public immutable override decimals;
    string public override description;
    uint256 public constant override version = 1;

    /// @notice The source feed being mirrored (informational).
    address public immutable source;
    uint80 public latestRound;
    mapping(uint80 => Round) private _rounds;

    event RoundMirrored(uint80 indexed roundId, int256 answer, uint256 updatedAt);

    error NonMonotonic();
    error FutureTimestamp();
    error NoData();

    constructor(uint8 decimals_, string memory description_, address source_, address owner_) Ownable(owner_) {
        decimals = decimals_;
        description = description_;
        source = source_;
    }

    /// @notice Append a round. `updatedAt` must increase and cannot be in the future.
    function push(int256 answer, uint256 updatedAt) external onlyOwner returns (uint80 roundId) {
        if (updatedAt > block.timestamp) revert FutureTimestamp();
        if (latestRound != 0 && updatedAt <= _rounds[latestRound].updatedAt) revert NonMonotonic();
        roundId = ++latestRound;
        _rounds[roundId] = Round(answer, updatedAt);
        emit RoundMirrored(roundId, answer, updatedAt);
    }

    function getRoundData(uint80 roundId)
        public
        view
        override
        returns (uint80, int256, uint256, uint256, uint80)
    {
        Round memory r = _rounds[roundId];
        if (r.updatedAt == 0) revert NoData();
        return (roundId, r.answer, r.updatedAt, r.updatedAt, roundId);
    }

    function latestRoundData() external view override returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(latestRound);
    }
}
