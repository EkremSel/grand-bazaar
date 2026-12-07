// Kur Kalkanı oracle adapter: turns public reference data into a pm-AMM resolution.
//
// Sources
//  - TCMB (Türkiye Cumhuriyet Merkez Bankası) indicative rates: the official daily bulletin,
//    published every business day at 15:30 Istanbul (12:30 UTC) as XML at
//    https://www.tcmb.gov.tr/kurlar/YYYYMM/DDMMYYYY.xml. We use ForexBuying (döviz alış).
//  - Pyth XAU/USD, read on-chain from Solana's sponsored PriceUpdateV2 account (no API key).
//    Gram altın (TRY per gram of gold) = XAU/USD × TCMB USD/TRY ÷ 31.1034768.
//
// Every resolution carries a one-line evidence string that the resolver writes into a Memo
// instruction in the SAME transaction as resolve_market, so the result and the data behind it
// can't be separated and anyone can re-check them against the public sources.

const { PublicKey } = require('@solana/web3.js');

const TCMB_BASE = 'https://www.tcmb.gov.tr/kurlar';
const TROY_OUNCE_GRAMS = 31.1034768;
const PYTH_PUSH_ORACLE = new PublicKey('pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT');
const PYTH_FEEDS = {
  XAUUSD: '765d2ba906dbc32ca17cc11f5310a89e9ee1f6420508c63861f2f8ba4ee34bb2',
};
/** A Pyth reading older than this relative to the fixing is not accepted. */
const PYTH_MAX_LAG_S = 2 * 3600;

const pad = (n) => String(n).padStart(2, '0');

/** 'YYYY-MM-DD' (an Istanbul calendar date) -> TCMB archive URL for that day's bulletin. */
function tcmbUrl(isoDate) {
  const [y, m, d] = isoDate.split('-');
  return `${TCMB_BASE}/${y}${m}/${d}${m}${y}.xml`;
}

/** Parse a TCMB bulletin. Returns { date:'YYYY-MM-DD', bulletin, rates:{USD:{forexBuying,...},...} }. */
function parseTcmbXml(xml) {
  const head = /<Tarih_Date\s+Tarih="(\d{2})\.(\d{2})\.(\d{4})"[^>]*Bulten_No="([^"]+)"/.exec(xml);
  if (!head) throw new Error('TCMB: not a rates bulletin');
  const date = `${head[3]}-${head[2]}-${head[1]}`;
  const rates = {};
  const re = /<Currency[^>]*Kod="([A-Z]{3})"[^>]*>([\s\S]*?)<\/Currency>/g;
  let m;
  while ((m = re.exec(xml))) {
    const field = (tag) => {
      const f = new RegExp(`<${tag}>([0-9.]+)</${tag}>`).exec(m[2]);
      return f ? Number(f[1]) : null;
    };
    const unit = field('Unit') ?? 1;
    const fb = field('ForexBuying');
    const fs = field('ForexSelling');
    rates[m[1]] = {
      unit,
      forexBuying: fb == null ? null : fb / unit,
      forexSelling: fs == null ? null : fs / unit,
    };
  }
  return { date, bulletin: head[4], rates };
}

/**
 * The bulletin for `isoDate`, or null if TCMB hasn't published it (yet). TCMB answers a missing
 * day with a 404 or an HTML page, so anything that doesn't parse as that day's bulletin is null.
 */
async function fetchTcmb(isoDate, { fetchImpl = fetch } = {}) {
  const url = tcmbUrl(isoDate);
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`TCMB ${res.status} for ${url}`);
  const text = await res.text();
  let parsed;
  try {
    parsed = parseTcmbXml(text);
  } catch {
    return null;
  }
  if (parsed.date !== isoDate) return null;
  return { ...parsed, url };
}

// ---------------------------------------------------------------- Pyth (on-chain, Solana)
function pythPriceAccount(feedIdHex, shard = 0) {
  const s = Buffer.alloc(2);
  s.writeUInt16LE(shard);
  return PublicKey.findProgramAddressSync([s, Buffer.from(feedIdHex, 'hex')], PYTH_PUSH_ORACLE)[0];
}

