// Opening-probability model + naming for Kur Kalkanı markets.
// Log-normal terminal law (same as the /markets catalog's odds.ts): the AMM opens at this
// probability and traders move it from there.

/** Standard normal CDF, Abramowitz & Stegun 7.1.26 (|err| < 1.5e-7). */
function normalCdf(x) {
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + sign * y);
}

const YEAR_S = 365.25 * 86400;

/** P(S_T >= k) for log-normal S with annual drift/vol over `years`. */
function probAbove(spot, k, years, vol, drift) {
  const T = Math.max(years, 1 / 365);
  const s = vol * Math.sqrt(T);
  const mu = (drift - 0.5 * vol * vol) * T;
  return 1 - normalCdf((Math.log(k / spot) - mu) / s);
}

function params(model, years) {
  return { drift: model.drift, vol: years <= 45 / 365 ? model.volShort : model.volLong };
}

/** 'YYYY-MM-DD' -> unix seconds of that day's TCMB fixing (15:30 Istanbul = 12:30 UTC). */
function fixingTs(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 12, 30) / 1000;
}

const clampBps = (p) => Math.min(9900, Math.max(100, Math.round(p * 10_000)));

function openingBps(spec, { SPOT, SPOT_DATE, MODEL }) {
  if (spec.openingBps) return spec.openingBps;
  const years = (fixingTs(spec.fixingDate) - Date.parse(SPOT_DATE) / 1000) / YEAR_S;
  const { drift, vol } = params(MODEL[spec.underlying], years);
  return clampBps(probAbove(SPOT[spec.underlying], spec.strike, years, vol, drift));
}

/** Leg seed prices for a range group, normalized to sum to 10,000 bps. */
function legBps(group, { SPOT, SPOT_DATE, MODEL }) {
  const years = (fixingTs(group.fixingDate) - Date.parse(SPOT_DATE) / 1000) / YEAR_S;
  const { drift, vol } = params(MODEL[group.underlying], years);
  const spot = SPOT[group.underlying];
  const above = (k) => (k == null ? 0 : probAbove(spot, k, years, vol, drift));
  const raw = group.legs.map((l) => (l.lower == null ? 1 : above(l.lower)) - (l.upper == null ? 0 : above(l.upper)));
  const bps = raw.map(clampBps);
  // keep the on-chain seed coherent (sum = 100%) after clamping/rounding
  const diff = 10_000 - bps.reduce((a, b) => a + b, 0);
  bps[bps.indexOf(Math.max(...bps))] += diff;
  return bps;
}

// ---- names -------------------------------------------------------------------
const LABEL = { USDTRY: 'Dolar/TL', EURTRY: 'Euro/TL', GRAMALTIN: 'Gram altın' };
const trNum = (v, dp) => v.toLocaleString('tr-TR', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const dpFor = (u) => (u === 'GRAMALTIN' ? 0 : 2);
const trDate = (iso) => iso.split('-').reverse().join('.');

/** On-chain market name (<= 64 bytes, enforced). */
function marketName(spec) {
  const n = `${LABEL[spec.underlying]} ≥ ${trNum(spec.strike, dpFor(spec.underlying))} · TCMB ${trDate(spec.fixingDate)}`;
  if (Buffer.byteLength(n) > 64) throw new Error(`name too long: ${n}`);
  return n;
}

function groupName(group) {
  const n = `${LABEL[group.underlying]} aralığı · TCMB ${trDate(group.fixingDate)}`;
  if (Buffer.byteLength(n) > 64) throw new Error(`name too long: ${n}`);
  return n;
}

/** Leg name (<= 32 bytes): "< 51,20", "51,20–51,40", "≥ 51,40". */
function legName(group, leg) {
  const dp = dpFor(group.underlying);
  const n =
    leg.lower == null
      ? `< ${trNum(leg.upper, dp)}`
      : leg.upper == null
        ? `≥ ${trNum(leg.lower, dp)}`
        : `${trNum(leg.lower, dp)}–${trNum(leg.upper, dp)}`;
  if (Buffer.byteLength(n) > 32) throw new Error(`leg name too long: ${n}`);
  return n;
}

function rule(spec) {
  return `${spec.underlying}>=${spec.strike}`;
}

module.exports = { normalCdf, probAbove, fixingTs, openingBps, legBps, marketName, groupName, legName, rule };
