# Grand Bazaar

**A Turkish-first, non-custodial trading front door built on Hyperliquid.**

Grand Bazaar (*Kapalıçarşı*) brings exchange-grade trading UX to Turkish retail
traders in their own language: perpetual futures and a prediction-market bazaar
covering USD/TRY ranges, CPI, central bank rates, bond yields and major sporting
events. Execution, margin and funding run on Hyperliquid's HyperCore order book.
Each user trades through their own smart-contract account on HyperEVM, so no
server ever holds user funds or keys.

**Live preview:** https://grand-bazaar-nine.vercel.app (read-only indicative
showcase; trading is not live yet)

## What's in this repository

This repo is the open part of Grand Bazaar: the on-chain account layer and the
client-side encoder that talks to it.

| Path | What it is |
|---|---|
| [`contracts/`](contracts) | HyperEVM contracts: `HyperCoreLib` (precompile reads + CoreWriter encoding), `KapalicarsiAccount` (per-user, owner-gated trading account) and `KapalicarsiAccountFactory` (deterministic EIP-1167 clones) |
| [`contracts/contracts/hisse/`](contracts/contracts/hisse) | **Hisse markets on Base**: yes/no markets on Coinbase tokenized-stock reference prices (`HisseMarket`, `HisseMarketFactory`, `SettlementRound`), plus testnet-only `MirrorPriceFeed` and `TestUSD` |
| [`solana/`](solana) | **Kur Kalkanı on Solana**: Turkish lira / gold prediction markets on [pm-AMM](https://github.com/sparkfun-labs/pm-amm) (devnet), with a TCMB + Pyth oracle adapter that writes its evidence on-chain in the resolving transaction |
| [`sdk/`](sdk) | `@grand-bazaar/sdk`, pure TypeScript encoders for order and cancel calldata (cloids, 1e8 fixed-point scaling, time-in-force mapping) |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Design, account model, wire format and protocol caveats |
| [`docs/HISSE.md`](docs/HISSE.md) | Hisse markets: pricing, settlement rule, refunds, testnet price mirroring |

The web app and the indexer are developed in a separate repository.

## Hisse markets on Base (testnet demo)

*Hisse* is Turkish for "stock". Each market asks one question about a tokenized US stock
on Base, for example *"Will NVDA's reference price be at or above $150 at the Dec 11 US
close?"*, and settles automatically from the Coinbase tokenized-stock NAV feed (Chainlink).

- **Try it:** https://grand-bazaar-nine.vercel.app/hisse (Turkish by default, EN toggle).
  Base Sepolia only; the collateral is a worthless faucet token (`tUSD`).
- **Pricing:** parimutuel. The YES pool's share of the pot is the implied probability, and
  the winning side splits the whole pot pro rata. No fee, no admin.
- **Settlement:** the first feed round published at or after the resolve time decides the
  market. Anyone can settle by naming that round; the contract verifies it is the first one.
- **Refunds:** if that price arrives more than 4 days late, never arrives, or nobody backed
  the winning side, every stake is refunded.

Base Sepolia deployment (see [`contracts/deployments/baseSepolia.json`](contracts/deployments/baseSepolia.json)):

| Contract | Address |
|---|---|
| `HisseMarketFactory` | [`0xde548CeA37fb0E74eA65cf67EF4Eb1CC0c9D91fe`](https://sepolia.basescan.org/address/0xde548CeA37fb0E74eA65cf67EF4Eb1CC0c9D91fe) |
| `HisseMarket` (implementation) | [`0xeba37b918DE786c242e3801Ad3d3E18552e41afF`](https://sepolia.basescan.org/address/0xeba37b918DE786c242e3801Ad3d3E18552e41afF) |
| `TestUSD` (tUSD) | [`0x7f286E00Ad2e99d6FDBf19C8e3d01C1C0ff5c970`](https://sepolia.basescan.org/address/0x7f286E00Ad2e99d6FDBf19C8e3d01C1C0ff5c970) |

## Kur Kalkanı on Solana (devnet)

*Kur Kalkanı* means "lira shield". Each market asks a question Turkish savers actually have,
for example *"Will USD/TRY be at or above 60 at the 31 March 2027 TCMB fixing?"*, so a saver
holding lira can buy a cheap Yes as insurance against a slide. Built for the Solana
Perps & Prediction Markets hackathon (December 2026).

- **Try it:** https://grand-bazaar-nine.vercel.app/kur (Turkish by default, EN toggle). A wallet is
  created in your browser and funded with devnet test money; Phantom, Solflare and Backpack work too.
- **Pricing:** [pm-AMM](https://github.com/sparkfun-labs/pm-amm), the Paradigm prediction-market AMM
  on Solana, so even niche Turkish questions always have a price.
- **Settlement:** the official TCMB (central bank) indicative rate published at 15:30 Istanbul; gram
  gold also uses Pyth XAU/USD read on-chain. The resolver sends one transaction holding a Memo
  with the source data plus `resolve_market`, so anyone can check the result against the TCMB archive.
- **Details:** [`solana/README.md`](solana/README.md). Markets: [`solana/deployments/devnet.json`](solana/deployments/devnet.json).

## Quick start

Requires Node.js 20+.

```bash
npm install          # installs both workspaces
npm test             # SDK unit tests + contract tests on a local Hardhat node
```

Per package:

```bash
cd sdk && npm test                    # encoder unit tests (Jest)
cd contracts && npx hardhat test      # contract tests (Hardhat)
cd solana && npm install && npm test  # Kur Kalkanı oracle tests (node:test)
```

Check the settlement logic against the live NVDA feed on Base mainnet (read-only, needs
network access):

```bash
cd contracts
BASE_LIVE=1 npx hardhat test test/HisseMarket.live.test.ts          # bash
$env:BASE_LIVE=1; npx hardhat test test/HisseMarket.live.test.ts    # PowerShell
```

Deploy the Hisse testnet demo to Base Sepolia (fresh testnet-only key in `contracts/.env`):

```bash
cd contracts
npm run deploy:hisse     # TestUSD, price mirrors seeded from mainnet, implementation, factory
npm run markets:hisse    # open the markets listed in scripts/hisse-markets.json
npm run mirror:hisse     # copy new mainnet prices (latest + each market's settlement round)
```

Deploying to HyperEVM (switch the deployer to **big blocks** first; see
[ARCHITECTURE.md](docs/ARCHITECTURE.md)):

```bash
cd contracts
cp .env.example .env                  # add your deployer key locally, never commit it
npm run deploy:testnet                # HyperEVM testnet (chainId 998)
```

## Status

- Contracts and SDK are tested on a local node. They have **not been audited**
  and are not deployed to mainnet. The Hisse markets run on Base Sepolia only, and
  Kur Kalkanı runs on Solana devnet only (pm-AMM itself is unaudited and upgradeable).
- Precompile addresses and CoreWriter encodings follow the current Hyperliquid
  docs. Verify them against the latest spec before any mainnet use.
- The live site is a read-only preview. Trading is not available.

## Security

Please report vulnerabilities privately through GitHub: open the **Security**
tab, then click **Report a vulnerability**. Do not open public issues for them.

## License

[MIT](LICENSE)
