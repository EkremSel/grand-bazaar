// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {HyperCore} from "./hypercore/HyperCoreLib.sol";

/**
 * @title KapalicarsiAccount
 * @notice Grand Bazaar reference contract: a per-user managed account that trades on
 *         Hyperliquid's native order book (HyperCore) from HyperEVM, instead of
 *         re-implementing a vAMM/clearing house on-chain.
 *
 * Account model: one account contract PER USER, deployed as an EIP-1167 minimal
 * proxy by `KapalicarsiAccountFactory`. CoreWriter actions act on the HyperCore
 * account of msg.sender (= this contract's address), so each user needs their own
 * contract; the user is `owner` and the only one who can place/cancel orders.
 *
 * Because it's deployed via clones, state is set in `initialize()` (clones don't
 * run constructors), and the implementation disables initializers on construction.
 *
 * Design choice: rather than re-implementing a vAMM / clearing house / oracle
 * stack, matching, risk, funding and liquidation are delegated to HyperCore's
 * native engine; prices come from the HyperCore.oraclePx() / markPx() precompiles.
 *
 * Writes (orders) relay to HyperCore via CoreWriter and are intentionally DELAYED
 * a few seconds on-chain (anti-frontrunning) — do not treat order placement as a
 * synchronous fill; index fills from HyperCore. See docs/ARCHITECTURE.md.
 */
contract KapalicarsiAccount is Initializable, OwnableUpgradeable {
    /// @dev Emitted on every order relayed to HyperCore so an off-chain indexer can track intent.
    event OrderPlaced(
        uint32 indexed asset,
        bool isBuy,
        uint64 limitPx,
        uint64 sz,
        bool reduceOnly,
        uint8 tif,
        uint128 cloid
    );
    event OrderCancelled(uint32 indexed asset, uint64 oid, uint128 cloid);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initialize a freshly-cloned account. Callable once.
    function initialize(address owner_) external initializer {
        __Ownable_init(owner_);
    }

    // ----------------------------- Reads ------------------------------------ //

    /// @notice Oracle price for a perp, normalized to 18 decimals.
    function oraclePrice1e18(uint32 perpIndex) external view returns (uint256) {
        HyperCore.PerpAssetInfo memory info = HyperCore.perpAssetInfo(perpIndex);
        return HyperCore.pxTo1e18(HyperCore.oraclePx(perpIndex), info.szDecimals);
    }

    /// @notice Mark price for a perp, normalized to 18 decimals.
    function markPrice1e18(uint32 perpIndex) external view returns (uint256) {
        HyperCore.PerpAssetInfo memory info = HyperCore.perpAssetInfo(perpIndex);
        return HyperCore.pxTo1e18(HyperCore.markPx(perpIndex), info.szDecimals);
    }

    /// @notice This account's current HyperCore perp position.
    function getPosition(uint16 perpIndex) external view returns (HyperCore.Position memory) {
        return HyperCore.position(address(this), perpIndex);
    }

    // ----------------------------- Writes ----------------------------------- //

    /// @notice Place a limit order on HyperCore. px/sz are 10^8 * human value.
    function placeLimitOrder(
        uint32 asset,
        bool isBuy,
        uint64 limitPx,
        uint64 sz,
        bool reduceOnly,
        uint8 tif,
        uint128 cloid
    ) external onlyOwner {
        HyperCore.limitOrder(asset, isBuy, limitPx, sz, reduceOnly, tif, cloid);
        emit OrderPlaced(asset, isBuy, limitPx, sz, reduceOnly, tif, cloid);
    }

    /// @notice Convenience: a marketable IOC order. `limitPx` should be an
    ///         aggressive bound (e.g. oracle ± slippage) — HyperCore has no
    ///         "market" type; a far IOC limit is the standard equivalent.
    function placeMarketableOrder(
        uint32 asset,
        bool isBuy,
        uint64 limitPx,
        uint64 sz,
        bool reduceOnly,
        uint128 cloid
    ) external onlyOwner {
        HyperCore.limitOrder(asset, isBuy, limitPx, sz, reduceOnly, HyperCore.TIF_IOC, cloid);
        emit OrderPlaced(asset, isBuy, limitPx, sz, reduceOnly, HyperCore.TIF_IOC, cloid);
    }

    function cancelByOid(uint32 asset, uint64 oid) external onlyOwner {
        HyperCore.cancelByOid(asset, oid);
        emit OrderCancelled(asset, oid, 0);
    }

    function cancelByCloid(uint32 asset, uint128 cloid) external onlyOwner {
        HyperCore.cancelByCloid(asset, cloid);
        emit OrderCancelled(asset, 0, cloid);
    }
}
