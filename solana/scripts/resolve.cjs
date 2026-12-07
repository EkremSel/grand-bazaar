// Kur Kalkanı resolver: settles every closed, unresolved market from TCMB (+ Pyth for gold).
//
// For each market whose TCMB fixing has passed, it reads the official bulletin (and Pyth XAU/USD
// on-chain for gram altın), decides the outcome, and sends ONE transaction holding
//   [ Memo("GrandBazaar/KurKalkani v1 market=… rule=… src=TCMB:… => YES|NO"), resolve_market ]
// so the evidence is part of the same atomic, signed record as the result. Range groups get
// [ Memo, resolve_group, resolve_group_leg × N ] the same way.
//
// pm-AMM itself has no oracle (the market authority resolves). This script IS that authority,
// so its rule is mechanical and public: it never takes a manual outcome.
//
//   DRY_RUN=1 npm run resolve  -> print what would be resolved
//   npm run resolve            -> send
//   WATCH=300 npm run resolve  -> loop every 300 s

const { ComputeBudgetProgram, PublicKey, TransactionInstruction } = require('@solana/web3.js');
const { observe, decideBinary, decideLeg, memoLine } = require('../lib/oracle.cjs');
const { MEMO_PROGRAM_ID, loadBuilder, connection, signingClient, readRegistry } = require('../lib/config.cjs');

const DRY = process.env.DRY_RUN === '1';
const WATCH = Number(process.env.WATCH || 0);
const memoIx = (text) => new TransactionInstruction({ programId: MEMO_PROGRAM_ID, keys: [], data: Buffer.from(text, 'utf8') });
const cu = (units) => ComputeBudgetProgram.setComputeUnitLimit({ units });
const stamp = () => new Date().toISOString().slice(0, 19) + 'Z';

async function pass(conn, client, authority) {
  const reg = readRegistry();
  const now = Math.floor(Date.now() / 1000);
  let acted = 0;

  for (const spec of reg.markets) {
    if (now < spec.endTs) continue;
    const pda = new PublicKey(spec.pda);
    const m = await client.fetchMarket(pda);
    if (!m) {
      console.log(`${stamp()} ${spec.key}: market account missing`);
      continue;
    }
    if (m.resolved) continue;
    let obs;
    try {
      obs = await observe(spec, { conn, nowS: now });
    } catch (e) {
      console.log(`${stamp()} ${spec.key}: cannot observe: ${e.message}`);
      continue;
    }
    if (!obs) {
      console.log(`${stamp()} ${spec.key}: waiting for data (fixing ${spec.fixingDate})`);
      continue;
    }
    const side = decideBinary(spec, obs.value);
    const memo = memoLine({ target: `market=${spec.pda}`, rule: spec.rule, evidence: obs.evidence, outcome: side.toUpperCase() });
    console.log(`${stamp()} ${spec.key}: value ${obs.value} -> ${side.toUpperCase()}`);
    console.log(`      memo (${Buffer.byteLength(memo)} B): ${memo}`);
    if (DRY) continue;
    const sig = await client.sendIxs([cu(200_000), memoIx(memo), await client.ix.resolveMarket({ signer: authority, market: pda, side })]);
    console.log(`      resolved · ${sig}`);
    acted++;
  }

  for (const g of reg.groups ?? []) {
    if (now < g.endTs) continue;
    const group = new PublicKey(g.pda);
    const acc = await client.fetchGroup(group);
    if (!acc || acc.resolved) continue;
    let obs;
    try {
      obs = await observe(g, { conn, nowS: now });
    } catch (e) {
      console.log(`${stamp()} ${g.key}: cannot observe: ${e.message}`);
      continue;
    }
    if (!obs) {
      console.log(`${stamp()} ${g.key}: waiting for data (fixing ${g.fixingDate})`);
      continue;
    }
    const leg = decideLeg(g.legs, obs.value);
    const memo = memoLine({ target: `group=${g.pda}`, rule: `${g.underlying} in legs`, evidence: obs.evidence, outcome: `LEG${leg}(${g.legs[leg].name})` });
    console.log(`${stamp()} ${g.key}: value ${obs.value} -> leg ${leg} ${g.legs[leg].name}`);
    console.log(`      memo (${Buffer.byteLength(memo)} B): ${memo}`);
    if (DRY) continue;
    const legIxs = [];
    for (let i = 0; i < g.legs.length; i++) {
      legIxs.push(await client.ix.resolveGroupLeg({ group, market: new PublicKey(g.legs[i].pda), legIndex: i }));
    }
    const sig = await client.sendIxs([
      cu(1_400_000),
      memoIx(memo),
      await client.ix.resolveGroup({ authority, group, winningLeg: leg }),
      ...legIxs,
    ]);
    console.log(`      resolved · ${sig}`);
    acted++;
  }
  return acted;
}

(async () => {
  const conn = connection();
  const kp = loadBuilder();
  const client = signingClient(conn, kp);
  do {
    try {
      const n = await pass(conn, client, kp.publicKey);
      if (WATCH) console.log(`${stamp()} pass done (${n} resolved); next in ${WATCH}s`);
    } catch (e) {
      console.error(`${stamp()} pass failed:`, e.message ?? e);
      if (!WATCH) process.exit(1);
    }
    if (WATCH) await new Promise((r) => setTimeout(r, WATCH * 1000));
  } while (WATCH);
})();
