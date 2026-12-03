// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title HyperCoreLib
 * @notice Thin Solidity bindings for talking to HyperCore from HyperEVM.
 *
 * HyperCore is Hyperliquid's native, high-performance on-chain order-book DEX
 * (perps + spot). HyperEVM contracts do NOT re-implement matching/funding/
 * liquidation — they READ HyperCore state through precompiles and WRITE actions
 * (orders, transfers) through the CoreWriter system contract. This file is the
 * adapter layer that Grand Bazaar is built on.
 *
 * Sources (verify against the version pinned in the Hyperliquid docs before
 * mainnet — addresses/structs are protocol-level and can change):
 *   - https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore
 *   - Official `L1Read.sol` (read precompiles) referenced from those docs
 *   - https://www.quicknode.com/guides/hyperliquid/read-hypercore-oracle-prices-in-hyperevm
 *
 * IMPORTANT semantics to design around (documented, not enforceable here):
 *   - CoreWriter order/vault actions are intentionally DELAYED a few seconds
 *     on-chain to remove a latency edge. EVM-routed order flow is therefore not
 *     HFT-latency; latency-sensitive flow should sign against the Hyperliquid
 *     exchange API directly. See docs/ARCHITECTURE.md.
 *   - Actions act on the HyperCore account of msg.sender, i.e. THIS CONTRACT's
 *     account — not the EOA that called the contract. Per-user trading needs a
 *     per-user account/vault model. See docs/ARCHITECTURE.md.
 */

/// @notice CoreWriter system contract — write actions into HyperCore.
interface ICoreWriter {
    function sendRawAction(bytes calldata data) external;
}

