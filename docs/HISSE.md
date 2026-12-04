# Hisse markets

Yes/no prediction markets on tokenized US stocks on Base, settled from the Coinbase
tokenized-stock reference feeds. *Hisse* is Turkish for "stock".

## Price source

Coinbase publishes a Chainlink NAV/reference feed for each of its tokenized stocks on
Base mainnet (`description()` reads e.g. `"Coinbase NVDA"`, 8 decimals). The list of feeds
comes from the public Tokenized Stocks API (`GET https://api.coinbase.com/v1/tokenized-stocks/nav-feeds`);
[`scripts/hisse-sources.ts`](../contracts/scripts/hisse-sources.ts) pins the seven used here.

The value is per token, which for most stocks is one share (the API's `multiplier` field is
~1). Feeds update on price deviation or heartbeat and keep their last value outside market
hours, so a market's outcome depends on **which round** is used, not only on the time.

## Contracts

| Contract | Role |
|---|---|
| `HisseMarket` | One market. Collateral, feed, strike (feed units), stake close time and resolve time are fixed at creation. Parimutuel YES/NO pools. |
| `HisseMarketFactory` | Creates markets as EIP-1167 clones. Anyone can create one, but only on feeds the owner has approved. The owner has no power over existing markets. |
| `SettlementRound` | Library that proves a round is the first one published at or after a target time. |
| `testnet/MirrorPriceFeed` | Testnet only. Copies mainnet rounds with their original timestamps; its owner decides the price, so it must never be used on mainnet. |
| `testnet/TestUSD` | Testnet only. Worthless 6-decimal token with a 1,000-per-hour faucet. |

## Lifecycle

1. **Open.** `stake(yes, amount)` until `closeTime`. The implied probability of YES is
   `yesPool / (yesPool + noPool)` (`probabilityYesBps()`), and `quotePayout(yes, amount)`
   shows what a new stake would pay if that side won.
2. **Settle.** After `resolveTime`, anyone calls `settle(roundId)`. The contract checks that
   `roundId` is the first round with `updatedAt >= resolveTime` (and that the round before it
   is earlier). YES wins if that round's price is `>= strike`. Equality counts as YES.
3. **Refund paths.** The market becomes *Invalid* and every stake is refunded when:
   - the first round after `resolveTime` was published more than `SETTLE_WINDOW` (4 days) later;
   - `SETTLE_WINDOW` has passed and no round at or after `resolveTime` exists (`invalidateNoData()`);
   - nobody staked on the winning side.
4. **Claim.** `claim()` pays `stake × pot / winningPool` to winners, refunds stakes if Invalid,
   and pays 0 to the losing side.

Every outcome is a pure function of the feed's round history, so it can't depend on who
settles or when. There is no fee and no admin function on a market.

Known limitation: at a feed phase boundary (a new aggregator behind the proxy, round id
`(phase << 64) | 1`), `SettlementRound` does not inspect the previous phase.

## Testnet mirroring

The NAV feeds exist on Base mainnet only, so the Base Sepolia demo reads `MirrorPriceFeed`
copies. [`scripts/mirror-prices.ts`](../contracts/scripts/mirror-prices.ts) copies, for each
feed, the latest mainnet round plus the first round at or after each open market's resolve
time, with original timestamps. Rounds in between are skipped to save gas, which keeps
settlement identical to mainnet: the mirror's first round at/after `T` is the source's first
round at/after `T`.

## Tests

- [`test/HisseMarket.test.ts`](../contracts/test/HisseMarket.test.ts): creation rules,
  staking and quotes, YES/NO settlement and payouts, the first-round check, late, missing
  and one-sided refunds, and the testnet helpers.
- [`test/HisseMarket.live.test.ts`](../contracts/test/HisseMarket.live.test.ts) (opt-in,
  `BASE_LIVE=1`): runs the compiled `SettlementRound` against the live NVDA feed on Base
  mainnet through a read-only `eth_call` code override. Nothing is deployed.
