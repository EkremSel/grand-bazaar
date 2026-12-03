/**
 * Pure encoders for the Grand Bazaar order-submission path on HyperCore.
 *
 * The flow is NON-CUSTODIAL: no server ever holds user keys. Each user trades
 * through their own `KapalicarsiAccount` clone, whose order/cancel methods are
 * `onlyOwner` (owner = the user's EOA). This module produces the exact calldata
 * the user's wallet sends TO their clone — it does not (and cannot) sign or
 * submit. The clone then relays the action to HyperCore via CoreWriter.
 *
 * This module is the wire layer: cloid generation, human -> HyperCore fixed-point
 * scaling, time-in-force / side mapping, and ABI calldata encoding for the four
 * order-relevant `KapalicarsiAccount` methods. It is pure (only `ethers` + node
 * `crypto`) so it can be unit-cross-checked against an independent encoding.
 *
 * Wire convention (MUST match contracts/contracts/KapalicarsiAccount.sol +
 * HyperCoreLib.sol, pinned by contracts/test/HyperCoreEncoding.test.ts):
 *   - limitPx and sz are uint64 = round(human * 1e8).
 *   - tif: 1 = ALO (post-only), 2 = GTC, 3 = IOC.
 *   - cloid: uint128 (0 = "no cloid"); we always send a non-zero one so fills
 *     can be correlated back to the originating order.
 *
 * Verify all widths/scales against the pinned Hyperliquid CoreWriter spec before
 * mainnet (same caveat as HyperCoreLib.sol). See docs/ARCHITECTURE.md.
 */
import * as crypto from 'crypto';
import { Interface, parseUnits, toBeHex } from 'ethers';

/** HyperCore px/sz fixed-point scale (1e8). */
export const PX_SZ_SCALE = 100_000_000n;

/** Time-in-force encodings accepted by `placeLimitOrder`. */
export const TIF = { ALO: 1, GTC: 2, IOC: 3 } as const;
export type TifCode = (typeof TIF)[keyof typeof TIF];

export const MAX_UINT32 = 2n ** 32n - 1n;
export const MAX_UINT64 = 2n ** 64n - 1n;
export const MAX_UINT128 = 2n ** 128n - 1n;

/**
 * Human-readable ABI of the order-relevant `KapalicarsiAccount` methods. Kept
 * inline (not imported from the contracts build) so consumers don't depend on
 * Hardhat artifacts. Signatures MUST stay in sync with KapalicarsiAccount.sol.
 */
const ACCOUNT_ABI = [
  'function placeLimitOrder(uint32 asset, bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly, uint8 tif, uint128 cloid)',
  'function placeMarketableOrder(uint32 asset, bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly, uint128 cloid)',
  'function cancelByOid(uint32 asset, uint64 oid)',
  'function cancelByCloid(uint32 asset, uint128 cloid)',
] as const;

const accountInterface = new Interface(ACCOUNT_ABI as unknown as string[]);

/** A 128-bit client order id as a canonical 0x-prefixed, 32-hex-char lowercase string. */
export function generateCloid(): string {
  let hex = '0x' + crypto.randomBytes(16).toString('hex');
  // 0 means "no cloid" to the contract; regenerate on the (astronomically
  // unlikely) all-zero draw so every intent gets a correlatable id.
  while (normalizeCloid(hex) === 0n) {
    hex = '0x' + crypto.randomBytes(16).toString('hex');
  }
  return hex;
}

/** Parse a cloid hex string into a uint128 bigint (validates range). */
export function normalizeCloid(cloid: string): bigint {
  let value: bigint;
  try {
    value = BigInt(cloid);
  } catch {
    throw new Error(`Invalid cloid (not hex): ${cloid}`);
  }
  if (value < 0n || value > MAX_UINT128) {
    throw new Error(`cloid out of uint128 range: ${cloid}`);
  }
  return value;
}

/** Canonical 0x + 32-hex-char lowercase form of a cloid (for storage / display). */
export function canonicalCloid(cloid: string): string {
  return toBeHex(normalizeCloid(cloid), 16);
}

/**
 * Scale a human price/size to HyperCore's uint64 1e8 fixed point.
 * `maxDecimals` is the asset's allowed precision (size -> szDecimals; perp price
 * -> 6 - szDecimals); the value is rounded to it first, then to 1e8. Throws on a
 * non-positive result or uint64 overflow. Uses string-based `parseUnits` so there
 * is no float drift.
 */
