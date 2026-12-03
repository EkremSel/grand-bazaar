// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {HyperCore} from "../hypercore/HyperCoreLib.sol";

/**
 * @dev Test-only harness exposing the pure CoreWriter encoders so we can assert
 *      the on-chain byte layout matches the documented action spec WITHOUT
 *      calling the live CoreWriter/precompiles (which don't exist on a local node).
 */
contract HyperCoreHarness {
    function limitOrderPayload(
        uint32 asset,
        bool isBuy,
        uint64 limitPx,
        uint64 sz,
        bool reduceOnly,
        uint8 tif,
        uint128 cloid
    ) external pure returns (bytes memory) {
        bytes memory args = abi.encode(asset, isBuy, limitPx, sz, reduceOnly, tif, cloid);
        return HyperCore.encodeAction(HyperCore.ACTION_LIMIT_ORDER, args);
    }

    function cancelByOidPayload(uint32 asset, uint64 oid) external pure returns (bytes memory) {
        return HyperCore.encodeAction(HyperCore.ACTION_CANCEL_BY_OID, abi.encode(asset, oid));
    }

    function pxTo1e18(uint64 rawPx, uint8 szDecimals) external pure returns (uint256) {
        return HyperCore.pxTo1e18(rawPx, szDecimals);
    }
}
