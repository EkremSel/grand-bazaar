# Architecture

Grand Bazaar is a front door, not a venue. Matching, margin, funding and
liquidation run on **Hyperliquid's HyperCore** order book. Grand Bazaar adds a
Turkish-first trading experience on top, plus a per-user, non-custodial account
layer on **HyperEVM**.

This repository holds the on-chain account layer and the client-side encoder. The
web app and indexer are maintained separately.

```
 User wallet (EOA)
      │  signs + sends calldata built by @grand-bazaar/sdk
      ▼
 KapalicarsiAccount (EIP-1167 clone, owner = user)        ← HyperEVM
      │  reads: HyperCore precompiles (mark/oracle px, position, asset info)
      │  writes: CoreWriter.sendRawAction(...)
      ▼
 HyperCore (Hyperliquid native order book, risk engine, funding)
```

## Why one account contract per user

CoreWriter actions act on the HyperCore account of `msg.sender`, meaning the
**calling contract**, not the EOA behind it. A single shared router would trade
from one pooled HyperCore account. To keep each user's funds and positions
separate and self-custodied, every user gets their own account contract:

- `KapalicarsiAccountFactory.createAccount(owner)` deploys an EIP-1167 minimal
  proxy of the `KapalicarsiAccount` implementation with CREATE2.
- The salt is `bytes32(uint256(uint160(owner)))`, so the address is
  deterministic. `predictAccount(owner)` returns it before deployment, which lets
  a user fund it in advance.
- The owner is the only caller allowed to place or cancel orders (`onlyOwner`).
  No server key can move user funds.

## Contracts

| Contract | Role |
|---|---|
| `hypercore/HyperCoreLib.sol` | Bindings for the HyperCore read precompiles (`0x…0800`–`0x…080C`: position, mark px, oracle px, perp asset info, …) and CoreWriter (`0x3333…3333`) action encoding: limit order `0x000001`, cancel by oid `0x00000A`, cancel by cloid `0x00000B`. |
| `KapalicarsiAccount.sol` | Per-user account. Owner-gated `placeLimitOrder`, `placeMarketableOrder` (IOC), `cancelByOid` and `cancelByCloid`, plus price and position views. Emits `OrderPlaced` and `OrderCancelled` for off-chain indexing. |
| `KapalicarsiAccountFactory.sol` | Deploys one deterministic clone per owner. |
| `test/HyperCoreHarness.sol` | Test-only harness that exposes the pure encoders. |

### CoreWriter action format

```
[version: 1 byte = 0x01][actionId: 3 bytes, big-endian][abi.encode(args...)]
```

Prices and sizes are `uint64` fixed point at 1e8. Time-in-force codes:
`1 = ALO` (post-only), `2 = GTC`, `3 = IOC`. A `cloid` of `0` means "no client
order id". The SDK always sends a non-zero cloid so fills can be correlated.

### Things to design around

- **Order actions are delayed.** CoreWriter order and vault actions are
  intentionally delayed a few seconds on-chain to remove a latency edge. Treat
  placement as an intent, not a fill, and read fills from HyperCore.
  Latency-sensitive flow should sign against the Hyperliquid exchange API
  directly.
- **Big blocks are needed to deploy.** HyperEVM small blocks cap at 3M gas.
  Before deploying, switch the deployer to big blocks by sending the L1 action
  `{"type":"evmUserModify","usingBigBlocks":true}`.
- **Pin the spec before mainnet.** Precompile addresses, argument widths and the
  CoreWriter encoding are protocol-level and can change. Verify them against the
  current Hyperliquid docs and the official `L1Read.sol`. Hyperliquid also limits
  prices to 5 significant figures. The SDK rounds prices to `6 - szDecimals`
  decimals but does not enforce the 5-significant-figure cap yet.

## SDK (`sdk/`)

`core-writer.encoder.ts` is a pure TypeScript module whose only dependency is
`ethers`. It builds the calldata a user's wallet sends to their account contract:

- `generateCloid()`, `normalizeCloid()`, `canonicalCloid()`: 128-bit client order ids
- `scaleToWire(value, maxDecimals, label)`: converts a human-readable number to
  uint64 at 1e8 using string arithmetic, so there is no floating-point drift
- `resolveTif({ type, postOnly, timeInForce })`: maps an order's intent to ALO, GTC or IOC
- `encodeLimitOrder`, `encodeMarketableOrder`, `encodeCancelByCloid`, `encodeCancelByOid`

Its unit tests check every encoder against an independent selector + `AbiCoder`
encoding. They also pin the same test vector as the contract suite (px 65000,
sz 1.0 → `6_500_000_000_000n`).
