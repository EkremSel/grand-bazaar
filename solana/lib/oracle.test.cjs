// node --test lib/   (no network: TCMB is served from a fixture, Pyth from a hand-built account)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  tcmbUrl,
  parseTcmbXml,
  fetchTcmb,
  decodePriceUpdateV2,
  observe,
  decideBinary,
  decideLeg,
  memoLine,
  pythPriceAccount,
  PYTH_FEEDS,
} = require('./oracle.cjs');

const XML = fs.readFileSync(path.join(__dirname, 'fixtures', 'tcmb-04122026.xml'), 'utf8');
const fakeFetch = (bodyByUrl) => async (url) => {
  const body = bodyByUrl[url];
  return body == null
    ? { ok: false, status: 404, text: async () => '' }
    : { ok: true, status: 200, text: async () => body };
};

test('tcmbUrl uses the YYYYMM/DDMMYYYY archive layout', () => {
  assert.equal(tcmbUrl('2026-12-04'), 'https://www.tcmb.gov.tr/kurlar/202612/04122026.xml');
});

test('parses the real 4 Dec 2026 bulletin', () => {
  const b = parseTcmbXml(XML);
  assert.equal(b.date, '2026-12-04');
  assert.equal(b.bulletin, '2026/229');
  assert.equal(b.rates.USD.forexBuying, 50.8084);
  assert.equal(b.rates.EUR.forexBuying, 54.8849);
});

test('fetchTcmb returns null for a missing day and for a mismatched date', async () => {
  assert.equal(await fetchTcmb('2026-12-06', { fetchImpl: fakeFetch({}) }), null);
  // a bulletin dated 4 Dec served under the 7 Dec URL must not count as 7 Dec
  const f = fakeFetch({ [tcmbUrl('2026-12-07')]: XML });
  assert.equal(await fetchTcmb('2026-12-07', { fetchImpl: f }), null);
});

test('observe: USDTRY waits for endTs and the bulletin, then reads ForexBuying', async () => {
  const spec = { underlying: 'USDTRY', fixingDate: '2026-12-04', endTs: 1_796_387_400, strike: 50.9, comparator: 'gte' };
  const f = fakeFetch({ [tcmbUrl('2026-12-04')]: XML });
  assert.equal(await observe(spec, { fetchImpl: f, nowS: spec.endTs - 1 }), null);
  const obs = await observe(spec, { fetchImpl: f, nowS: spec.endTs + 60 });
  assert.equal(obs.value, 50.8084);
  assert.match(obs.evidence, /TCMB:2026\/229:2026-12-04 USD\.ForexBuying=50\.8084/);
  assert.equal(decideBinary(spec, obs.value), 'no');
  assert.equal(decideBinary({ ...spec, strike: 50.8084 }, obs.value), 'yes'); // >= is inclusive
});

function priceUpdateV2({ price, expo, publishTime, full = true }) {
  const buf = Buffer.alloc(8 + 32 + (full ? 1 : 2) + 32 + 8 + 8 + 4 + 8 + 8 + 8 + 8 + 8);
  let o = 8 + 32;
  if (full) buf[o++] = 1;
  else {
    buf[o++] = 0;
    buf[o++] = 5;
  }
  Buffer.from(PYTH_FEEDS.XAUUSD, 'hex').copy(buf, o);
  o += 32;
  buf.writeBigInt64LE(BigInt(price), o);
  o += 8;
  buf.writeBigUInt64LE(100n, o);
  o += 8;
  buf.writeInt32LE(expo, o);
  o += 4;
  buf.writeBigInt64LE(BigInt(publishTime), o);
  return buf;
}

test('decodes PriceUpdateV2 (Full and Partial verification)', () => {
  const full = decodePriceUpdateV2(priceUpdateV2({ price: 379508000, expo: -5, publishTime: 1_796_000_000 }));
  assert.equal(full.verified, true);
  assert.equal(full.feedId, PYTH_FEEDS.XAUUSD);
  assert.ok(Math.abs(full.price - 3795.08) < 1e-9);
  assert.equal(full.publishTime, 1_796_000_000);
  const partial = decodePriceUpdateV2(priceUpdateV2({ price: 1, expo: 0, publishTime: 7, full: false }));
  assert.equal(partial.verified, false);
  assert.equal(partial.publishTime, 7);
});

test('pyth account derivation matches the live XAU/USD sponsored account', () => {
  assert.equal(pythPriceAccount(PYTH_FEEDS.XAUUSD).toBase58(), '2uPQGpm8X4ZkxMHxrAW1QuhXcse1AHEgPih6Xp9NuEWW');
});

test('observe: GRAMALTIN = XAU/USD x USD/TRY / 31.1034768, needs a print after the fixing', async () => {
  const endTs = 1_796_387_400;
  const spec = { underlying: 'GRAMALTIN', fixingDate: '2026-12-04', endTs, strike: 6000, comparator: 'gte' };
  const f = fakeFetch({ [tcmbUrl('2026-12-04')]: XML });
  const connAt = (publishTime) => ({
    getAccountInfo: async () => ({ data: priceUpdateV2({ price: 379508000, expo: -5, publishTime }) }),
  });
  assert.equal(await observe(spec, { conn: connAt(endTs - 5), fetchImpl: f, nowS: endTs + 10 }), null);
  const obs = await observe(spec, { conn: connAt(endTs + 3), fetchImpl: f, nowS: endTs + 10 });
  assert.ok(Math.abs(obs.value - (3795.08 * 50.8084) / 31.1034768) < 1e-6);
  assert.match(obs.evidence, /Pyth:XAU\/USD=3795\.080@/);
  await assert.rejects(observe(spec, { conn: connAt(endTs + 3 * 3600), fetchImpl: f, nowS: endTs + 4 * 3600 }), /resolve manually/);
});

test('decideLeg picks the half-open range', () => {
  const legs = [
    { lower: null, upper: 51.5 },
    { lower: 51.5, upper: 52.5 },
    { lower: 52.5, upper: null },
  ];
  assert.equal(decideLeg(legs, 51.49), 0);
  assert.equal(decideLeg(legs, 51.5), 1);
  assert.equal(decideLeg(legs, 52.5), 2);
});

test('memo line stays small', () => {
  const line = memoLine({
    target: 'market=FYhWqHp36HzMNfz5jmswhio3JDDuYu6Ytk8ZoDC2dyRX',
    rule: 'GRAMALTIN>=6500',
    evidence:
      'src=TCMB:2026/229:2026-12-04 USD.ForexBuying=50.8084 + Pyth:XAU/USD=3795.080@1796387403 acct=2uPQGpm8X4ZkxMHxrAW1QuhXcse1AHEgPih6Xp9NuEWW gram=xau*usd/31.1034768=6199.37',
    outcome: 'NO',
  });
  assert.ok(Buffer.byteLength(line) < 400, `memo is ${Buffer.byteLength(line)} bytes`);
});
