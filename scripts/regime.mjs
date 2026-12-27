// Sideway / trend filter for gold: ADX(14, Wilder) + Bollinger(20, 2) on CLOSED candles only.
// Also: how much gold usually moves, by hour and by day (volatility).
export const ADX_N = 14, BB_N = 20, BB_K = 2, ADX_SIDE = 20, ADX_TREND = 25;
const SQUEEZE_LOOKBACK = 100, SQUEEZE_PCT = 0.2;
const MIN = 60e3, FEED_DELAY = 15 * MIN; // Yahoo futures quotes lag ~10 minutes

// Yahoo chart result -> [{t,o,h,l,c}], without gaps or the unaligned "last price" row Yahoo appends.
export function toCandles(result, stepMs) {
  const q = result.indicators.quote[0];
  return (result.timestamp || [])
    .map((t, i) => ({ t: t * 1000, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i] }))
    .filter((k) => [k.o, k.h, k.l, k.c].every(Number.isFinite) && k.t % stepMs === 0);
}

// A candle is closed once the delayed feed itself has moved past its end.
export const closedOnly = (candles, stepMs, feedTime, now) =>
  candles.filter((k) => feedTime >= k.t + stepMs || now >= k.t + stepMs + FEED_DELAY);

// H1 -> H4 on the usual MT5 server clock (New York + 7h, so the day starts at 17:00 New York).
const nyHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" });
const nyDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
export function toH4(h1) {
  const out = [];
  for (const k of h1) {
    const t = k.t - ((+nyHour.format(k.t) + 7) % 4) * 60 * MIN, last = out.at(-1);
    if (last?.t === t) { last.h = Math.max(last.h, k.h); last.l = Math.min(last.l, k.l); last.c = k.c; }
    else out.push({ ...k, t });
  }
  return out;
}

export function adx(candles, n = ADX_N) {
  const out = []; let tr = 0, up = 0, dn = 0, dxSum = 0, prev = null;
  for (let i = 1; i < candles.length; i++) {
    const a = candles[i - 1], b = candles[i];
    const u = b.h - a.h, d = a.l - b.l;
    const T = Math.max(b.h, a.c) - Math.min(b.l, a.c), U = u > d && u > 0 ? u : 0, D = d > u && d > 0 ? d : 0;
    if (i <= n) { tr += T; up += U; dn += D; } else { tr += T - tr / n; up += U - up / n; dn += D - dn / n; }
    if (i < n) continue;
    const plus = tr ? (100 * up) / tr : 0, minus = tr ? (100 * dn) / tr : 0;
    const dx = plus + minus ? (100 * Math.abs(plus - minus)) / (plus + minus) : 0;
    if (i < 2 * n) { dxSum += dx; if (i < 2 * n - 1) continue; prev = dxSum / n; } else prev = (prev * (n - 1) + dx) / n;
    out.push({ adx: prev, plus, minus });
  }
  return out;
}

export function bollinger(candles, n = BB_N, k = BB_K) {
  const out = [];
  for (let i = n - 1; i < candles.length; i++) {
    const c = candles.slice(i - n + 1, i + 1).map((x) => x.c), mid = c.reduce((s, v) => s + v, 0) / n;
    const sd = Math.sqrt(c.reduce((s, v) => s + (v - mid) ** 2, 0) / n);
    out.push({ mid, up: mid + k * sd, low: mid - k * sd, width: (2 * k * sd) / mid });
  }
  return out;
}

// basis = spot - futures, so the Bollinger prices read as XAUUSD spot.
export function classify(candles, stepMs, basis = 0) {
  const a = adx(candles).slice(-3), bands = bollinger(candles);
  if (a.length < 3 || !bands.length) throw Error("không đủ nến");
  const [a3, a2, a1] = a, b = bands.at(-1);
  const rising = a1.adx > a2.adx && a2.adx > a3.adx;
  const state = a1.adx >= ADX_TREND ? (rising ? "trend" : "fading") : a1.adx >= ADX_SIDE && rising ? "forming" : "sideway";
  const recent = bands.slice(-SQUEEZE_LOOKBACK);
  return {
    state, dir: a1.plus >= a1.minus ? "up" : "down", rising,
    adx: [a1.adx, a2.adx, a3.adx], plusDI: a1.plus, minusDI: a1.minus,
    bb: { up: b.up + basis, mid: b.mid + basis, low: b.low + basis },
    squeeze: recent.filter((x) => x.width < b.width).length < recent.length * SQUEEZE_PCT,
    closedAt: candles.at(-1).t + stepMs,
  };
}

// Typical movement in USD. Hours are New York hours, days are MT5 server days (New York + 7h).
export function volatility(h1, closed) {
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const byHour = {}, days = new Map();
  for (const k of closed) (byHour[+nyHour.format(k.t)] ||= []).push(k.h - k.l);
  const hours = Object.fromEntries(Object.entries(byHour).map(([h, a]) => [h, mean(a)]));
  for (const k of h1) {
    const key = nyDate.format(k.t + 7 * 60 * MIN), d = days.get(key);
    if (d) { d.h = Math.max(d.h, k.h); d.l = Math.min(d.l, k.l); } else days.set(key, { h: k.h, l: k.l });
  }
  const list = [...days].map(([day, d]) => ({ day, range: d.h - d.l }));
  const past = list.slice(0, -1).slice(-20).map((d) => d.range).sort((a, b) => a - b);
  if (past.length < 10 || closed.length < 24) throw Error("không đủ nến");
  const q = (p) => past[Math.round((past.length - 1) * p)];
  // Last 24 closed hours against the usual range of those same hours, so a quiet Asian session is not read as calm.
  const last = closed.slice(-24);
  return {
    ratio: mean(last.map((k) => k.h - k.l)) / mean(last.map((k) => hours[+nyHour.format(k.t)])),
    day: { low: q(0.25), mid: q(0.5), high: q(0.75) }, today: list.at(-1), hours,
  };
}

// load(interval, range) returns a Yahoo chart result. One timeframe failing does not hide the others.
export async function regime(load, basis = 0, now = Date.now()) {
  const frames = {}, errors = {};
  const H = 60 * MIN;
  const closed = (r, k, step) => closedOnly(k, step, (r.meta.regularMarketTime || 0) * 1000, now);
  const add = (tf, fn) => { try { frames[tf] = fn(); } catch (e) { errors[tf] = e.message; } };
  const [m15, h1] = await Promise.allSettled([load("15m", "1mo"), load("60m", "3mo")]);
  const val = (r) => { if (r.status === "rejected") throw r.reason; return r.value; };
  add("M15", () => { const r = val(m15); return classify(closed(r, toCandles(r, 15 * MIN), 15 * MIN), 15 * MIN, basis); });
  add("H1", () => { const r = val(h1); return classify(closed(r, toCandles(r, H), H), H, basis); });
  add("H4", () => { const r = val(h1); return classify(closed(r, toH4(toCandles(r, H)), 4 * H), 4 * H, basis); });
  let vol = null;
  try { const r = val(h1), k = toCandles(r, H); vol = volatility(k, closed(r, k, H)); } catch (e) { errors.vol = e.message; }
  return { frames, vol, errors };
}