/** Decode a Pyth Solana receiver PriceUpdateV2 account. */
function decodePriceUpdateV2(data) {
  let o = 8 + 32; // discriminator + write_authority
  const level = data[o];
  o += level === 0 ? 2 : 1; // Partial { num_signatures: u8 } | Full
  const feedId = Buffer.from(data.subarray(o, o + 32)).toString('hex');
  o += 32;
  const price = data.readBigInt64LE(o);
  o += 8;
  const conf = data.readBigUInt64LE(o);
  o += 8;
  const exponent = data.readInt32LE(o);
  o += 4;
  const publishTime = Number(data.readBigInt64LE(o));
  const scale = 10 ** exponent;
  return {
    feedId,
    verified: level === 1,
    price: Number(price) * scale,
    conf: Number(conf) * scale,
    publishTime,
  };
}

async function readPyth(conn, feedKey) {
  const account = pythPriceAccount(PYTH_FEEDS[feedKey]);
  const info = await conn.getAccountInfo(account, 'confirmed');
  if (!info) throw new Error(`Pyth ${feedKey}: no price account ${account.toBase58()}`);
  return { ...decodePriceUpdateV2(info.data), account: account.toBase58() };
}

// ---------------------------------------------------------------- rule evaluation
const fmt = (v, dp) => v.toFixed(dp);

/**
 * Observe the market's underlying at its fixing. Returns null while the data isn't available
 * yet (bulletin not published, or Pyth hasn't printed since the fixing), else
 * { value, evidence } where evidence is the compact provenance string for the memo.
 */
async function observe(spec, { conn, fetchImpl, nowS = Math.floor(Date.now() / 1000) } = {}) {
  if (nowS < spec.endTs) return null;
  const bulletin = await fetchTcmb(spec.fixingDate, { fetchImpl });
  if (!bulletin) return null;
  const usd = bulletin.rates.USD?.forexBuying;
  const tcmbRef = `TCMB:${bulletin.bulletin}:${bulletin.date}`;
  if (spec.underlying === 'USDTRY') {
    if (!usd) throw new Error('TCMB bulletin has no USD rate');
    return { value: usd, evidence: `src=${tcmbRef} USD.ForexBuying=${usd}` };
  }
  if (spec.underlying === 'EURTRY') {
    const eur = bulletin.rates.EUR?.forexBuying;
    if (!eur) throw new Error('TCMB bulletin has no EUR rate');
    return { value: eur, evidence: `src=${tcmbRef} EUR.ForexBuying=${eur}` };
  }
  if (spec.underlying === 'GRAMALTIN') {
    if (!conn) throw new Error('GRAMALTIN needs a Solana connection for Pyth');
    const xau = await readPyth(conn, 'XAUUSD');
    if (xau.publishTime < spec.endTs) return null; // gold market closed / not printed since the fixing
    const lag = xau.publishTime - spec.endTs;
    if (lag > PYTH_MAX_LAG_S) {
      // Too far past the fixing to call it "the" price: needs an operator decision.
      throw new Error(`Pyth XAU/USD first seen ${lag}s after the fixing (> ${PYTH_MAX_LAG_S}s); resolve manually`);
    }
    const gram = (xau.price * usd) / TROY_OUNCE_GRAMS;
    return {
      value: gram,
      evidence:
        `src=${tcmbRef} USD.ForexBuying=${usd} + Pyth:XAU/USD=${fmt(xau.price, 3)}@${xau.publishTime}` +
        ` acct=${xau.account} gram=xau*usd/31.1034768=${fmt(gram, 2)}`,
    };
  }
  throw new Error(`unknown underlying ${spec.underlying}`);
}

/** YES iff value >= strike (the only comparator used by Kur Kalkanı markets). */
function decideBinary(spec, value) {
  if (spec.comparator !== 'gte') throw new Error(`unsupported comparator ${spec.comparator}`);
  return value >= spec.strike ? 'yes' : 'no';
}

/** Group legs are [lower, upper) ranges; lower null = -inf, upper null = +inf. */
function decideLeg(legs, value) {
  const i = legs.findIndex((l) => (l.lower == null || value >= l.lower) && (l.upper == null || value < l.upper));
  if (i < 0) throw new Error(`value ${value} matches no leg`);
  return i;
}

/** The memo line written next to resolve_market (kept well under the memo/tx size limits). */
function memoLine({ target, rule, evidence, outcome }) {
  return `GrandBazaar/KurKalkani v1 ${target} rule=${rule} ${evidence} => ${outcome}`;
}

module.exports = {
  TROY_OUNCE_GRAMS,
  PYTH_FEEDS,
  tcmbUrl,
  parseTcmbXml,
  fetchTcmb,
  pythPriceAccount,
  decodePriceUpdateV2,
  readPyth,
  observe,
  decideBinary,
  decideLeg,
  memoLine,
};
