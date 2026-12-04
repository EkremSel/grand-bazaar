// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {IAggregatorV3} from "./IAggregatorV3.sol";
import {SettlementRound} from "./SettlementRound.sol";

/**
 * @title HisseMarket
 * @notice A yes/no market on a tokenized stock's onchain reference price, e.g.
 *         "Will NVDA's reference value be >= $150 at Friday's close?".
 *
 * Pricing is parimutuel: stakes go into a YES pool and a NO pool, the implied
 * probability of YES is yesPool / (yesPool + noPool), and the winning side splits
 * the whole pot pro rata. There is no fee and no admin: once created, nobody can
 * change the question, the price source or the outcome.
 *
 * Lifecycle:
 *   Open      stakes accepted until `closeTime`.
 *   Settle    after `resolveTime`, anyone calls `settle(roundId)` with the first feed
 *             round published at or after `resolveTime`. YES wins if price >= strike.
 *   Invalid   everyone is refunded if: that first round arrived later than
 *             `resolveTime + SETTLE_WINDOW`; no round has arrived by then; or the
 *             winning side has no stake.
 *   Claim     winners (or everyone, if Invalid) call `claim()`.
 *
 * Deployed as EIP-1167 clones by HisseMarketFactory. The collateral is assumed to be
 * a standard ERC-20 (e.g. USDC); fee-on-transfer tokens are not supported.
 */
contract HisseMarket is Initializable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum State {
        Open,
        Resolved,
        Invalid
    }

    /// @notice How late the settlement price may be published after `resolveTime`.
    /// @dev Covers weekends and holidays, when stock reference feeds stop moving.
    uint256 public constant SETTLE_WINDOW = 4 days;

    IERC20 public collateral;
    IAggregatorV3 public feed;
    /// @notice Threshold in the feed's units (8 decimals for the Coinbase stock feeds).
    int256 public strike;
    uint64 public closeTime;
    uint64 public resolveTime;
    string public symbol;
    string public question;

    State public state;
    bool public yesWon;
    int256 public settlementPrice;
    uint256 public settlementUpdatedAt;

    uint256 public yesPool;
    uint256 public noPool;
    mapping(address => uint256) public yesStake;
    mapping(address => uint256) public noStake;

    event Staked(address indexed user, bool indexed yes, uint256 amount, uint256 yesPool, uint256 noPool);
    event Resolved(bool yesWon, int256 price, uint256 updatedAt, uint80 roundId);
    event Invalidated(string reason);
    event Claimed(address indexed user, uint256 payout);

    error MarketClosed();
    error MarketNotOpen();
    error TooEarly();
    error ZeroAmount();
    error NothingToClaim();
    error SettlementStillPossible();
    error BadTimes();
    error BadStrike();

    constructor() {
        _disableInitializers();
    }

    function initialize(
        IERC20 collateral_,
        IAggregatorV3 feed_,
        int256 strike_,
        uint64 closeTime_,
        uint64 resolveTime_,
        string calldata symbol_,
        string calldata question_
    ) external initializer {
        if (strike_ <= 0) revert BadStrike();
        if (closeTime_ <= block.timestamp || resolveTime_ < closeTime_) revert BadTimes();
        collateral = collateral_;
        feed = feed_;
        strike = strike_;
        closeTime = closeTime_;
        resolveTime = resolveTime_;
        symbol = symbol_;
        question = question_;
    }

    // ------------------------------------------------------------------ staking

    /// @notice Stake `amount` of collateral on YES (`yes = true`) or NO.
    function stake(bool yes, uint256 amount) external nonReentrant {
        if (state != State.Open) revert MarketNotOpen();
        if (block.timestamp >= closeTime) revert MarketClosed();
        if (amount == 0) revert ZeroAmount();

        if (yes) {
            yesStake[msg.sender] += amount;
            yesPool += amount;
        } else {
            noStake[msg.sender] += amount;
            noPool += amount;
        }
        collateral.safeTransferFrom(msg.sender, address(this), amount);
        emit Staked(msg.sender, yes, amount, yesPool, noPool);
    }

    // --------------------------------------------------------------- settlement

    /**
     * @notice Settle using `roundId`, which must be the first feed round published at or
     *         after `resolveTime`. If that round came too late, the market is invalidated.
     */
    function settle(uint80 roundId) external {
        if (state != State.Open) revert MarketNotOpen();
        if (block.timestamp < resolveTime) revert TooEarly();

        (int256 price, uint256 updatedAt) = SettlementRound.firstAtOrAfter(feed, roundId, resolveTime);

        if (updatedAt > uint256(resolveTime) + SETTLE_WINDOW) {
            _invalidate("settlement price published too late");
            return;
        }

        bool yes = price >= strike;
        if ((yes ? yesPool : noPool) == 0) {
            // Nobody backed the winning side: refund everyone rather than strand the pot.
            _invalidate("no stake on the winning side");
            return;
        }

        state = State.Resolved;
        yesWon = yes;
        settlementPrice = price;
        settlementUpdatedAt = updatedAt;
        emit Resolved(yes, price, updatedAt, roundId);
    }

    /// @notice Invalidate when the window has passed and the feed has published nothing since `resolveTime`.
    function invalidateNoData() external {
        if (state != State.Open) revert MarketNotOpen();
        if (block.timestamp <= uint256(resolveTime) + SETTLE_WINDOW) revert TooEarly();
        (,,, uint256 latestUpdatedAt,) = feed.latestRoundData();
        if (latestUpdatedAt >= resolveTime) revert SettlementStillPossible();
        _invalidate("no settlement price published");
    }

    // ------------------------------------------------------------------- claims

    /// @notice Pay out the caller's winnings, or refund their stake if the market is Invalid.
    function claim() external nonReentrant returns (uint256 payout) {
        if (state == State.Open) revert MarketNotOpen();

        uint256 y = yesStake[msg.sender];
        uint256 n = noStake[msg.sender];
        if (y + n == 0) revert NothingToClaim();
        yesStake[msg.sender] = 0;
        noStake[msg.sender] = 0;

        uint256 pot = yesPool + noPool;
        if (state == State.Invalid) {
            payout = y + n;
        } else if (yesWon) {
            payout = y == 0 ? 0 : Math.mulDiv(y, pot, yesPool);
        } else {
            payout = n == 0 ? 0 : Math.mulDiv(n, pot, noPool);
        }

        if (payout > 0) collateral.safeTransfer(msg.sender, payout);
        emit Claimed(msg.sender, payout);
    }

    // -------------------------------------------------------------------- views

    /// @notice Implied probability of YES in basis points (5000 when the market is empty).
    function probabilityYesBps() external view returns (uint256) {
        uint256 pot = yesPool + noPool;
        return pot == 0 ? 5000 : Math.mulDiv(yesPool, 10_000, pot);
    }

    /// @notice What `amount` staked on a side would pay out if that side won, given current pools.
    function quotePayout(bool yes, uint256 amount) external view returns (uint256) {
        uint256 side = (yes ? yesPool : noPool) + amount;
        return Math.mulDiv(amount, yesPool + noPool + amount, side);
    }

    function _invalidate(string memory reason) private {
        state = State.Invalid;
        emit Invalidated(reason);
    }
}
