// The /kur gas sponsor key: a separate devnet wallet the website uses to give new burner wallets a
// little SOL. It is deliberately NOT the builder (market authority) key, so the website never
// holds a key that can resolve markets.
//
//   npm run gas                -> create .keys/gas.json if missing, show balances
//   AMOUNT=2 npm run gas       -> also move 2 SOL from the builder to the gas key
//
// To give it to Vercel without printing it:
//   node -e "process.stdout.write(require('fs').readFileSync('.keys/gas.json','utf8'))" | vercel env add KUR_GAS_SECRET production
const fs = require('fs');
const path = require('path');
const { Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction, sendAndConfirmTransaction } = require('@solana/web3.js');
const { connection, loadBuilder } = require('../lib/config.cjs');

const GAS_FILE = path.resolve(__dirname, '..', '.keys', 'gas.json');

function loadGas() {
  if (fs.existsSync(GAS_FILE)) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(GAS_FILE, 'utf8'))));
  const kp = Keypair.generate();
  fs.mkdirSync(path.dirname(GAS_FILE), { recursive: true });
  fs.writeFileSync(GAS_FILE, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  console.log(`created ${GAS_FILE}`);
  return kp;
}

(async () => {
  const conn = connection();
  const gas = loadGas();
  const builder = loadBuilder();
  const amount = Number(process.env.AMOUNT || 0);
  if (amount > 0) {
    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: builder.publicKey, toPubkey: gas.publicKey, lamports: Math.round(amount * LAMPORTS_PER_SOL) }),
    );
    console.log(`moved ${amount} SOL builder -> gas · ${await sendAndConfirmTransaction(conn, tx, [builder])}`);
  }
  for (const [n, k] of [['builder', builder], ['gas', gas]]) {
    console.log(`${n.padEnd(8)} ${k.publicKey.toBase58()} ${((await conn.getBalance(k.publicKey)) / LAMPORTS_PER_SOL).toFixed(4)} SOL`);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
