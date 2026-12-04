// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAggregatorV3} from "./IAggregatorV3.sol";
import {HisseMarket} from "./HisseMarket.sol";

/**
 * @title HisseMarketFactory
 * @notice Creates HisseMarket clones. Anyone can open a market, but only on price feeds
 *         the owner has approved (the Coinbase tokenized-stock NAV feeds on Base, or their
 *         testnet mirrors). The owner can approve or remove feeds for NEW markets only;
 *         it has no power over markets that already exist.
 */
contract HisseMarketFactory is Ownable {
    using Clones for address;

    /// @notice Longest a market may run before it resolves.
    uint256 public constant MAX_DURATION = 400 days;

    address public immutable implementation;
    IERC20 public immutable collateral;

    mapping(address => bool) public feedAllowed;
    address[] public markets;

    event FeedAllowed(address indexed feed, bool allowed);
    event MarketCreated(
        address indexed market,
        address indexed feed,
        address indexed creator,
        int256 strike,
        uint64 closeTime,
        uint64 resolveTime,
        string symbol,
        string question
    );

    error FeedNotAllowed();
    error TooLong();
    error ZeroAddress();

    constructor(address implementation_, IERC20 collateral_, address owner_) Ownable(owner_) {
        if (implementation_ == address(0) || address(collateral_) == address(0)) revert ZeroAddress();
        implementation = implementation_;
        collateral = collateral_;
    }

    function setFeedAllowed(address feed, bool allowed) external onlyOwner {
        if (feed == address(0)) revert ZeroAddress();
        feedAllowed[feed] = allowed;
        emit FeedAllowed(feed, allowed);
    }

    function createMarket(
        address feed,
        int256 strike,
        uint64 closeTime,
        uint64 resolveTime,
        string calldata symbol,
        string calldata question
    ) external returns (address market) {
        if (!feedAllowed[feed]) revert FeedNotAllowed();
        if (resolveTime > block.timestamp + MAX_DURATION) revert TooLong();

        market = implementation.clone();
        HisseMarket(market).initialize(collateral, IAggregatorV3(feed), strike, closeTime, resolveTime, symbol, question);
        markets.push(market);
        emit MarketCreated(market, feed, msg.sender, strike, closeTime, resolveTime, symbol, question);
    }

    function marketsCount() external view returns (uint256) {
        return markets.length;
    }

    /// @notice Page through markets, newest last.
    function getMarkets(uint256 offset, uint256 limit) external view returns (address[] memory page) {
        uint256 total = markets.length;
        if (offset >= total) return new address[](0);
        uint256 end = offset + limit > total ? total : offset + limit;
        page = new address[](end - offset);
        for (uint256 i = offset; i < end; i++) {
            page[i - offset] = markets[i];
        }
    }
}
