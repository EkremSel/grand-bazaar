// Shared constants + the builder (market authority) wallet for Kur Kalkanı on Solana devnet.
//
// DEVNET ONLY. The pm-AMM program id is the same on mainnet, so the devnet mUSDC mint and a
// devnet RPC are pinned here and every script refuses to run against anything else.

const fs = require('fs');
const path = require('path');
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require('@solana/web3.js');
const { AnchorProvider, Wallet } = require('@anchor-lang/core');
const { getAssociatedTokenAddressSync } = require('@solana/spl-token');
const { PmAmmClient } = require('@pm-amm/sdk');

const RPC = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const PROGRAM_ID = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const USDC_MINT = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ'); // devnet mUSDC, 6 dp
const FAUCET = 'https://pm-amm-devnet.vercel.app/api/faucet';
const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

const ROOT = path.resolve(__dirname, '..');
const KEY_FILE = process.env.BUILDER_KEYPAIR || path.join(ROOT, '.keys', 'builder.json');
/** Market registry (canonical copy here; the resolver in CI reads it). */
const REGISTRY_FILE = process.env.KUR_REGISTRY || path.join(ROOT, 'deployments', 'devnet.json');
/** In the private monorepo the /kur page imports a copy; mirrored on every write when present. */
const FRONTEND_REGISTRY = path.resolve(ROOT, '..', 'frontend', 'src', 'lib', 'kur', 'markets.devnet.json');

function assertDevnet() {
  if (!/devnet/.test(RPC)) {
    throw new Error(`refusing to run: SOLANA_RPC_URL must be a devnet endpoint (got ${RPC})`);
  }
}

/**
 * Builder keypair. Locally from .keys/builder.json; in CI from BUILDER_SECRET (the JSON array
 * of the 64-byte secret key), so the GitHub Actions resolver never writes it to disk.
 */
function loadBuilder({ create = false } = {}) {
  if (process.env.BUILDER_SECRET) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.BUILDER_SECRET)));
  }
  if (fs.existsSync(KEY_FILE)) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'))));
  }
  if (!create) throw new Error(`no builder key at ${KEY_FILE} (run: npm run wallet)`);
  const kp = Keypair.generate();
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  fs.writeFileSync(KEY_FILE, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  console.log(`created ${KEY_FILE} (devnet only, never reuse on mainnet)`);
  return kp;
}

function connection() {
  assertDevnet();
  return new Connection(RPC, 'confirmed');
}

function signingClient(conn, kp) {
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: 'confirmed' });
  return PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
}

function readOnlyClient(conn) {
  return PmAmmClient.readOnly(conn, PROGRAM_ID, USDC_MINT);
}

async function balances(conn, owner) {
  const ata = getAssociatedTokenAddressSync(USDC_MINT, owner);
  const [lamports, usdc] = await Promise.all([
    conn.getBalance(owner),
    conn
      .getTokenAccountBalance(ata)
      .then((b) => Number(b.value.uiAmount ?? 0))
      .catch(() => 0),
  ]);
  return { sol: lamports / LAMPORTS_PER_SOL, usdc };
}

/** Ask the pm-AMM devnet faucet for 1,000 mUSDC (+ a SOL drip during the hackathon). */
async function faucet(conn, owner) {
  const res = await fetch(FAUCET, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wallet: owner.toBase58() }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, status: res.status, error: body.error, retryAfter: res.headers.get('retry-after') };
  await conn.confirmTransaction(body.signature, 'confirmed');
  return { ok: true, ...body };
}

function readRegistry() {
  if (!fs.existsSync(REGISTRY_FILE)) return { cluster: 'devnet', markets: [], groups: [] };
  return JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
}

function writeRegistry(reg) {
  const json = JSON.stringify(reg, null, 2) + '\n';
  fs.mkdirSync(path.dirname(REGISTRY_FILE), { recursive: true });
  fs.writeFileSync(REGISTRY_FILE, json);
  if (!process.env.KUR_REGISTRY && fs.existsSync(path.dirname(FRONTEND_REGISTRY))) fs.writeFileSync(FRONTEND_REGISTRY, json);
}

module.exports = {
  RPC,
  PROGRAM_ID,
  USDC_MINT,
  FAUCET,
  MEMO_PROGRAM_ID,
  REGISTRY_FILE,
  assertDevnet,
  loadBuilder,
  connection,
  signingClient,
  readOnlyClient,
  balances,
  faucet,
  readRegistry,
  writeRegistry,
};
