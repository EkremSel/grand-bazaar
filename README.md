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
| [`sdk/`](sdk) | `@grand-bazaar/sdk`, pure TypeScript encoders for order and cancel calldata (cloids, 1e8 fixed-point scaling, time-in-force mapping) |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Design, account model, wire format and protocol caveats |

The web app and the indexer are developed in a separate repository.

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
  and are not deployed to mainnet.
- Precompile addresses and CoreWriter encodings follow the current Hyperliquid
  docs. Verify them against the latest spec before any mainnet use.
- The live site is a read-only preview. Trading is not available.

## Security

Please report vulnerabilities privately through GitHub: open the **Security**
tab, then click **Report a vulnerability**. Do not open public issues for them.

## License

[MIT](LICENSE)