export function scaleToWire(value: number, maxDecimals: number, label: string): bigint {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive finite number (got ${value})`);
  }
  const decimals = Math.max(0, Math.min(maxDecimals, 8));
  const raw = parseUnits(value.toFixed(decimals), 8); // 1e8 fixed point, exact
  if (raw <= 0n) {
    throw new Error(`${label} rounds to zero at ${decimals} decimals (got ${value})`);
  }
  if (raw > MAX_UINT64) {
    throw new Error(`${label} exceeds uint64 after 1e8 scaling (got ${value})`);
  }
  return raw;
}

/** 'long' -> buy (isBuy true); 'short' -> sell. */
export function isBuyForSide(side: 'long' | 'short'): boolean {
  return side === 'long';
}

/**
 * Map an order's intent to a HyperCore TIF code.
 *   market           -> IOC (HyperCore has no market type; a marketable IOC is the
 *                       standard equivalent — priced with a slippage bound elsewhere).
 *   postOnly         -> ALO (add-liquidity-only).
 *   timeInForce IOC/FOK -> IOC (FOK is not a CoreWriter TIF; IOC is the closest).
 *   otherwise        -> GTC.
 */
export function resolveTif(opts: {
  type?: string;
  postOnly?: boolean;
  timeInForce?: string;
}): TifCode {
  if (opts.type === 'market') return TIF.IOC;
  if (opts.postOnly) return TIF.ALO;
  const tif = (opts.timeInForce || 'GTC').toUpperCase();
  if (tif === 'IOC' || tif === 'FOK') return TIF.IOC;
  return TIF.GTC;
}

function assertUint(value: bigint, max: bigint, label: string): bigint {
  if (value < 0n || value > max) {
    throw new Error(`${label} out of range: ${value}`);
  }
  return value;
}

export interface LimitOrderArgs {
  asset: number;
  isBuy: boolean;
  limitPx: bigint; // 1e8-scaled uint64
  sz: bigint; // 1e8-scaled uint64
  reduceOnly: boolean;
  tif: number;
  cloid: bigint; // uint128
}

/** ABI-encode `placeLimitOrder(...)` calldata for a user's clone. */
export function encodeLimitOrder(a: LimitOrderArgs): string {
  return accountInterface.encodeFunctionData('placeLimitOrder', [
    assertUint(BigInt(a.asset), MAX_UINT32, 'asset'),
    a.isBuy,
    assertUint(a.limitPx, MAX_UINT64, 'limitPx'),
    assertUint(a.sz, MAX_UINT64, 'sz'),
    a.reduceOnly,
    a.tif,
    assertUint(a.cloid, MAX_UINT128, 'cloid'),
  ]);
}

export interface MarketableOrderArgs {
  asset: number;
  isBuy: boolean;
  limitPx: bigint; // 1e8-scaled uint64 — the aggressive slippage bound
  sz: bigint;
  reduceOnly: boolean;
  cloid: bigint;
}

/** ABI-encode `placeMarketableOrder(...)` (IOC) calldata for a user's clone. */
export function encodeMarketableOrder(a: MarketableOrderArgs): string {
  return accountInterface.encodeFunctionData('placeMarketableOrder', [
    assertUint(BigInt(a.asset), MAX_UINT32, 'asset'),
    a.isBuy,
    assertUint(a.limitPx, MAX_UINT64, 'limitPx'),
    assertUint(a.sz, MAX_UINT64, 'sz'),
    a.reduceOnly,
    assertUint(a.cloid, MAX_UINT128, 'cloid'),
  ]);
}

/** ABI-encode `cancelByCloid(asset, cloid)` calldata. */
export function encodeCancelByCloid(asset: number, cloid: string): string {
  return accountInterface.encodeFunctionData('cancelByCloid', [
    assertUint(BigInt(asset), MAX_UINT32, 'asset'),
    normalizeCloid(cloid),
  ]);
}

/** ABI-encode `cancelByOid(asset, oid)` calldata. */
export function encodeCancelByOid(asset: number, oid: bigint | number): string {
  return accountInterface.encodeFunctionData('cancelByOid', [
    assertUint(BigInt(asset), MAX_UINT32, 'asset'),
    assertUint(BigInt(oid), MAX_UINT64, 'oid'),
  ]);
}
