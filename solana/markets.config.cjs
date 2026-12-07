// Kur Kalkanı market list (Solana devnet). Every market closes at a TCMB fixing: the business-day
// bulletin published at 15:30 Istanbul = 12:30 UTC. Strikes were set on 2026-12-06 from the
// 4 Dec 2026 bulletin (USD/TRY 50.8084, EUR/TRY 54.8849) and Pyth XAU/USD 3795 (4 Dec close):
// USD/TRY has been crawling ~+0.029 TL per calendar day, weekends included (~20%/yr), so the short-dated strikes sit
// on that path and open near 50/50.
//
// `openingBps` overrides the model's opening probability where we want a clean coin flip.

/** Spot references used for the opening-probability model (see lib/model.cjs). */
const SPOT = { USDTRY: 50.8084, EURTRY: 54.8849, GRAMALTIN: (3795.08 * 50.8084) / 31.1034768 };
const SPOT_DATE = '2026-12-04T12:30:00Z';

const MODEL = {
  // annualized drift / vol of the log price. USD/TRY: 6-month realized crawl ~20%/yr; vol is
  // small for days (managed crawl) but fat for months (devaluation risk), hence two regimes.
  USDTRY: { drift: 0.2, volShort: 0.03, volLong: 0.15 },
  EURTRY: { drift: 0.1, volShort: 0.08, volLong: 0.15 },
  GRAMALTIN: { drift: 0.2, volShort: 0.17, volLong: 0.2 },
};

const MARKETS = [
  // ---- demo: resolve before the hackathon deadline (8 Dec 21:00 UTC) ----
  { key: 'usdtry-gte-50.90-20261207', underlying: 'USDTRY', strike: 50.9, fixingDate: '2026-12-07', kind: 'daily', liquidity: 60, openingBps: 5000 },
  { key: 'usdtry-gte-50.92-20261208', underlying: 'USDTRY', strike: 50.92, fixingDate: '2026-12-08', kind: 'daily', liquidity: 60, openingBps: 5000 },
  // ---- weekly: Friday 11 Dec ----
  { key: 'usdtry-gte-51.00-20261211', underlying: 'USDTRY', strike: 51.0, fixingDate: '2026-12-11', kind: 'weekly', liquidity: 80 },
  { key: 'eurtry-gte-55.00-20261211', underlying: 'EURTRY', strike: 55.0, fixingDate: '2026-12-11', kind: 'weekly', liquidity: 80 },
  { key: 'gram-gte-6250-20261211', underlying: 'GRAMALTIN', strike: 6250, fixingDate: '2026-12-11', kind: 'weekly', liquidity: 80 },
  // ---- year end ----
  { key: 'usdtry-gte-51.50-20261231', underlying: 'USDTRY', strike: 51.5, fixingDate: '2026-12-31', kind: 'yearEnd', liquidity: 80 },
  { key: 'gram-gte-6500-20261231', underlying: 'GRAMALTIN', strike: 6500, fixingDate: '2026-12-31', kind: 'yearEnd', liquidity: 80 },
  // ---- kur kalkanı: devaluation insurance ----
  { key: 'usdtry-gte-55.00-20270331', underlying: 'USDTRY', strike: 55, fixingDate: '2027-03-31', kind: 'shield', liquidity: 80 },
  { key: 'usdtry-gte-60.00-20270331', underlying: 'USDTRY', strike: 60, fixingDate: '2027-03-31', kind: 'shield', liquidity: 80 },
];

const GROUPS = [
  {
    key: 'usdtry-range-20261231',
    underlying: 'USDTRY',
    fixingDate: '2026-12-31',
    kind: 'yearEnd',
    liquidityPerLeg: 50,
    legs: [
      { lower: null, upper: 51.4 },
      { lower: 51.4, upper: 51.7 },
      { lower: 51.7, upper: null },
    ],
  },
];

module.exports = { SPOT, SPOT_DATE, MODEL, MARKETS, GROUPS };
