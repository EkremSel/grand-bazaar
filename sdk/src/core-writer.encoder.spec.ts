import { AbiCoder, id } from 'ethers';
import {
  canonicalCloid,
  encodeCancelByCloid,
  encodeLimitOrder,
  generateCloid,
  isBuyForSide,
  normalizeCloid,
  resolveTif,
  scaleToWire,
  TIF,
} from './core-writer.encoder';

const abi = AbiCoder.defaultAbiCoder();

describe('CoreWriter encoder', () => {
  describe('scaleToWire (human -> uint64 1e8)', () => {
    it('matches the contract test vector (px 65000, sz 1.0)', () => {
      // szDecimals=5 => price decimals = 6-5 = 1; 65000 * 1e8.
      expect(scaleToWire(65000, 1, 'px')).toBe(6_500_000_000_000n);
      expect(scaleToWire(1.0, 5, 'sz')).toBe(100_000_000n);
    });

    it('rounds to the asset precision before scaling', () => {
      expect(scaleToWire(0.123456789, 3, 'sz')).toBe(12_300_000n);
    });

    it('rejects non-positive and overflowing values', () => {
      expect(() => scaleToWire(0, 2, 'x')).toThrow();
      expect(() => scaleToWire(-1, 2, 'x')).toThrow();
      expect(() => scaleToWire(2e12, 8, 'x')).toThrow(); // *1e8 exceeds uint64
    });
  });

  describe('encodeLimitOrder', () => {
    it('equals an independent selector + AbiCoder encoding', () => {
      const args = {
        asset: 3,
        isBuy: true,
        limitPx: 6_500_000_000_000n,
        sz: 100_000_000n,
        reduceOnly: false,
        tif: TIF.GTC,
        cloid: 0n,
      };
      const selector = id(
        'placeLimitOrder(uint32,bool,uint64,uint64,bool,uint8,uint128)',
      ).slice(0, 10);
      const encodedArgs = abi.encode(
        ['uint32', 'bool', 'uint64', 'uint64', 'bool', 'uint8', 'uint128'],
        [args.asset, args.isBuy, args.limitPx, args.sz, args.reduceOnly, args.tif, args.cloid],
      );
      expect(encodeLimitOrder(args)).toBe(selector + encodedArgs.slice(2));
    });

    it('rejects out-of-range args', () => {
      const base = {
        asset: 0,
        isBuy: true,
        limitPx: 1n,
        sz: 1n,
        reduceOnly: false,
        tif: TIF.GTC,
        cloid: 0n,
      };
      expect(() => encodeLimitOrder({ ...base, limitPx: 2n ** 64n })).toThrow();
      expect(() => encodeLimitOrder({ ...base, asset: 2 ** 32 })).toThrow();
    });
  });

  describe('encodeCancelByCloid', () => {
    it('equals an independent selector + AbiCoder encoding', () => {
      const asset = 7;
      const cloid = generateCloid();
      const selector = id('cancelByCloid(uint32,uint128)').slice(0, 10);
      const encodedArgs = abi.encode(['uint32', 'uint128'], [asset, normalizeCloid(cloid)]);
      expect(encodeCancelByCloid(asset, cloid)).toBe(selector + encodedArgs.slice(2));
    });
  });

  describe('cloid', () => {
    it('generates a non-zero 0x + 32-hex lowercase id', () => {
      const c = generateCloid();
      expect(c).toMatch(/^0x[0-9a-f]{32}$/);
      expect(normalizeCloid(c)).not.toBe(0n);
    });

    it('canonicalizes (round-trips and left-pads)', () => {
      const c = generateCloid();
      expect(canonicalCloid(c)).toBe(c);
      expect(canonicalCloid('0x1')).toBe('0x00000000000000000000000000000001');
    });

    it('rejects out-of-range cloids', () => {
      expect(() => normalizeCloid('0x' + 'f'.repeat(33))).toThrow(); // > uint128
      expect(() => normalizeCloid('not-hex')).toThrow();
    });
  });

  describe('resolveTif / isBuyForSide', () => {
    it('maps order intent to a TIF code', () => {
      expect(resolveTif({ type: 'market' })).toBe(TIF.IOC);
      expect(resolveTif({ postOnly: true })).toBe(TIF.ALO);
      expect(resolveTif({ timeInForce: 'IOC' })).toBe(TIF.IOC);
      expect(resolveTif({ timeInForce: 'FOK' })).toBe(TIF.IOC);
      expect(resolveTif({})).toBe(TIF.GTC);
    });

    it('maps side to isBuy', () => {
      expect(isBuyForSide('long')).toBe(true);
      expect(isBuyForSide('short')).toBe(false);
    });
  });
});
