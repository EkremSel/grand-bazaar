// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @notice Minimal Chainlink AggregatorV3 interface.
 * @dev The Coinbase tokenized-stock NAV/reference feeds on Base (e.g. "Coinbase NVDA",
 *      8 decimals) implement it. Round ids follow Chainlink's proxy layout:
 *      roundId = (phaseId << 64) | aggregatorRoundId.
 */
interface IAggregatorV3 {
    function decimals() external view returns (uint8);

    function description() external view returns (string memory);

    function version() external view returns (uint256);

    function getRoundData(uint80 roundId)
        external
        view
        returns (uint80 id, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);

    function latestRoundData()
        external
        view
        returns (uint80 id, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}
