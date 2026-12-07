// Print every Kur Kalkanı market: price, state, close time, and on-chain activity (trades, unique
// traders, mUSDC volume) counted from the program's own transactions. The builder's own
// transactions (creation, resolution) are excluded from the trader counts.
//   npm run status            -> prices + state
//   ACTIVITY=1 npm run status -> also scan transactions (slower)
const { PublicKey } = require('@solana/web3.js');
const { i80f48ToNumber, priceFromReserves } = require('@pm-amm/sdk/math');
const { connection, readOnlyClient, readRegistry, USDC_MINT } = require('../lib/config.cjs');

const ACTIVITY = process.env.ACTIVITY === '1';

async function activity(conn, pda, authority) {
  const sigs = await conn.getSignaturesForAddress(new PublicKey(pda), { limit: 1000 });
  const traders = new Set();
  let trades = 0;
  let volume = 0;
  for (const s of sigs) {
    if (s.err) continue;
    const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
    if (!tx) continue;
    const signer = tx.transaction.message.accountKeys.find((k) => k.signer)?.pubkey.toBase58();
    if (!signer || signer === authority) continue;
    const pre = tx.meta?.preTokenBalances ?? [];
    const post = tx.meta?.postTokenBalances ?? [];
    const usdc = (arr) => arr.filter((b) => b.mint === USDC_MINT.toBase58() && b.owner === signer).reduce((a, b) => a + Number(b.uiTokenAmount.uiAmount ?? 0), 0);
    const delta = Math.abs(usdc(post) - usdc(pre));
    if (delta > 0) {
      trades++;
      volume += delta;
      traders.add(signer);
    }
  }
  return { trades, traders, volume };
}

(async () => {
  const conn = connection();
  const client = readOnlyClient(conn);
  const reg = readRegistry();
  const now = Math.floor(Date.now() / 1000);
  const all = [...reg.markets.map((m) => ({ ...m, label: m.name })), ...(reg.groups ?? []).flatMap((g) => g.legs.map((l) => ({ ...l, endTs: g.endTs, label: `${g.name} [${l.name}]` })))];
  const everyone = new Set();
  let totalTrades = 0;
  let totalVolume = 0;
  for (const m of all) {
    const a = await client.fetchMarket(new PublicKey(m.pda));
    if (!a) {
      console.log(`${m.label}: missing`);
      continue;
    }
    // price as the program reads it: reserves are as of last_accrual_ts, so use L_eff then
    const lEff = i80f48ToNumber(a.lZero) * Math.sqrt(Math.max(m.endTs - a.lastAccrualTs.toNumber(), 1));
    const p = a.resolved ? (a.winningSide === 1 ? 1 : 0) : priceFromReserves(i80f48ToNumber(a.reserveYes), i80f48ToNumber(a.reserveNo), lEff);
    const state = a.resolved ? `RESOLVED ${a.winningSide === 1 ? 'YES' : 'NO'}` : now < m.endTs ? 'open' : 'closed';
    let extra = '';
    if (ACTIVITY) {
      const act = await activity(conn, m.pda, reg.authority);
      act.traders.forEach((t) => everyone.add(t));
      totalTrades += act.trades;
      totalVolume += act.volume;
      extra = ` · ${act.trades} trades, ${act.traders.size} traders, ${act.volume.toFixed(2)} mUSDC`;
    }
    console.log(`${m.label.padEnd(48)} ${(p * 100).toFixed(1).padStart(5)}% ${state.padEnd(13)} ${new Date(m.endTs * 1000).toISOString().slice(0, 16)}Z${extra}`);
  }
  if (ACTIVITY) console.log(`\nTOTAL ${totalTrades} trades · ${everyone.size} unique traders · ${totalVolume.toFixed(2)} mUSDC volume`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
