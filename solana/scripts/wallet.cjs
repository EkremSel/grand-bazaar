// Create (once) and fund the builder wallet: the authority that creates and resolves markets.
//   npm run wallet            -> show balances, claim the faucet if low
//   FAUCET=0 npm run wallet   -> show balances only
const { loadBuilder, connection, balances, faucet } = require('../lib/config.cjs');

(async () => {
  const conn = connection();
  const kp = loadBuilder({ create: true });
  console.log(`builder ${kp.publicKey.toBase58()}`);
  let b = await balances(conn, kp.publicKey);
  console.log(`before  ${b.sol.toFixed(4)} SOL · ${b.usdc} mUSDC`);
  if (process.env.FAUCET !== '0') {
    const r = await faucet(conn, kp.publicKey);
    console.log(r.ok ? `faucet  +${r.amount} mUSDC, +${r.sol ?? 0} SOL (${r.signature})` : `faucet  refused ${r.status}: ${r.error} (retry-after ${r.retryAfter}s)`);
    b = await balances(conn, kp.publicKey);
    console.log(`after   ${b.sol.toFixed(4)} SOL · ${b.usdc} mUSDC`);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
