// End-to-end self-test of the resolver on devnet, against a REAL past TCMB bulletin:
// create a 5-minute market "USDTRY >= 50.80 on the 4 Dec 2026 fixing" (actual: 50.8084 -> YES),
// buy a little YES, wait for close, run scripts/resolve.cjs on a throwaway registry, then check
// the on-chain result, the Memo evidence, and claim. Not listed on the website.
//   node scripts/selftest-resolve.cjs
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { ComputeBudgetProgram, PublicKey } = require('@solana/web3.js');
const { estimateSwapOutput, i80f48ToNumber } = require('@pm-amm/sdk/math');
const { loadBuilder, connection, signingClient, balances } = require('../lib/config.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const conn = connection();
  const kp = loadBuilder();
  const client = signingClient(conn, kp);
  const authority = kp.publicKey;
  const endTs = Math.floor(Date.now() / 1000) + 320;
  const marketId = crypto.randomInt(1, 2 ** 48 - 1);
  const market = client.marketPda(marketId);
  const name = 'SELFTEST Dolar/TL ≥ 50,80 · TCMB 04.12.2026';
  await client.sendIxs([
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    await client.ix.initializeMarket({ authority, marketId, endTs, name, initialPriceBps: 5000 }),
    await client.ix.depositLiquidity({ signer: authority, market, amount: 20_000_000 }),
  ]);
  console.log(`created ${market.toBase58()} (closes ${new Date(endTs * 1000).toISOString()})`);

  const m = await client.fetchMarket(market);
  const lEff = i80f48ToNumber(m.lZero) * Math.sqrt(endTs - Math.floor(Date.now() / 1000));
  const { output } = estimateSwapOutput(i80f48ToNumber(m.reserveYes), i80f48ToNumber(m.reserveNo), lEff, 2_000_000 * 0.98, 'yes');
  await client.send.swap(market, 'usdcToYes', 2_000_000, Math.floor(output * 0.97));
  console.log(`bought YES for 2 mUSDC (~${(output / 1e6).toFixed(3)} shares)`);

  const reg = path.join(os.tmpdir(), `kur-selftest-${marketId}.json`);
  fs.writeFileSync(
    reg,
    JSON.stringify({
      cluster: 'devnet',
      markets: [{ key: 'selftest', underlying: 'USDTRY', comparator: 'gte', strike: 50.8, rule: 'USDTRY>=50.8', fixingDate: '2026-12-04', endTs, pda: market.toBase58() }],
      groups: [],
    }),
  );
  const wait = endTs - Math.floor(Date.now() / 1000) + 5;
  console.log(`waiting ${wait}s for close…`);
  await sleep(wait * 1000);

  const out = execFileSync(process.execPath, [path.join(__dirname, 'resolve.cjs')], { env: { ...process.env, KUR_REGISTRY: reg }, encoding: 'utf8' });
  console.log(out.trim());

  const after = await client.fetchMarket(market);
  console.log(`on-chain: resolved=${after.resolved} winningSide=${after.winningSide} (1 = YES)`);
  const sigs = await conn.getSignaturesForAddress(market, { limit: 10 });
  const memo = sigs.find((s) => s.memo && s.memo.includes('GrandBazaar/KurKalkani'));
  console.log(`memo via getSignaturesForAddress: ${memo ? memo.memo : 'NOT FOUND'}`);

  const before = await balances(conn, authority);
  await client.send.claimWinnings(market);
  const after2 = await balances(conn, authority);
  console.log(`claimed: mUSDC ${before.usdc} -> ${after2.usdc}`);
  const ok = after.resolved && after.winningSide === 1 && !!memo && after2.usdc > before.usdc;
  console.log(ok ? 'SELFTEST PASS' : 'SELFTEST FAIL');
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
