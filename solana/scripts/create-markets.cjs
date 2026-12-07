// Create the Kur Kalkanı markets on Solana devnet from markets.config.cjs and record them in the
// registry the /kur page reads. Idempotent: anything already in the registry is skipped, and the
// registry is written after every market so a failed run resumes where it stopped.
//
//   DRY_RUN=1 npm run create   -> print the plan (names, close times, opening odds)
//   npm run create             -> send
//
// Uses the raw ix builders instead of send.createMarket / flows.createGroup so that every market
// closes exactly at its TCMB fixing (they take a duration from "now") and group legs open at the
// model's probabilities (flows.createGroup seeds every leg equally).

const crypto = require('crypto');
const { ComputeBudgetProgram } = require('@solana/web3.js');
const cfg = require('../markets.config.cjs');
const { openingBps, legBps, fixingTs, marketName, groupName, legName, rule } = require('../lib/model.cjs');
const {
  PROGRAM_ID,
  USDC_MINT,
  loadBuilder,
  connection,
  signingClient,
  balances,
  readRegistry,
  writeRegistry,
  REGISTRY_FILE,
} = require('../lib/config.cjs');

const DRY = process.env.DRY_RUN === '1';
const usdcRaw = (human) => Math.round(human * 1e6);
const newId = () => crypto.randomInt(1, 2 ** 48 - 1);
const cu = (units) => ComputeBudgetProgram.setComputeUnitLimit({ units });
const iso = (ts) => new Date(ts * 1000).toISOString().replace('.000Z', 'Z');

(async () => {
  const conn = connection();
  const kp = loadBuilder();
  const client = signingClient(conn, kp);
  const authority = kp.publicKey;
  const reg = readRegistry();
  Object.assign(reg, {
    cluster: 'devnet',
    programId: PROGRAM_ID.toBase58(),
    usdcMint: USDC_MINT.toBase58(),
    authority: authority.toBase58(),
  });
  reg.markets ??= [];
  reg.groups ??= [];

  const now = Math.floor(Date.now() / 1000);
  const todo = cfg.MARKETS.filter((s) => !reg.markets.some((m) => m.key === s.key));
  const missingLegs = (g) => g.legs.length - (reg.groups.find((x) => x.key === g.key)?.legs.length ?? 0);
  const need = todo.reduce((a, s) => a + s.liquidity, 0) + cfg.GROUPS.reduce((a, g) => a + g.liquidityPerLeg * missingLegs(g), 0);
  const bal = await balances(conn, authority);
  console.log(`builder ${authority.toBase58()} · ${bal.sol.toFixed(4)} SOL · ${bal.usdc} mUSDC · need ${need} mUSDC`);

  for (const s of todo) {
    const endTs = fixingTs(s.fixingDate);
    const bps = openingBps(s, cfg);
    const name = marketName(s);
    console.log(`${DRY ? 'plan' : 'make'}  ${name.padEnd(40)} close ${iso(endTs)} open ${(bps / 100).toFixed(1)}% liq ${s.liquidity}`);
    if (endTs - now < 300) {
      console.log('      skipped: closes in < 300 s (on-chain minimum)');
      continue;
    }
    if (DRY) continue;
    const marketId = newId();
    const market = client.marketPda(marketId);
    const sig = await client.sendIxs([
      cu(1_400_000), // initialize_market also creates Metaplex metadata for both mints
      await client.ix.initializeMarket({ authority, marketId, endTs, name, initialPriceBps: bps }),
      await client.ix.depositLiquidity({ signer: authority, market, amount: usdcRaw(s.liquidity) }),
    ]);
    reg.markets.push({
      key: s.key,
      kind: s.kind,
      underlying: s.underlying,
      comparator: 'gte',
      strike: s.strike,
      rule: rule(s),
      fixingDate: s.fixingDate,
      endTs,
      name,
      openingBps: bps,
      liquidity: s.liquidity,
      marketId,
      pda: market.toBase58(),
      createdSig: sig,
    });
    writeRegistry(reg);
    console.log(`      ${market.toBase58()} · ${sig}`);
  }

  // Groups: created once, then legs are added until complete (resumable). pm-AMM requires every
  // leg to open at 10,000/N bps (Σp = 1 at seed), so legs open equal and traders move them; the
  // model's view is printed for reference only.
  const incomplete = cfg.GROUPS.filter((g) => {
    const e = reg.groups.find((x) => x.key === g.key);
    return !e || e.legs.length < g.legs.length;
  });
  for (const g of incomplete) {
    const endTs = fixingTs(g.fixingDate);
    const seed = Math.floor(10_000 / g.legs.length);
    const model = legBps(g, cfg);
    const name = groupName(g);
    const legNames = g.legs.map((l) => legName(g, l));
    console.log(`${DRY ? 'plan' : 'make'}  ${name} close ${iso(endTs)} legs open ${(seed / 100).toFixed(2)}% each (model: ${legNames.map((n, i) => `${n}=${(model[i] / 100).toFixed(1)}%`).join(' | ')})`);
    if (DRY) continue;
    let entry = reg.groups.find((x) => x.key === g.key);
    if (!entry) {
      const groupId = newId();
      const gsig = await client.sendIxs([
        cu(400_000),
        await client.ix.initializeGroupMarket({ authority, groupId, endTs, name, legCount: g.legs.length }),
      ]);
      entry = {
        key: g.key,
        kind: g.kind,
        underlying: g.underlying,
        fixingDate: g.fixingDate,
        endTs,
        name,
        liquidityPerLeg: g.liquidityPerLeg,
        groupId,
        pda: client.groupPda(groupId).toBase58(),
        createdSig: gsig,
        legs: [],
      };
      reg.groups.push(entry);
      writeRegistry(reg);
    }
    const group = client.groupPda(entry.groupId);
    const bps = g.legs.map(() => seed);
    for (let i = entry.legs.length; i < g.legs.length; i++) {
      const marketId = newId();
      const market = client.marketPda(marketId);
      const sig = await client.sendIxs([
        cu(1_400_000),
        await client.ix.initializeMarket({ authority, marketId, endTs, name: legNames[i], initialPriceBps: bps[i] }),
        await client.ix.depositLiquidity({ signer: authority, market, amount: usdcRaw(g.liquidityPerLeg) }),
        await client.ix.attachLegToGroup({ authority, group, market, legIndex: i }),
      ]);
      entry.legs.push({ ...g.legs[i], name: legNames[i], openingBps: bps[i], marketId, pda: market.toBase58(), createdSig: sig });
      writeRegistry(reg);
      console.log(`      leg ${i} ${legNames[i]} ${market.toBase58()} · ${sig}`);
    }
  }
  if (!DRY) console.log(`registry -> ${REGISTRY_FILE}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