library HyperCore {
    // --------------------------------------------------------------------- //
    //  Well-known addresses                                                 //
    // --------------------------------------------------------------------- //

    /// @notice CoreWriter (write path).
    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;

    /// @notice Send HYPE here to bridge it from HyperEVM -> HyperCore.
    address internal constant HYPE_BRIDGE = 0x2222222222222222222222222222222222222222;

    // Read precompiles. Base is 0x...0800; verified in-session: 0x806 = markPx,
    // 0x807 = oraclePx. The remainder mirror the canonical L1Read.sol layout.
    address internal constant POSITION_PRECOMPILE = 0x0000000000000000000000000000000000000800;
    address internal constant SPOT_BALANCE_PRECOMPILE = 0x0000000000000000000000000000000000000801;
    address internal constant VAULT_EQUITY_PRECOMPILE = 0x0000000000000000000000000000000000000802;
    address internal constant WITHDRAWABLE_PRECOMPILE = 0x0000000000000000000000000000000000000803;
    address internal constant DELEGATIONS_PRECOMPILE = 0x0000000000000000000000000000000000000804;
    address internal constant DELEGATOR_SUMMARY_PRECOMPILE = 0x0000000000000000000000000000000000000805;
    address internal constant MARK_PX_PRECOMPILE = 0x0000000000000000000000000000000000000806;
    address internal constant ORACLE_PX_PRECOMPILE = 0x0000000000000000000000000000000000000807;
    address internal constant SPOT_PX_PRECOMPILE = 0x0000000000000000000000000000000000000808;
    address internal constant L1_BLOCK_NUMBER_PRECOMPILE = 0x0000000000000000000000000000000000000809;
    address internal constant PERP_ASSET_INFO_PRECOMPILE = 0x000000000000000000000000000000000000080a;
    address internal constant SPOT_INFO_PRECOMPILE = 0x000000000000000000000000000000000000080b;
    address internal constant TOKEN_INFO_PRECOMPILE = 0x000000000000000000000000000000000000080C;

    // --------------------------------------------------------------------- //
    //  CoreWriter action encoding                                           //
    // --------------------------------------------------------------------- //
    //  data layout: [version:1 byte][actionId:3 bytes big-endian][abi-encoded args]
    //  Current version is 1.

    uint8 internal constant ENCODING_VERSION = 1;

    bytes3 internal constant ACTION_LIMIT_ORDER = 0x000001;
    bytes3 internal constant ACTION_VAULT_TRANSFER = 0x000002;
    bytes3 internal constant ACTION_SPOT_SEND = 0x000006;
    bytes3 internal constant ACTION_USD_CLASS_TRANSFER = 0x000007;
    bytes3 internal constant ACTION_CANCEL_BY_OID = 0x00000A;
    bytes3 internal constant ACTION_CANCEL_BY_CLOID = 0x00000B;

    // Time-in-force encodings for limit orders.
    uint8 internal constant TIF_ALO = 1; // add-liquidity-only (post-only)
    uint8 internal constant TIF_GTC = 2; // good-til-cancelled
    uint8 internal constant TIF_IOC = 3; // immediate-or-cancel

    // --------------------------------------------------------------------- //
    //  Read structs (mirror official L1Read.sol)                            //
    // --------------------------------------------------------------------- //

    struct PerpAssetInfo {
        string coin;
        uint32 marginTableId;
        uint8 szDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    struct Position {
        int64 szi; // signed size in asset units (10^szDecimals)
        uint64 entryNtl; // entry notional
        int64 isolatedRawUsd;
        uint32 leverage;
        bool isIsolated;
    }

    // --------------------------------------------------------------------- //
    //  Reads                                                                //
    // --------------------------------------------------------------------- //

    /// @notice Validator-submitted oracle price for a perp (the price the perp
    ///         funds/marks against). Raw uint64; scale with `pxTo1e18`.
    function oraclePx(uint32 perpIndex) internal view returns (uint64) {
        return _readPx(ORACLE_PX_PRECOMPILE, perpIndex);
    }

    /// @notice HyperCore mark price for a perp. Raw uint64; scale with `pxTo1e18`.
    function markPx(uint32 perpIndex) internal view returns (uint64) {
        return _readPx(MARK_PX_PRECOMPILE, perpIndex);
    }

    function _readPx(address precompile, uint32 index) private view returns (uint64) {
        (bool ok, bytes memory out) = precompile.staticcall(abi.encode(index));
        require(ok, "HyperCore: px precompile failed");
        return abi.decode(out, (uint64));
    }

    /// @notice Perp metadata, incl. szDecimals needed to normalize prices/sizes.
    function perpAssetInfo(uint32 perpIndex) internal view returns (PerpAssetInfo memory info) {
        (bool ok, bytes memory out) = PERP_ASSET_INFO_PRECOMPILE.staticcall(abi.encode(perpIndex));
        require(ok, "HyperCore: perpAssetInfo failed");
        info = abi.decode(out, (PerpAssetInfo));
    }

    /// @notice This contract's HyperCore perp position for `perpIndex`.
    /// @dev `perp` arg width follows canonical L1Read.sol (uint16); confirm before mainnet.
    function position(address user, uint16 perp) internal view returns (Position memory pos) {
        (bool ok, bytes memory out) = POSITION_PRECOMPILE.staticcall(abi.encode(user, perp));
        require(ok, "HyperCore: position failed");
        pos = abi.decode(out, (Position));
    }

    /// @notice Convert a raw HyperCore perp price (uint64) to 18-decimal fixed point.
    /// @dev human = raw / 10^(6 - szDecimals)  =>  1e18 = raw * 1e18 / 10^(6 - szDecimals).
    function pxTo1e18(uint64 rawPx, uint8 szDecimals) internal pure returns (uint256) {
        require(szDecimals <= 6, "HyperCore: szDecimals > 6");
        uint256 divisor = 10 ** (uint256(6) - szDecimals);
        return (uint256(rawPx) * 1e18) / divisor;
    }

    // --------------------------------------------------------------------- //
    //  Writes                                                               //
    // --------------------------------------------------------------------- //

    /// @notice Place a limit order on HyperCore from this contract's account.
    /// @param asset      perp/spot asset index
    /// @param isBuy      true = long/buy, false = short/sell
    /// @param limitPx    price as 10^8 * human-readable value
    /// @param sz         size as 10^8 * human-readable value
    /// @param reduceOnly only reduce an existing position
    /// @param encodedTif TIF_ALO | TIF_GTC | TIF_IOC
    /// @param cloid      client order id (0 = none)
    function limitOrder(
        uint32 asset,
        bool isBuy,
        uint64 limitPx,
        uint64 sz,
        bool reduceOnly,
        uint8 encodedTif,
        uint128 cloid
    ) internal {
        bytes memory args = abi.encode(asset, isBuy, limitPx, sz, reduceOnly, encodedTif, cloid);
        _send(ACTION_LIMIT_ORDER, args);
    }

    /// @notice Cancel a resting order by exchange order id.
    function cancelByOid(uint32 asset, uint64 oid) internal {
        _send(ACTION_CANCEL_BY_OID, abi.encode(asset, oid));
    }

    /// @notice Cancel a resting order by client order id.
    function cancelByCloid(uint32 asset, uint128 cloid) internal {
        _send(ACTION_CANCEL_BY_CLOID, abi.encode(asset, cloid));
    }

    /// @notice Build the raw CoreWriter payload without sending (useful for tests/off-chain).
    function encodeAction(bytes3 actionId, bytes memory args) internal pure returns (bytes memory) {
        return abi.encodePacked(ENCODING_VERSION, actionId, args);
    }

    function _send(bytes3 actionId, bytes memory args) private {
        ICoreWriter(CORE_WRITER).sendRawAction(encodeAction(actionId, args));
    }
}
