# Kur Kalkanı (Lira Shield): Turkish lira markets on Solana

**Prediction markets on USD/TRY, EUR/TRY and gram gold, in Turkish, on Solana devnet.**
Prices come from [pm-AMM](https://github.com/sparkfun-labs/pm-amm), an automated market maker built
for prediction markets. Every market settles on the official rate that TCMB (the Turkish central
bank) publishes at 15:30 Istanbul, and the evidence is written on-chain in the same transaction as
the result.

- **Live (devnet):** https://grand-bazaar-nine.vercel.app/kur (Turkish by default, EN toggle). A wallet
  is created in your browser and funded with test money, so you can trade in one tap; Phantom,
  Solflare and Backpack also work if switched to devnet.
- **Money:** mUSDC, a worthless devnet token from the pm-AMM faucet. Nothing here is real money.

## Why this exists

Turks keep savings in lira deposits that pay high interest, and the big fear is a sudden slide of the
lira (2018, 2021). From December 2021 the state's FX-protected deposit scheme (*Kur Korumalı
Mevduat*, KKM) paid savers the difference if the dollar rose; it stopped opening and renewing accounts
on 23 August 2025. Kur Kalkanı lets a market price that protection instead: a saver keeps earning
lira interest and buys a cheap **Yes** on *"Will USD/TRY fix at or above 60 on 31 March 2027?"*. If the
lira slides past the level, each Yes pays 1 USDC.

The page sizes this for you: enter your lira savings and a level, and it tells you how many Yes shares
cover the dollar-terms loss at that level, and what they cost today.

## How a market works

| Step | What happens |
|---|---|
| Create | `scripts/create-markets.cjs` opens each market with `initialize_market` + `deposit_liquidity` in one transaction. It closes exactly at a TCMB fixing (12:30 UTC) and opens at a log-normal model probability (`lib/model.cjs`) from the latest bulletin. |
| Trade | pm-AMM prices Yes/No on its curve `P = Φ((y − x)/L_eff)`, `L_eff = L₀√(T − t)`, so there is always a price, even for a niche Turkish question nobody makes markets in. 2% fee on the USDC leg: half to pm-AMM, half to the market creator (us). |
| Resolve | `scripts/resolve.cjs` reads the TCMB bulletin for the fixing date (and Pyth XAU/USD on-chain for gold), applies the market's public rule (`value >= strike`), and sends **one transaction**: `[Memo(evidence), resolve_market]`. |
| Claim | Each winning share redeems for 1 mUSDC (`claim_winnings`). |

### Oracle: TCMB + Pyth, evidence on-chain

pm-AMM has no oracle: the market's creator resolves it. We are that creator, so we made the rule
mechanical and the evidence public:

- **USD/TRY, EUR/TRY:** TCMB's indicative *ForexBuying* rate from the bulletin dated on the fixing
  day, `https://www.tcmb.gov.tr/kurlar/YYYYMM/DDMMYYYY.xml`. If the bulletin isn't out yet, the
  resolver waits.
- **Gram gold:** Pyth XAU/USD, read on-chain from Solana's sponsored `PriceUpdateV2` account
  (`2uPQGpm8X4ZkxMHxrAW1QuhXcse1AHEgPih6Xp9NuEWW`, no API key), first reading at or after the fixing,
  × TCMB USD/TRY ÷ 31.1034768. A reading more than 2 h after the fixing is refused (manual review).
- **Evidence:** the resolving transaction carries a Memo. A real one, from the end-to-end self-test
  against the 4 Dec 2026 bulletin
  ([tx](https://solscan.io/tx/3oEv3jiFdqrmo6PSUKVaTz9NBSvYm3X9ucck5bjWV7ZeaGrDTmw4g3PpMMKjHBsDvCgqTPZ8mBc3ADPLVrCnP1f7?cluster=devnet),
  [bulletin](https://www.tcmb.gov.tr/kurlar/202612/04122026.xml)):
  `GrandBazaar/KurKalkani v1 market=M6QjPcMe4iBdV19x9HkEeaf7P7MdioADVKkepdEDzaM rule=USDTRY>=50.8 src=TCMB:2026/229:2026-12-04 USD.ForexBuying=50.8084 => YES`.
  The page links to it, and anyone can compare it with the TCMB archive.

Pyth also publishes FX.USD/TRY, but it isn't pushed to a Solana account and its Hermes API now needs a
paid key, so the official central-bank rate is both the free and the most legitimate source for a
Turkish saver.

### Range markets

`Dolar/TL aralığı · TCMB 31.12.2026` is a pm-AMM group: three legs (`< 51,40`, `51,40–51,70`,
`≥ 51,70`). pm-AMM requires every leg to open at 1/N (Σp = 1), so each opens at 33.33% and traders move them. It resolves with
`[Memo, resolve_group, resolve_group_leg × 3]` in one transaction.

## Run it

```bash
npm install
npm test                    # oracle unit tests (TCMB parsing, Pyth decoding, rules, memo size)
npm run wallet              # create + fund the builder wallet (mUSDC from the pm-AMM faucet)
DRY_RUN=1 npm run create    # print the market plan
npm run create              # create the markets, write the registry
DRY_RUN=1 npm run resolve   # what would be resolved now
npm run resolve             # resolve closed markets (WATCH=300 to loop)
npm run selftest            # 5-min devnet market vs a real past bulletin: create, resolve, memo, claim
AMOUNT=2 npm run gas        # fund the website's gas-sponsor wallet from the builder
```

The builder wallet needs devnet SOL (about 0.05 per market): https://faucet.solana.com.

**Keys.** `.keys/builder.json` is the market authority (creates and resolves) and never leaves this
machine or CI. The website only holds `.keys/gas.json`, a separate wallet that gives new browser
wallets 0.02 devnet SOL for fees, because the pm-AMM faucet's SOL drip is empty and Solana's RPC
airdrop is closed.

## Devnet addresses

| | |
|---|---|
| pm-AMM program | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` |
| mUSDC (devnet) | `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` |
| Market authority / resolver | `FYhWqHp36HzMNfz5jmswhio3JDDuYu6Ytk8ZoDC2dyRX` |
| Markets | [`deployments/devnet.json`](deployments/devnet.json) |

## Honest limits

- Devnet demo. pm-AMM is upgradeable by its authors and unaudited; we have not audited it either.
- Resolution is still a trusted step: the program accepts whatever outcome the authority signs. The
  rule, the code and the evidence are public, but a dishonest operator could sign a wrong result.
  Next step: a small resolver program that verifies the Pyth account on-chain before CPI-ing into
  `resolve_market`, and a signed TCMB feed (e.g. a Switchboard job) for the lira legs.
- Not available to real money, and not offered as a financial product. A real-money version would
  need a legal review in Türkiye first.
